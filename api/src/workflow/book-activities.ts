// The two Durable activities of a book project's run: runBookStage (one stage through scripts/engine/run.mjs on a
// scratch folder) and finishBookRun. Items are saved as they finish (files, cost entries, record changes), so a crash
// or retry loses at most the one call in flight and never pays twice.
import { promises as fsp } from "node:fs";
import { carryPictureHash, hashOf } from "../core/book-project-run.js";
import { loadConfig, runBookStage } from "../pipeline.js";
import {
  type BookPageDraft,
  type BookProjectRecord,
  type BookRunRequest,
  ConflictError,
  type RunCurrent,
  type RunRecord,
  type Stores,
} from "../ports.js";
import {
  BOOK_WORKSPACE_ROOT,
  bookSpent,
  bookWorkspaceDir,
  copyBookCosts,
  hydrateBook,
  persistBook,
} from "./book-workspace.js";

export interface BookStageInput {
  bookId: string;
  req: BookRunRequest;
  instanceId?: string;
}
export interface BookStageResult {
  ok: boolean;
  status: string | null;
  error: string | null;
  /** Items the stage could not make, each with a plain reason; absent = none. */
  refused?: NonNullable<RunRecord["refused"]>;
}
export interface BookFinishInput extends BookStageResult {
  bookId: string;
  at?: string;
  instanceId?: string;
}
export interface BookActivityDeps {
  stores: Stores;
  run?: typeof runBookStage;
  env?: Record<string, string | undefined>;
  workspaceRoot?: string;
  clients?: Parameters<typeof runBookStage>[1] extends infer D ? (D extends { clients?: infer C } ? C : never) : never;
  now?: () => Date;
  /** Where the run's log lines go (keys are already redacted); the Functions host sends console output to the logs. */
  log?: (line: string) => void;
}

const RETRIES = 5;
const NO_RETRY = /^stopped/;
const SPEND_CAP_MESSAGE = "The spending limit for this book was reached.";
const TEXT_KEYS = ["title", "text", "references", "questions", "source", "approved", "approvedHash"] as const;
type Change = {
  outline?: BookProjectRecord["outline"];
  glossary?: BookProjectRecord["glossary"];
  style?: BookProjectRecord["style"];
  family?: BookProjectRecord["family"];
  cast?: Array<Partial<BookProjectRecord["cast"][number]> & { id: string }>;
  pages?: Array<Partial<BookPageDraft> & { number: number }>;
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const firstLine = (e: unknown, max = 300): string => {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  return (raw.split(/\r?\n/).find((l) => l.trim() !== "") ?? "").trim().slice(0, max);
};
const sameInstance = (run: RunRecord, id?: string): boolean => !run.instanceId || !id || run.instanceId === id;

/**
 * A page's new questions replace its old ones, as a words change: the approval is reset, and the scene and picture
 * stay current (rule 13). A page whose words or questions the admin changed during the run is left alone.
 */
function mergeQuestions(page: BookPageDraft, before: BookPageDraft | undefined, questions?: string[]): void {
  if (!before || !same(before.text, page.text) || !same(before.questions, page.questions)) return;
  if (same(page.questions, questions)) return;
  const oldHash = hashOf(page);
  if (questions?.length) page.questions = questions;
  else delete page.questions;
  page.approved = false;
  page.approvedHash = null;
  carryPictureHash(page, oldHash);
}

/**
 * Merges one change of a run into `rec`, item by item. `snap` is the project the run started from: a part the admin
 * changed since then is left alone. A picture drawn for words that changed stays on the page and shows as stale
 * (image.forText no longer matches textHash).
 */
function mergeBookChange(rec: BookProjectRecord, snap: BookProjectRecord, change: Change): void {
  for (const key of ["outline", "glossary", "style", "family"] as const) {
    if (key in change && same(rec[key], snap[key])) Object.assign(rec, { [key]: change[key] });
  }
  for (const c of change.cast ?? []) {
    const at = rec.cast.find((x) => x.id === c.id);
    if (!at)
      rec.cast.push({ description: "", main: false, sheet: null, sheetApproved: false, previousSheet: null, ...c });
    else if ("sheet" in c)
      Object.assign(at, { sheet: c.sheet, sheetApproved: c.sheetApproved, previousSheet: c.previousSheet });
  }
  for (const item of change.pages ?? []) {
    const page = rec.pages.find((p) => p.number === item.number);
    if (!page) {
      if (!("approvedHash" in item) || snap.pages.some((p) => p.number === item.number)) continue; // removed meanwhile
      const fresh = { scene: null, image: null, coloring: null, ...item } as BookPageDraft;
      if (fresh.number === 0) rec.pages.unshift(fresh);
      else rec.pages.push(fresh);
      continue;
    }
    if ("approvedHash" in item) {
      const before = snap.pages.find((p) => p.number === item.number);
      // Words the admin typed during the run win over the draft.
      if (!before || !same(before.text, page.text)) continue; // also a page the admin added meanwhile
      for (const k of TEXT_KEYS) if (k in item) Object.assign(page, { [k]: item[k] });
      continue;
    }
    if ("questions" in item) {
      mergeQuestions(
        page,
        snap.pages.find((p) => p.number === item.number),
        item.questions,
      );
      continue;
    }
    for (const k of ["scene", "image", "coloring"] as const) if (k in item) Object.assign(page, { [k]: item[k] });
  }
}

async function updateBook(stores: Stores, id: string, change: (b: BookProjectRecord) => boolean): Promise<void> {
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const b = await stores.books.get(id);
    if (!b || !change(b)) return;
    try {
      await stores.books.put(b);
      return;
    } catch (e) {
      if (!(e instanceof ConflictError) || attempt === RETRIES - 1) throw e;
    }
  }
}

function finalRun(run: RunRecord, r: BookStageResult, spent: number, at: string): void {
  const closed = run.state !== "running" && run.state !== "idle" && Boolean(run.finishedAt) && run.status === r.status;
  run.state = r.status?.startsWith("stopped") ? "stopped" : r.ok ? "done" : "failed";
  run.status = r.status;
  run.error = r.ok ? null : r.error;
  run.spentUsd = spent;
  run.current = null;
  run.refused = r.refused ?? [];
  if (!closed) run.finishedAt = at;
}

const IMAGE_STAGES = new Set(["sheets", "pictures", "coloring"]);

export async function runBookStageActivity(input: BookStageInput, deps: BookActivityDeps): Promise<BookStageResult> {
  const { stores } = deps;
  const { bookId, req } = input;
  const run = deps.run ?? runBookStage;
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const dir = bookWorkspaceDir(bookId, deps.workspaceRoot ?? BOOK_WORKSPACE_ROOT);

  const project = await stores.books.get(bookId);
  if (!project) return { ok: false, status: "failed", error: "The book was not found." };
  if (input.instanceId && project.run.state === "running" && !project.run.instanceId) {
    await updateBook(stores, bookId, (b) => {
      if (b.run.state !== "running" || b.run.instanceId) return false;
      b.run.instanceId = input.instanceId ?? null;
      return true;
    });
  }
  const current = (await stores.books.get(bookId)) ?? project;
  if (current.run.state !== "running" || !sameInstance(current.run, input.instanceId)) {
    return { ok: false, status: "superseded", error: null };
  }
  const close = async (r: BookStageResult, spent: number): Promise<BookStageResult> => {
    await updateBook(stores, bookId, (b) => {
      if (!sameInstance(b.run, input.instanceId)) return false;
      finalRun(b.run, r, spent, now().toISOString());
      return true;
    });
    return r;
  };

  const config = loadConfig(env);
  const needs = IMAGE_STAGES.has(req.stage) ? config.image : config.claude;
  const imageEndpoint = IMAGE_STAGES.has(req.stage) ? config.image?.endpoint : "x";
  if (!needs?.apiKey || !imageEndpoint) {
    return close(
      { ok: false, status: "stopped: missing key", error: "A service key is not set." },
      await bookSpent(stores, bookId),
    );
  }

  try {
    const spentBefore = await bookSpent(stores, bookId);
    const left = Math.max(0, current.capUsd - spentBefore);
    if (left <= 0)
      return await close({ ok: false, status: "stopped: spend cap", error: SPEND_CAP_MESSAGE }, spentBefore);

    const manifest = await hydrateBook(stores, current, dir, req.stage);
    const costs = { done: 0 };
    let chain: Promise<unknown> = Promise.resolve();
    const queue = (fn: () => Promise<unknown>): Promise<unknown> => {
      chain = chain.catch(() => undefined).then(fn);
      return chain;
    };
    const save = (): Promise<unknown> =>
      queue(async () => {
        await persistBook(stores, bookId, dir, manifest);
        await copyBookCosts(stores, bookId, dir, costs);
      });
    let lastProgress = 0;
    const onProgress = (p: { stage: string; item: unknown; done: number; total: number }): void => {
      if (Date.now() - lastProgress < 2000) return;
      lastProgress = Date.now();
      const cur: RunCurrent = {
        step: p.stage,
        index: p.done + 1,
        total: Math.max(1, p.total),
        label: String(p.item),
        itemStartedAt: now().toISOString(),
        avgItemMs: null,
      } as RunCurrent;
      void queue(() =>
        updateBook(stores, bookId, (b) => {
          if (b.run.state !== "running" || !sameInstance(b.run, input.instanceId)) return false;
          b.run.current = cur;
          return true;
        }),
      ).catch(() => undefined);
    };

    let result: Awaited<ReturnType<typeof runBookStage>> | null = null;
    let failure: unknown = null;
    try {
      result = await run(
        {
          project: { ...current },
          dir,
          stage: req.stage,
          pages: req.pages,
          cast: req.cast,
          redo: req.redo === true,
          note: req.note,
          capUsd: left,
          runId: input.instanceId ?? "run",
        },
        {
          config,
          env,
          // The provider's own error text reaches only this log, never the admin page (scripts/engine/run.mjs).
          log: (line: string) => (deps.log ?? console.warn)(`book ${bookId} ${req.stage}: ${line}`),
          clients: deps.clients,
          onProgress,
          // Files and cost entry first, then the record: a crash after this loses nothing finished.
          onCost: () =>
            save().then(
              () => undefined,
              () => undefined,
            ),
          onChange: async (change) => {
            await save();
            await queue(() =>
              updateBook(stores, bookId, (b) => {
                if (b.run.state !== "running" || !sameInstance(b.run, input.instanceId)) return false;
                mergeBookChange(b, current, change);
                return true;
              }),
            );
          },
        },
      );
    } catch (e) {
      failure = e;
    }
    await chain.catch(() => undefined);
    let saveError: unknown = null;
    try {
      await save();
    } catch (e) {
      saveError = e;
    }
    const clearCurrent = (): Promise<void> =>
      updateBook(stores, bookId, (b) => {
        if (b.run.state !== "running" || !sameInstance(b.run, input.instanceId)) return false;
        b.run.current = null;
        return true;
      }).catch(() => undefined);
    if (saveError) {
      await clearCurrent();
      throw new Error(`the ${req.stage} stage could not save its results: ${firstLine(saveError)}`);
    }
    const spent = await bookSpent(stores, bookId);
    const status =
      result?.status ??
      (failure && (failure as { code?: string } | null)?.code === "SPEND_CAP" ? "stopped: spend cap" : null);
    if (failure && !status) {
      await clearCurrent();
      throw new Error(`the ${req.stage} stage stopped unexpectedly: ${firstLine(failure)}`);
    }
    if (status !== "done" && !NO_RETRY.test(status ?? "")) {
      await clearCurrent();
      throw new Error(`the ${req.stage} stage failed`);
    }
    const out: BookStageResult = {
      ok: status === "done",
      status,
      error: status === "stopped: spend cap" ? SPEND_CAP_MESSAGE : null,
      ...(result?.refused?.length ? { refused: result.refused } : {}),
    };
    return await close(out, spent);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** A run's closing step; also removes the run's redo marker from storage. */
export async function finishBookRun(input: BookFinishInput, deps: BookActivityDeps): Promise<void> {
  const { stores } = deps;
  if (input.status === "superseded") return;
  const now = deps.now ?? (() => new Date());
  const spent = await bookSpent(stores, input.bookId);
  await updateBook(stores, input.bookId, (b) => {
    if (!sameInstance(b.run, input.instanceId)) return false;
    finalRun(b.run, input, spent, input.at ?? now().toISOString());
    return true;
  });
  await stores.files.delete("books", input.bookId, "draft/redone.json").catch(() => undefined);
}
