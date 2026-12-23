// The two Durable activities: runStage (one wizard run through runFamilyBook on a rebuilt workspace) and finishRun.
import { promises as fsp } from "node:fs";
import path from "node:path";
import { loadBaseBook } from "../core/book-serve.js";
import { DEFAULT_BOOK_ID, loadConfig, runFamilyBook } from "../pipeline.js";
import {
  ConflictError,
  type OrderRecord,
  type RunCurrent,
  type RunRecord,
  type RunRequest,
  type Stores,
} from "../ports.js";
import { ledgerSpent, syncCosts } from "./costs.js";
import { BaseBookError, hydrate, persist, WORKSPACE_ROOT, workspaceDir } from "./workspace.js";

export interface StageInput {
  orderId: string;
  req: RunRequest;
  /** The Durable instance this run belongs to (the orchestrator adds it); a record of another instance is left alone. */
  instanceId?: string;
}

export interface StageResult {
  ok: boolean;
  /** The pipeline's state.json status, e.g. "done", "stopped after sheets", "stopped: spend cap". */
  status: string | null;
  error: string | null;
}

export interface FinishInput {
  orderId: string;
  ok: boolean;
  status: string | null;
  error: string | null;
  /** The orchestration's own (replay-safe) time. */
  at?: string;
  instanceId?: string;
}

/** What the activities need besides their input; tests pass fakes. */
export interface ActivityDeps {
  stores: Stores;
  /** The pipeline entry point (default: scripts/family/book.mjs runFamilyBook, unchanged). */
  run?: typeof runFamilyBook;
  /** Passed to the pipeline: keys, FAMILY_ORDER_CAP, REQUESTS_PER_MINUTE (default process.env; Key Vault references resolve to env vars). */
  env?: Record<string, string | undefined>;
  workspaceRoot?: string;
  /** Where downloaded base-book pool files are kept between runs (default: a folder in the system temp folder). */
  poolCacheDir?: string;
  /** How often changed files are saved while the pipeline runs (default 20 s). */
  persistEveryMs?: number;
  /** At most one run.current write per this many ms (default 2 s). */
  progressSaveMs?: number;
  now?: () => Date;
}

const LOG_LINES = 200;
const RETRIES = 5;
const SPEND_CAP_MESSAGE = "The spending limit for this book was reached.";
/** A status that ends the run without a retry: a pause, the spend cap, a missing key, a failed validation or PDF. */
const NO_RETRY = /^(stopped|validation failed|pdf failed)/;

const STAGE_NAME: Record<string, string> = { descriptions: "describe", sheets: "characters", book: "book" };

/** The `--stop-after` of scripts/create-api/runner.mjs buildArgs. */
function stopAfterOf(req: RunRequest): "descriptions" | "sheets" | undefined {
  return req.until === "descriptions" || req.until === "sheets" ? req.until : undefined;
}

/** The `--redo` of buildArgs: only page redos (sheet redos are done by deleting the sheet before the run). */
function redoOf(req: RunRequest): string | undefined {
  const pages = req.redo?.pages;
  return Array.isArray(pages) && pages.length ? `pages=${pages.join(",")}` : undefined;
}

function firstLine(text: unknown, max = 300): string {
  const raw = text instanceof Error ? text.message : String(text ?? "");
  const line = raw.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return line.trim().slice(0, max);
}

async function readStatus(dir: string, orderId: string): Promise<string | null> {
  try {
    const state = JSON.parse(await fsp.readFile(path.join(dir, "orders-work", orderId, "state.json"), "utf8"));
    return typeof state.status === "string" ? state.status : null;
  } catch {
    return null;
  }
}

/** get, change, put, again on a stale etag (the routes write the same record). Gone order: nothing to do. */
async function updateOrder(stores: Stores, orderId: string, change: (o: OrderRecord) => boolean): Promise<void> {
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const o = await stores.orders.get(orderId);
    if (!o) return;
    if (!change(o)) return;
    try {
      await stores.orders.put(o);
      return;
    } catch (e) {
      if (!(e instanceof ConflictError) || attempt === RETRIES - 1) throw e;
    }
  }
}

async function totalSpent(stores: Stores, orderId: string): Promise<number> {
  const entries = await stores.costs.listByOrder(orderId);
  return entries.reduce((n, e) => n + (Number(e.usd) || 0), 0);
}

function sameInstance(run: RunRecord, instanceId?: string): boolean {
  return !run.instanceId || !instanceId || run.instanceId === instanceId;
}

function finalRun(
  run: RunRecord,
  ok: boolean,
  status: string | null,
  error: string | null,
  spent: number,
  at: string,
): void {
  // A record this run already closed keeps its time, so a second call changes nothing.
  const closed = run.state !== "running" && run.state !== "idle" && Boolean(run.finishedAt) && run.status === status;
  run.state = status !== null && status.startsWith("stopped") ? "stopped" : ok ? "done" : "failed";
  run.status = status;
  run.error = ok ? null : error;
  run.spentUsd = spent;
  run.current = null;
  if (!closed) run.finishedAt = at;
}

/**
 * One wizard run: rebuild the workspace, run the pipeline (saving changed files and cost entries about every 20 s),
 * save and sync costs on every exit, write the final run record, and return the result.
 * A pause, the spend cap, a missing key, a failed validation or a failed PDF is RETURNED ({ ok: false, status }),
 * not thrown, so Durable does not retry and pay again. Any other failure throws (and is retried).
 */
export async function runStage(input: StageInput, deps: ActivityDeps): Promise<StageResult> {
  const { stores } = deps;
  const orderId = input.orderId;
  const req = input.req;
  const run = deps.run ?? runFamilyBook;
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const stage = STAGE_NAME[req.until] ?? "book";
  const dir = workspaceDir(orderId, deps.workspaceRoot ?? WORKSPACE_ROOT);

  let order = await stores.orders.get(orderId);
  // Not retried: the same answer would come again, and Durable would only wait and ask again.
  if (!order) return { ok: false, status: "failed", error: "The order was not found." };
  // A run whose start-time instanceId write gave up gets it here, so the 10-minute no-instance rule does not fail it.
  if (input.instanceId && order.run.state === "running" && !order.run.instanceId) {
    await updateOrder(stores, orderId, (o) => {
      if (o.run.state !== "running" || o.run.instanceId) return false;
      o.run.instanceId = input.instanceId!;
      return true;
    });
    order = (await stores.orders.get(orderId)) ?? order;
  }
  // A record that is no longer running, or belongs to another instance, is not this run's: no pipeline call (no spend), no write.
  if (order.run.state !== "running" || !sameInstance(order.run, input.instanceId)) {
    return { ok: false, status: "superseded", error: null };
  }
  if (!order.family) {
    const out: StageResult = { ok: false, status: "failed", error: "The family is not saved yet." };
    await updateOrder(stores, orderId, (o) => {
      if (!sameInstance(o.run, input.instanceId)) return false;
      finalRun(o.run, false, out.status, out.error, 0, now().toISOString());
      return true;
    });
    return out;
  }

  // The last lines of the pipeline's output, in memory only (the pipeline already redacts keys).
  const tail: string[] = [];
  const keep = (m: string): void => {
    for (const l of String(m).split(/\r?\n/)) if (l.trim() !== "") tail.push(l);
    if (tail.length > LOG_LINES) tail.splice(0, tail.length - LOG_LINES);
  };

  try {
    let manifest: Awaited<ReturnType<typeof hydrate>>;
    try {
      // An order made before pinning: save the version the first run resolves (rule 9), before any spend, so a
      // publish between two attempts cannot change its base.
      if (order.baseBookVersion === undefined) {
        const found = await loadBaseBook(stores, order, DEFAULT_BOOK_ID);
        if (found) {
          keep(`Order has no pinned base book version; using ${found.id} ${found.version} (design rule 9).`);
          await updateOrder(stores, orderId, (o) => {
            if (o.baseBookVersion !== undefined) return false;
            o.baseBookVersion = found.version;
            return true;
          });
          order = (await stores.orders.get(orderId)) ?? order;
        }
      }
      manifest = await hydrate(stores, order, dir, { cacheDir: deps.poolCacheDir, log: keep });
    } catch (e) {
      // The pinned base book or one of its pictures is not stored: the same answer would come again, so no retry and no spend.
      if (!(e instanceof BaseBookError)) throw e;
      const out: StageResult = { ok: false, status: "failed", error: e.message };
      const spent = await totalSpent(stores, orderId);
      await updateOrder(stores, orderId, (o) => {
        if (!sameInstance(o.run, input.instanceId)) return false;
        finalRun(o.run, false, out.status, out.error, spent, now().toISOString());
        return true;
      });
      return out;
    }

    // Save what the pipeline has written so far and copy new cost entries. Serialized: one at a time.
    let chain: Promise<unknown> = Promise.resolve();
    const save = (): Promise<unknown> => {
      chain = chain.then(async () => {
        await persist(stores, orderId, dir, manifest);
        await syncCosts(stores, orderId, dir);
      });
      return chain;
    };
    const spentToRecord = async (): Promise<void> => {
      const spent = await totalSpent(stores, orderId);
      await updateOrder(stores, orderId, (o) => {
        if (o.run.state !== "running" || !sameInstance(o.run, input.instanceId)) return false;
        o.run.spentUsd = spent;
        return true;
      });
    };
    const every = deps.persistEveryMs ?? 20_000;
    const timer = setInterval(() => {
      // A failed periodic save is tried again by the next one and by the final one.
      chain = chain.catch(() => undefined);
      void save()
        .then(() => spentToRecord())
        .catch(() => undefined);
    }, every);

    // The current item goes onto the run record at most once per progressSaveMs: a leading write, then one trailing write.
    const progressEvery = deps.progressSaveMs ?? 2000;
    let latest: RunCurrent | null = null;
    let lastWriteAt = 0;
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    let progressChain: Promise<unknown> = Promise.resolve();
    const writeProgress = (): void => {
      lastWriteAt = Date.now();
      const value = latest;
      progressChain = progressChain.then(() =>
        updateOrder(stores, orderId, (o) => {
          if (o.run.state !== "running" || !sameInstance(o.run, input.instanceId)) return false;
          o.run.current = value;
          return true;
        }).catch((e) => keep(`progress not saved: ${firstLine(e)}`)),
      );
    };
    const onProgress = (p: RunCurrent | null): void => {
      latest = p;
      if (progressTimer) return;
      const wait = lastWriteAt + progressEvery - Date.now();
      if (wait <= 0) {
        writeProgress();
        return;
      }
      progressTimer = setTimeout(() => {
        progressTimer = null;
        writeProgress();
      }, wait);
    };

    let result: Awaited<ReturnType<typeof runFamilyBook>> | null = null;
    let failure: unknown = null;
    try {
      result = await run(
        {
          folder: path.join(dir, "family-test", orderId),
          orderId,
          cap: req.capUsd,
          stopAfter: stopAfterOf(req),
          redo: redoOf(req),
        },
        // config is read from env here: runFamilyBook builds its own from process.env otherwise.
        { repoRoot: dir, log: keep, err: keep, env, config: loadConfig(env), onProgress },
      );
    } catch (e) {
      failure = e;
    } finally {
      clearInterval(timer);
      if (progressTimer) clearTimeout(progressTimer);
      progressTimer = null;
      await progressChain;
    }

    // Every exit: save the files and the costs BEFORE looking at the result.
    chain = chain.catch(() => undefined);
    let saveError: unknown = null;
    try {
      await save();
    } catch (e) {
      saveError = e;
    }
    const status = await readStatus(dir, orderId);
    const spent = Math.max(await totalSpent(stores, orderId), await ledgerSpent(dir, orderId));
    // A failed attempt is retried after a backoff: its item must not stay on the record meanwhile.
    const clearCurrent = async (): Promise<void> => {
      try {
        await updateOrder(stores, orderId, (o) => {
          if (o.run.state !== "running" || !sameInstance(o.run, input.instanceId)) return false;
          o.run.current = null;
          return true;
        });
      } catch {
        // best effort: the retry or the final record clears it
      }
    };
    if (saveError) {
      await clearCurrent();
      throw new Error(`the ${stage} stage could not save its results: ${firstLine(saveError)}`);
    }
    if (failure) {
      await clearCurrent();
      throw new Error(`the ${stage} stage stopped unexpectedly: ${firstLine(failure)}`);
    }

    const ok = result!.exitCode === 0 && !(status !== null && NO_RETRY.test(status));
    const known = status !== null && NO_RETRY.test(status);
    if (!ok && !known) {
      const why = firstLine(result!.summary) || firstLine(tail[tail.length - 1]) || `exit code ${result!.exitCode}`;
      await clearCurrent();
      throw new Error(`the ${stage} stage failed: ${why}`);
    }
    // A pause is not an error (its summary also names a workspace folder).
    const paused = status !== null && status.startsWith("stopped after");
    const out: StageResult = {
      ok,
      status,
      error:
        ok || paused
          ? null
          : status === "stopped: spend cap"
            ? SPEND_CAP_MESSAGE
            : firstLine(result!.summary) || status,
    };
    // The final record is written here: finishRun can wait behind another order's runStage (one activity at a time).
    await updateOrder(stores, orderId, (o) => {
      if (!sameInstance(o.run, input.instanceId)) return false;
      finalRun(o.run, out.ok, out.status, out.error, spent, now().toISOString());
      return true;
    });
    return out;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** The failure path's closing step (and a safe repeat of runStage's own): maps the outcome onto the order's run record. */
export async function finishRun(input: FinishInput, deps: ActivityDeps): Promise<void> {
  const { stores } = deps;
  const now = deps.now ?? (() => new Date());
  // A superseded runStage did nothing: the record belongs to whatever closed it or to another run.
  if (input.status === "superseded") return;
  const spent = await totalSpent(stores, input.orderId);
  await updateOrder(stores, input.orderId, (o) => {
    if (!sameInstance(o.run, input.instanceId)) return false;
    finalRun(o.run, input.ok, input.status, input.error, spent, input.at ?? now().toISOString());
    return true;
  });
}
