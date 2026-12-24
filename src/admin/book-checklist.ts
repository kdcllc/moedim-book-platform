// Pure logic of the Books views: the engine steps, the merged list of books and drafts, approval counts, run words
// and error words (docs/family-book/book-engine.md). No DOM work and no fetch.
import {
  BOOK_STEPS,
  type BookPageView,
  type BookProjectSummary,
  type BookProjectView,
  type BookRunRequest,
  type BookRunView,
  type BookStage,
  type BookStep,
  type CatalogEntryView,
  type CatalogStatus,
} from "../create/api-types";

const STEP_LABELS: Record<BookStep, string> = {
  manuscript: "Manuscript",
  approve: "Approve text",
  setup: "Characters and scenes",
  pictures: "Pictures",
  publish: "Publish",
};

export const stepLabel = (s: BookStep): string => STEP_LABELS[s];

/** The step named by a route part (`#books/<id>/approve`), or null for anything else. */
export function parseStep(seg: string | undefined): BookStep | null {
  return BOOK_STEPS.find((s) => s === seg) ?? null;
}

const indexOf = (s: BookStep): number => BOOK_STEPS.indexOf(s);

/** A step may be opened when the book has reached it: the current step and every step before it. */
export function canOpen(reached: BookStep, target: BookStep): boolean {
  return indexOf(target) <= indexOf(reached);
}

export interface StepItem {
  step: BookStep;
  label: string;
  number: number;
  /** `current`: the step on screen; `open`: reached, can be revisited; `locked`: not reached yet. */
  state: "current" | "open" | "locked";
}

/** The five engine steps for a book that has reached `reached` and shows `shown`. */
export function stepItems(reached: BookStep, shown: BookStep): StepItem[] {
  return BOOK_STEPS.map((step, i) => ({
    step,
    label: STEP_LABELS[step],
    number: i + 1,
    state: step === shown ? "current" : canOpen(reached, step) ? "open" : "locked",
  }));
}

// --- the parts of the Manuscript step ---

const MANUSCRIPT_PARTS = ["describe", "upload", "outline", "pages"] as const;
export type ManuscriptPart = (typeof MANUSCRIPT_PARTS)[number];

/** The part named by a route part (`#books/<id>/manuscript/outline`), or null for anything else. */
export const parsePart = (seg: string | undefined): ManuscriptPart | null =>
  MANUSCRIPT_PARTS.find((p) => p === seg) ?? null;

const PART_NUMBER: Record<ManuscriptPart, number> = { describe: 1, upload: 1, outline: 2, pages: 3 };
const PART_TITLE: Record<ManuscriptPart, string> = {
  describe: "Describe the book",
  upload: "Upload your file",
  outline: "Check the outline",
  pages: "Read and edit the pages",
};

export const partTitle = (p: ManuscriptPart): string => PART_TITLE[p];
export const partNumber = (p: ManuscriptPart): number => PART_NUMBER[p];
/** "Part 1 of 3: Describe the book" */
export const partLine = (p: ManuscriptPart): string => `Part ${PART_NUMBER[p]} of 3: ${PART_TITLE[p]}`;

type PartView = Pick<BookProjectView, "pages" | "outline" | "run">;

/** Describe and upload are always open; the outline needs an outline and the pages need pages. */
export function canOpenPart(v: PartView, p: ManuscriptPart): boolean {
  if (p === "outline") return (v.outline?.length ?? 0) > 0;
  if (p === "pages") return v.pages.length > 0;
  return true;
}

/** The part that is next to do: where a run is working, or the furthest part the book has reached. */
export function nextPart(v: PartView, start: "describe" | "upload" = "describe"): ManuscriptPart {
  if (v.run.state === "running") {
    const at = v.run.current?.step;
    if (at === "outline") return "describe";
    if (at === "drafts") return "outline";
  }
  if (v.pages.length > 0) return "pages";
  if ((v.outline?.length ?? 0) > 0) return "outline";
  return start;
}

/** The part a finished run leads on to, and the part the person must still be on to be moved there by itself. */
export function partAfterRun(stage: string | null): { from: ManuscriptPart; to: ManuscriptPart } | null {
  if (stage === "outline") return { from: "describe", to: "outline" };
  if (stage === "drafts") return { from: "outline", to: "pages" };
  return null;
}

/** A book id made from a title: lowercase letters, digits and single hyphens, at most 40; "" when nothing is left. */
const LETTERS = new Map([
  ["\u00df", "ss"],
  ["\u00e6", "ae"],
  ["\u00f8", "o"],
  ["\u0153", "oe"],
  ["\u0142", "l"],
  ["\u0111", "d"],
  ["\u00f0", "d"],
  ["\u00fe", "th"],
]);

export function idFromTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\u00df\u00e6\u00f8\u0153\u0142\u0111\u00f0\u00fe]/g, (c) => LETTERS.get(c) ?? c)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

// --- the list of books ---

export interface BookRow {
  id: string;
  title: string;
  status: CatalogStatus;
  /** The version readers get; null for a draft that was never published. */
  version: string | null;
  /** The step of the project, or null when the book has no project. */
  step: BookStep | null;
  hasProject: boolean;
  inCatalog: boolean;
  updatedAt: string;
}

/** Catalog books first, in the catalog's order, then drafts that are not in the catalog, newest first. */
export function mergeBooks(catalog: CatalogEntryView[], projects: BookProjectSummary[]): BookRow[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const rows: BookRow[] = catalog.map((b) => {
    const p = byId.get(b.id);
    return {
      id: b.id,
      title: b.title,
      status: b.status,
      version: b.status === "draft" && !p?.publishedVersion ? null : b.version,
      step: p?.step ?? null,
      hasProject: !!p,
      inCatalog: true,
      updatedAt: p && p.updatedAt > b.updatedAt ? p.updatedAt : b.updatedAt,
    };
  });
  const seen = new Set(catalog.map((b) => b.id));
  const drafts = projects
    .filter((p) => !seen.has(p.id))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1))
    .map(
      (p): BookRow => ({
        id: p.id,
        title: p.title,
        status: "draft",
        version: p.publishedVersion,
        step: p.step,
        hasProject: true,
        inCatalog: false,
        updatedAt: p.updatedAt,
      }),
    );
  return [...rows, ...drafts];
}

// --- approval ---

export const pagesLeft = (pages: Array<Pick<BookPageView, "approved">>): number =>
  pages.filter((p) => !p.approved).length;

export function approvalLine(left: number, total: number): string {
  if (total === 0) return "There are no pages to approve yet.";
  if (left === 0) return `All ${total} ${total === 1 ? "page is" : "pages are"} approved.`;
  return `${left} of ${total} ${total === 1 ? "page" : "pages"} still to approve.`;
}

/** What editing an approved page does, said once on the approval step. */
export const EDIT_APPROVED_NOTE =
  "If you change the words of an approved page, only that page loses its approval and needs approving again. Its picture stays, marked as made for the older words.";

/** What the pages are called on screen: the first page is "Cover" (number 0); the others count up from 1 in list order. */
export function pageLabels(pages: Array<Pick<BookPageView, "number">>): Map<number, string> {
  const out = new Map<number, string>();
  let n = 0;
  for (const p of pages) out.set(p.number, p.number === 0 ? "Cover" : `Page ${++n}`);
  return out;
}

// --- moving items ---

/** A copy of `items` with the item at `from` moved to `to`; the same list when either is out of range. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const out = items.slice();
  const [moved] = out.splice(from, 1);
  if (moved !== undefined) out.splice(to, 0, moved);
  return out;
}

/** The first page number not in `taken`, counting up from `from`. */
export function freeNumber(taken: number[], from = 1): number {
  const used = new Set(taken);
  let n = from;
  while (used.has(n)) n++;
  return n;
}

/** Paragraphs of a textarea: blocks separated by blank lines, trimmed, empty ones dropped. */
export const toParagraphs = (raw: string): string[] =>
  raw
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/** One item per line, trimmed, empty lines dropped. */
export const toLines = (raw: string): string[] =>
  raw
    .split("\n")
    .map((p) => p.trim())
    .filter(Boolean);

/** A comma- or newline-separated list, trimmed, empty ones dropped. */
export const toList = (raw: string): string[] =>
  raw
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

// --- money and runs ---

export const dollars = (n: number): string => `$${(Number(n) || 0).toFixed(2)}`;

/** "Spent $1.20 of the $20.00 limit for this book. $18.80 left." */
export function spendLine(spent: number, cap: number): string {
  const left = Math.max(0, cap - spent);
  return `Spent ${dollars(spent)} of the ${dollars(cap)} limit for this book. ${dollars(left)} left.`;
}

/** The line next to a spending button: the estimate, then the spend against the cap. */
export function estimateLine(usd: number, items: number, spent: number, cap: number): string {
  const what = items === 1 ? "1 item" : `${items} items`;
  const over = spent + usd > cap ? " This may pass the limit; the work stops when the limit is reached." : "";
  return `About ${dollars(usd)} for ${what}. ${spendLine(spent, cap)}${over}`;
}

/** Polling is for a running job on a page the person can see; a hidden page asks nothing. */
export const shouldPoll = (visible: boolean, run: Pick<BookRunView, "state">): boolean =>
  visible && run.state === "running";

const STAGE_WORDS: Record<string, string> = {
  outline: "Writing the outline",
  drafts: "Drafting the pages",
  setup: "Setting up the book",
  sheets: "Drawing the characters",
  pictures: "Drawing the pictures",
  coloring: "Making the coloring pages",
  questions: "Suggesting questions",
};

export interface RunProgress {
  done: number;
  total: number;
  /** Visible text and the progress bar's value text. */
  label: string;
  stageLabel: string;
}

/** The progress of a running run, from its current item; null when it is not running. */
export function runProgress(run: BookRunView): RunProgress | null {
  if (run.state !== "running") return null;
  const cur = run.current;
  const stageLabel = cur ? (STAGE_WORDS[cur.step] ?? "Working") : "Starting";
  if (!cur) return { done: 0, total: 0, label: "Starting the work…", stageLabel };
  const done = Math.max(0, cur.index - 1);
  return { done, total: cur.total, label: `${stageLabel}: ${cur.label} (${cur.index} of ${cur.total})`, stageLabel };
}

export interface RunNote {
  kind: "ok" | "warn" | "bad";
  text: string;
}

/** The sentence that says how the last run ended; null for a run that is idle or still going. */
export function runNote(run: BookRunView): RunNote | null {
  if (run.state === "done") return { kind: "ok", text: `The last run finished. It spent ${dollars(run.spentUsd)}.` };
  if (run.state === "stopped") {
    const cap = (run.status ?? "").includes("spend cap");
    return {
      kind: "warn",
      text: cap
        ? "The work stopped because the spending limit for this book was reached. Everything made so far is kept."
        : "The work stopped. Everything made so far is kept.",
    };
  }
  if (run.state === "failed") {
    const why = run.error ? ` ${sentence(run.error)}` : "";
    return {
      kind: "bad",
      text: `The last run did not finish.${why} Everything made so far is kept; you can run it again.`,
    };
  }
  return null;
}

// --- errors ---

/** "the file is empty" becomes "The file is empty." */
export function sentence(text: string): string {
  const t = text.trim();
  if (!t) return "";
  const up = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(up) ? up : `${up}.`;
}

/** A write that lost to another change of the same book (the API words it "the book changed ..."). */
export function isConflict(status: number, message: string): boolean {
  return status === 409 && /\bchanged\b/i.test(message);
}

export const CONFLICT_TEXT =
  "Someone else changed these words while you were typing. Your words are still here. Reload to see the saved words next to yours.";

/**
 * The saved value of a typed field (its `data-draft` key) in a project: a string, `null` when the thing it belongs to
 * is not in the project (any more), `undefined` for a field with no saved counterpart (a new item, a note).
 */
function draftBase(view: BookProjectView, key: string): string | null | undefined {
  const [kind, id, part] = key.split(":");
  if (kind === "page") {
    const p = view.pages.find((x) => x.number === Number(id));
    if (!p) return null;
    if (part === "title") return p.title;
    if (part === "text") return p.text.join("\n\n");
    if (part === "refs") return p.references.join(", ");
    if (part === "questions") return (p.questions ?? []).join("\n");
  }
  if (kind === "outline") {
    const o = view.outline?.find((x) => x.number === Number(id));
    if (!o) return null;
    if (part === "title") return o.title;
    if (part === "summary") return o.summary;
    if (part === "refs") return o.references.join(", ");
  }
  if (kind === "style" && id) {
    if (!view.style) return null;
    if (id === "image") return view.style.imageStyle;
    if (id === "coloring") return view.style.coloringStyle;
    if (id === "rules") return view.style.promptRules.join("\n");
  }
  if (kind === "cast") {
    const c = view.cast.find((x) => x.id === id);
    if (!c) return null;
    if (part === "desc") return c.description;
  }
  if (kind === "scene") {
    const p = view.pages.find((x) => x.number === Number(id));
    if (!p) return null;
    if (part === "prompt") return p.scene?.prompt ?? "";
    if (part === "alt") return p.scene?.alt ?? "";
  }
  if (kind === "brief" && id) {
    if (!view.brief) return null;
    const v = (view.brief as unknown as Record<string, unknown>)[id];
    return typeof v === "string" || typeof v === "number" ? String(v) : undefined;
  }
  return undefined;
}

/** True when a field in `keys` has another saved value in `after` than in `before`: someone changed those words. */
export const serverChanged = (before: BookProjectView, after: BookProjectView, keys: string[]): boolean =>
  keys.some((k) => {
    const was = draftBase(before, k);
    return was !== undefined && was !== draftBase(after, k);
  });

// --- what a step's view gets from the project frame (book-project.ts) ---

/** What a step's view may do with the open project. */
export interface ProjectSession {
  /** The project as last loaded or saved. */
  readonly view: BookProjectView;
  /** Starts or continues a write: shows `working`, then `done` or the error next to the step; applies the new project. */
  save(opts: SaveOptions, send: (expectedUpdatedAt: string) => Promise<BookProjectView>): Promise<boolean>;
  /** Paid work: the estimate and the spend against the limit, then the button. */
  spend(opts: SpendOptions): HTMLElement;
  /** True when a typed field has words that are not saved; with `prefix`, only fields whose `data-draft` starts with it. */
  isDirty(prefix?: string): boolean;
  /** The spending limit stops paid work: it was reached, the last run stopped at it, or a start was refused for it. */
  readonly capHit: boolean;
  /** Shows a line in the step's message area. */
  say(text: string, bad?: boolean): void;
  go(step: BookStep): void;
  /** The part of the Manuscript step on screen. */
  readonly part: ManuscriptPart;
  /** Opens another part of the Manuscript step. */
  goPart(part: ManuscriptPart, note?: string): void;
}

interface SaveOptions {
  working: string;
  done: string;
  buttons?: HTMLButtonElement[];
  /** `data-draft` keys starting with this are now saved: they are not carried over to the redrawn step. */
  saved?: string;
}

export interface SpendOptions {
  label: string;
  stage: BookStage;
  request: () => BookRunRequest;
  /** What the price is asked for when the button works on some items only (pages, characters, a redo). */
  scope?: { pages?: number[]; cast?: string[]; redo?: boolean };
  /** `data-draft` keys starting with this are used up when the work starts (a note); they are not kept. */
  used?: string;
  /** Why the button is off, or null. */
  disabledWhy?: string | null;
  /** Called when the work has started (not when the start is refused). */
  started?: () => void;
  /** An element key so a redraw can put focus back. */
  key?: string;
  /** Said instead of the button when the estimate finds nothing to do (no items, $0.00). */
  nothingLeft?: string;
  /** Runs first, in the same click (it saves typed words); the work starts only when it answers true. */
  before?: () => Promise<boolean>;
}
