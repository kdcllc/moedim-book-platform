// A book project's shared context, record changes, lock and order rules, estimates and runs. A leaf of the core:
// it imports no other route module, so the admin, project and publish routes can all build on it without a cycle.
// Contract: docs/family-book/book-engine.md (Rules 1 to 5).
import type { BookEstimateView, BookStage } from "../../../src/create/api-types.js";
import { estimateClaudeCost, estimateImageCost, loadConfig, textHash } from "../pipeline.js";
import {
  type BookPageDraft,
  type BookProjectRecord,
  type BookRunRequest,
  ConflictError,
  type CoreRequest,
  NotFoundError,
  type Stores,
  type Workflow,
} from "../ports.js";
import type { Catalog } from "./catalog.js";
import { HttpError } from "./http.js";
import type { EffectiveSettings } from "./limits.js";

export const MAX_ADMIN_CAP_USD = 500;
/** A run whose workflow cannot be found is given this long to appear before it counts as failed. */
const START_GRACE_MS = 120_000;
/** A running record that never got its instanceId counts as failed only after this long. */
const NO_INSTANCE_MS = 10 * 60_000;
const CHANGE_TRIES = 3;
const SPEND_CAP_MESSAGE = "The spending limit for this book was reached.";

/** What the project routes (and the publish routes) need of the admin context. */
export interface ProjectContext {
  stores: Stores;
  env: Record<string, string | undefined>;
  iso: () => string;
  userHash: (userId: string) => string;
  jsonBody: (req: CoreRequest, maxBytes?: number) => unknown;
  /** Database settings with the env fallback (a failing store is reported, not thrown). */
  settingsNow: () => Promise<EffectiveSettings>;
  /** The book catalog rules (/api/admin/catalog). */
  catalog: Catalog;
  /** Starts and asks about runs; absent = runs answer 503. */
  workflow?: Workflow;
  /** The signed-in admin's user hash (as in other admin audits); set by the admin router. */
  actorHash?: string;
}

const bookCostId = (id: string): string => `book-${id}`;

/** The lifetime total of the book's cost entries, never the ledger of one run. */
export async function projectSpent(stores: Stores, id: string): Promise<number> {
  const entries = await stores.costs.listByOrder(bookCostId(id));
  return entries.reduce((n, e) => n + (Number(e.usd) || 0), 0);
}

/** One audit line: the action and the book id, never any book text. */
export async function auditBook(ctx: ProjectContext, action: string, bookId: string): Promise<void> {
  await ctx.stores.audit.add({ at: ctx.iso(), action, orderId: null, userHash: ctx.actorHash ?? null, bookId });
}

const wordsOf = (p: BookPageDraft) => ({ text: p.text, questions: p.questions });
/** The hash of a page's words now. */
export const hashOf = (p: BookPageDraft): string => textHash(wordsOf(p));

/**
 * Rule 13: after a change to a page's questions alone, a scene and picture that were current for `oldHash` stay
 * current for the new words. Coloring follows the picture file, so it needs nothing.
 */
export function carryPictureHash(p: BookPageDraft, oldHash: string): void {
  const hash = hashOf(p);
  if (p.scene?.forText === oldHash) p.scene.forText = hash;
  if (p.image?.forText === oldHash) p.image.forText = hash;
}

/** Rule 1: every page is approved for its current words. */
export const isLocked = (rec: BookProjectRecord): boolean =>
  rec.pages.length > 0 && rec.pages.every((p) => p.approved && p.approvedHash === hashOf(p));

export function requireLock(rec: BookProjectRecord): void {
  if (!isLocked(rec)) throw new HttpError(409, "approve every page first");
}

const coverNumber = (rec: BookProjectRecord): number | undefined => rec.pages[0]?.number;
const imageStale = (p: BookPageDraft): boolean => Boolean(p.image) && p.image?.forText !== hashOf(p);
const coloringStale = (p: BookPageDraft): boolean => Boolean(p.coloring) && p.coloring?.forImage !== p.image?.file;

/** The step the book is at, worked out from the record. */
export function stepOf(rec: BookProjectRecord): BookProjectRecord["step"] {
  if (!rec.pages.some((p) => p.number !== 0)) return "manuscript";
  if (!isLocked(rec)) return "approve";
  if (!rec.style || rec.cast.length === 0) return "setup";
  const cover = coverNumber(rec);
  const done = rec.pages.every(
    (p) => p.scene && p.image?.accepted && !imageStale(p) && (p.number === cover || (p.coloring && !coloringStale(p))),
  );
  return done ? "publish" : "pictures";
}

export async function loadProject(ctx: ProjectContext, id: string): Promise<BookProjectRecord> {
  const rec = await ctx.stores.books.get(id);
  if (!rec) throw new HttpError(404, "unknown book");
  return rec;
}

function checkExpected(rec: BookProjectRecord, expected: string | undefined): void {
  if (expected !== undefined && rec.updatedAt !== expected)
    throw new HttpError(409, "the book changed since you opened it; reload it and try again");
}

/**
 * Read, check `expectedUpdatedAt`, change, save. A stale etag (a run saved an item meanwhile) reads again and retries,
 * then answers 409. `bump: false` leaves `updatedAt` alone (a run's own bookkeeping).
 */
export async function changeProject(
  ctx: ProjectContext,
  id: string,
  expected: string | undefined,
  fn: (rec: BookProjectRecord) => void,
  bump = true,
): Promise<BookProjectRecord> {
  for (let attempt = 0; ; attempt++) {
    const rec = await loadProject(ctx, id);
    checkExpected(rec, expected);
    fn(rec);
    if (bump) rec.updatedAt = ctx.iso();
    try {
      return await ctx.stores.books.put(rec);
    } catch (e) {
      if (e instanceof NotFoundError) throw new HttpError(404, "unknown book");
      if (!(e instanceof ConflictError)) throw e;
      if (attempt >= CHANGE_TRIES - 1) throw new HttpError(409, "the book changed at the same time; try again");
    }
  }
}

/**
 * A run that has been going with no live instance is marked failed, as orders do. An instance that ended while the
 * record still says running (its closing step did not save) is marked failed too.
 */
export async function settleRun(ctx: ProjectContext, rec: BookProjectRecord): Promise<BookProjectRecord> {
  const run = rec.run;
  if (run.state !== "running") return rec;
  const age = Date.parse(ctx.iso()) - (run.startedAt ? Date.parse(run.startedAt) : 0);
  let ended = false;
  if (run.instanceId) {
    if (ctx.workflow) {
      const s = await ctx.workflow.status(run.instanceId);
      ended = s === "done" || s === "failed" || (s === "unknown" && age > START_GRACE_MS);
    }
  } else {
    ended = age > NO_INSTANCE_MS;
  }
  if (!ended) return rec;
  try {
    return await changeProject(
      ctx,
      rec.id,
      undefined,
      (b) => {
        if (b.run.state !== "running" || b.run.instanceId !== run.instanceId) return;
        b.run = {
          ...b.run,
          state: "failed",
          finishedAt: ctx.iso(),
          error: b.run.error ?? "the run failed",
          current: null,
        };
      },
      false,
    );
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) return (await ctx.stores.books.get(rec.id)) ?? rec;
    throw e;
  }
}

// ------------------------------------------------------------------ estimates

// Typical sizes of one call, for the estimate only; the pipeline reserves its own price before each call.
const CALLS = {
  outline: { inputTokens: 2500, outputTokens: 3000 },
  draft: { inputTokens: 4000, outputTokens: 1500 },
  setup: { inputTokens: 5000, outputTokens: 3000 },
  scene: { inputTokens: 4000, outputTokens: 700 },
  questions: { inputTokens: 1500, outputTokens: 300 },
};
const inList = (list: Array<number | string> | undefined, key: number | string): boolean =>
  !Array.isArray(list) || list.includes(key);
const named = (list: Array<number | string> | undefined, key: number | string): boolean =>
  Array.isArray(list) && list.includes(key);
const wordsPresent = (p: BookPageDraft | undefined): boolean =>
  Boolean(p) && [...(p?.text ?? []), ...(p?.questions ?? [])].join("").trim() !== "";

const hasLine = (list: string[] | undefined): boolean => (list ?? []).some((t) => t.trim() !== "");
/** A story page with words (the cover, page 0, never gets questions). */
const worded = (p: BookPageDraft): boolean => p.number !== 0 && hasLine(p.text);
/** The pages a questions run writes for, by the engine's rule (scripts/engine/text.mjs, suggestQuestions). */
const questionTargets = (rec: BookProjectRecord, sel: StageSelection): BookPageDraft[] =>
  rec.pages.filter((p) => {
    if (!worded(p)) return false;
    const asked = hasLine(p.questions);
    return sel.pages?.length ? sel.pages.includes(p.number) && (sel.redo === true || !asked) : !asked;
  });

export interface StageSelection {
  stage: BookStage;
  pages?: number[];
  cast?: string[];
  redo?: boolean;
}

/** `usd` and `items` of a run, counting only what is missing or stale; `cheapest` is the smallest single item. */
export function estimateStage(
  rec: BookProjectRecord,
  sel: StageSelection,
  model: string,
): BookEstimateView & { cheapest: number } {
  const redo = sel.redo === true;
  const costs: number[] = [];
  const claude = (c: { inputTokens: number; outputTokens: number }) => costs.push(estimateClaudeCost({ ...c, model }));
  const image = (inputImages: number) => costs.push(estimateImageCost({ inputImages }));
  const have = new Map(rec.pages.map((p) => [p.number, p]));
  const cover = coverNumber(rec);
  switch (sel.stage) {
    case "outline":
      claude(CALLS.outline);
      break;
    case "drafts":
      for (const o of rec.outline ?? []) {
        if (Array.isArray(sel.pages) && !sel.pages.includes(o.number)) continue;
        if ((redo && Array.isArray(sel.pages)) || !wordsPresent(have.get(o.number))) claude(CALLS.draft);
      }
      break;
    case "setup":
      if (!rec.style || redo) claude(CALLS.setup);
      for (const p of rec.pages) {
        if (Array.isArray(sel.pages) && !sel.pages.includes(p.number)) continue;
        if ((redo && Array.isArray(sel.pages)) || !p.scene?.prompt?.trim() || p.scene.forText !== hashOf(p))
          claude(CALLS.scene);
      }
      break;
    case "sheets":
      for (const c of rec.cast) {
        if (inList(sel.cast, c.id) && (!c.sheet || (redo && named(sel.cast, c.id)))) image(0);
      }
      break;
    case "pictures":
      for (const p of rec.pages) {
        if (!inList(sel.pages, p.number) || !p.scene) continue;
        if (!p.image?.file || imageStale(p) || (redo && named(sel.pages, p.number)))
          image(p.scene.cast.filter((id) => rec.cast.some((c) => c.id === id && c.sheet)).length);
      }
      break;
    case "questions":
      for (const _ of questionTargets(rec, sel)) claude(CALLS.questions);
      break;
    default:
      for (const p of rec.pages) {
        if (!inList(sel.pages, p.number) || p.number === cover || !p.image?.accepted) continue;
        if (!p.coloring?.file || coloringStale(p) || (redo && named(sel.pages, p.number))) image(1);
      }
  }
  const total = costs.reduce((n, x) => n + x, 0);
  return {
    usd: Math.ceil(total * 100 - 1e-9) / 100,
    items: costs.length,
    cheapest: costs.length ? Math.min(...costs) : 0,
  };
}

export function modelOf(env: Record<string, string | undefined>): string {
  try {
    return String(loadConfig(env).claude?.deployment ?? "");
  } catch {
    return "";
  }
}

// ------------------------------------------------------------------ runs

const NEEDS_LOCK = new Set<BookStage>(["setup", "sheets", "pictures", "coloring"]);

/** Rules 1 and 2 for one run, and the pages and cast it names. */
function checkStage(rec: BookProjectRecord, req: BookRunRequest): void {
  const { stage } = req;
  if (stage === "outline" && !rec.brief) throw new HttpError(409, "save the brief first");
  if (stage === "drafts" && !rec.outline?.length) throw new HttpError(409, "write the outline first");
  if (NEEDS_LOCK.has(stage)) requireLock(rec);
  if (stage === "questions") {
    // A wrong page number is a 400 even when the book has nothing to ask about.
    checkNamed(rec, req);
    if (!rec.pages.some(worded)) throw new HttpError(409, "no story page has words yet");
    if (!req.pages?.length && questionTargets(rec, req).length === 0)
      throw new HttpError(409, "every page already has questions");
  }
  if (stage === "sheets" && (!rec.style || rec.cast.length === 0)) throw new HttpError(409, "set up the book first");
  if (stage === "pictures") {
    if (!rec.style) throw new HttpError(409, "set up the book first");
    if (rec.cast.some((c) => c.main && !(c.sheet && c.sheetApproved)))
      throw new HttpError(409, "approve the character sheets first");
  }
}

/** The pages and characters a request names must be in the book (the run and the estimate share this). */
export function checkNamed(rec: BookProjectRecord, req: BookRunRequest): void {
  const { stage } = req;
  if (stage === "sheets") {
    for (const id of req.cast ?? [])
      if (!rec.cast.some((c) => c.id === id)) throw new HttpError(400, `"${id}" is not a character of this book`);
  } else if (stage !== "outline") {
    const known = new Set((stage === "drafts" ? (rec.outline ?? []) : rec.pages).map((p) => p.number));
    if (stage === "questions" && req.pages?.includes(0)) throw new HttpError(400, "the cover gets no questions");
    for (const n of req.pages ?? []) if (!known.has(n)) throw new HttpError(400, `page ${n} is not in this book`);
  }
}

/**
 * POST /{id}/run. Estimates first and refuses with 409 when nothing is left under the book's cap; marking the record
 * running is the claim, so a second request answers 409. The run's own bookkeeping leaves `updatedAt` alone.
 */
export async function startRun(
  ctx: ProjectContext,
  id: string,
  req: BookRunRequest,
  expected: string | undefined,
): Promise<BookProjectRecord> {
  const workflow = ctx.workflow;
  if (!workflow) throw new HttpError(503, "runs are not available right now; try again later");
  const rec = await settleRun(ctx, await loadProject(ctx, id));
  checkExpected(rec, expected);
  if (rec.run.state === "running") throw new HttpError(409, "a run is already going");
  checkStage(rec, req);
  checkNamed(rec, req);
  const spent = await projectSpent(ctx.stores, id);
  const left = rec.capUsd - spent;
  const est = estimateStage(rec, req, modelOf(ctx.env));
  if (left < 0.01 || (est.items > 0 && left < est.cheapest)) throw new HttpError(409, SPEND_CAP_MESSAGE);
  if (est.items === 0) throw new HttpError(409, "nothing to do: no item is missing or out of date for this step");
  const request: BookRunRequest = {
    stage: req.stage,
    ...(req.pages ? { pages: req.pages } : {}),
    ...(req.cast ? { cast: req.cast } : {}),
    redo: req.redo === true,
    ...(req.note ? { note: req.note } : {}),
  };
  await changeProject(
    ctx,
    id,
    expected,
    (b) => {
      if (b.run.state === "running") throw new HttpError(409, "a run is already going");
      b.run = {
        state: "running",
        status: null,
        until: req.stage,
        startedAt: ctx.iso(),
        finishedAt: null,
        redoPages: req.pages?.length ? req.pages : null,
        capUsd: b.capUsd,
        spentUsd: spent,
        error: null,
        instanceId: null,
        current: null,
        refused: [],
      };
    },
    false,
  );
  let instanceId: string;
  try {
    ({ instanceId } = await workflow.startBook(id, request));
  } catch (e) {
    await changeProject(
      ctx,
      id,
      undefined,
      (b) => {
        if (b.run.state === "running" && !b.run.instanceId) {
          b.run = { ...b.run, state: "failed", finishedAt: ctx.iso(), error: "the run could not be started" };
        }
      },
      false,
    ).catch(() => undefined);
    throw e;
  }
  return changeProject(
    ctx,
    id,
    undefined,
    (b) => {
      if (b.run.state === "running" && !b.run.instanceId) b.run.instanceId = instanceId;
    },
    false,
  );
}
