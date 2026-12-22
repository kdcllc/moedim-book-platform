// Pure progress numbers for the long wizard steps, computed only from an OrderView. No DOM here.
import type { OrderView, RunCurrent } from "./api-types";

/** Pipeline step names (as the runner records them) with their plain-words labels, in run order. */
export const PIPELINE: ReadonlyArray<[string, string]> = [
  ["photos", "Photos checked"],
  ["descriptions", "People described"],
  ["sheets", "Characters drawn"],
  ["plan", "Pages planned"],
  ["scenes", "Scenes written"],
  ["pages", "Pages drawn"],
  ["coloring", "Coloring pages drawn"],
  ["reader-copies", "Reader copies made"],
  ["assemble", "Book put together"],
  ["pdf", "Print PDF made"],
];

/** What each pipeline step is doing, in plain words (present tense). */
export const STAGE_WORDS: Readonly<Record<string, string>> = {
  photos: "Checking the photos",
  descriptions: "Describing each person",
  sheets: "Drawing the characters",
  plan: "Planning who is on each page",
  scenes: "Writing the scene for each page",
  pages: "Drawing the pages",
  coloring: "Making the coloring pages",
  "reader-copies": "Making the pictures ready for reading",
  assemble: "Putting the book together",
  pdf: "Making the print PDF",
};

/** The pipeline steps a run with this `until` goes through. */
export function stepsFor(until: OrderView["run"]["until"]): ReadonlyArray<[string, string]> {
  const last = until === "descriptions" ? "descriptions" : until === "sheets" ? "sheets" : "pdf";
  return PIPELINE.slice(0, PIPELINE.findIndex(([key]) => key === last) + 1);
}

export type ProgressStage = "describe" | "characters" | "making";

export interface ProgressInfo {
  done: number;
  /** 0 = unknown (an indeterminate bar). */
  total: number;
  /** Visible text and aria-valuetext, e.g. "5 of 12 pictures drawn". */
  label: string;
  /** What is being done now, in plain words; a change of it is announced. */
  stageLabel: string;
  /** "Now: Describing Grandma (2 of 7)" from run.current; null without it. Not announced. */
  nowLine: string | null;
  /** "About 3 minutes left" and similar; null unless a per-item bar has run.current. Not announced. */
  etaText: string | null;
}

/** Typical time of one item per pipeline step in ms, used when the run has no average yet. */
export const TYPICAL_ITEM_MS: Readonly<Record<string, number>> = {
  photos: 15000,
  descriptions: 30000,
  sheets: 60000,
  scenes: 20000,
  pages: 90000,
  coloring: 45000,
};

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function clamp(done: number, total: number): number {
  return Math.max(0, Math.min(done, total));
}

/** Pictures of the book drawn so far out of the pages this run draws; null when the total is unknown. */
function pictureCounts(order: OrderView): { done: number; total: number } | null {
  const redo =
    order.run.until === "book" && order.run.redoPages && order.run.redoPages.length
      ? new Set(order.run.redoPages)
      : null;
  if (redo) {
    const start = order.run.startedAt ? Date.parse(order.run.startedAt) : NaN;
    const done = (order.pages ?? []).filter((p) => {
      const at = p.drawnAt ? Date.parse(p.drawnAt) : NaN;
      return redo.has(p.number) && !!p.imageUrl && Number.isFinite(start) && Number.isFinite(at) && at >= start;
    }).length;
    return { done: clamp(done, redo.size), total: redo.size };
  }
  const total = order.pagesTotal;
  if (!total || total <= 0) return null;
  return { done: clamp((order.pages ?? []).filter((p) => p.imageUrl).length, total), total };
}

const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** "Now: Describing Grandma (2 of 7)" for the item in progress. */
function nowLineOf(cur: RunCurrent): string {
  const at = `(${cur.index} of ${cur.total})`;
  const l = cur.label;
  switch (cur.step) {
    case "photos":
      return `Now: Checking ${l}'s photos ${at}`;
    case "descriptions":
      return `Now: Describing ${l} ${at}`;
    case "sheets":
      return `Now: Drawing ${l} ${at}`;
    case "scenes":
      return `Now: Writing the scene for ${lowerFirst(l)} ${at}`;
    case "pages":
      return `Now: Drawing ${lowerFirst(l)} ${at}`;
    case "coloring":
      return `Now: Making the coloring page for ${lowerFirst(l)} ${at}`;
    default:
      return `Now: Working on ${lowerFirst(l)} ${at}`;
  }
}

/** "About 3 minutes left" wording from the time left and how long this item has already taken. */
function etaWords(leftMs: number, elapsed: number, itemMs: number): string {
  if (elapsed > 2 * itemMs) return "Taking a bit longer than usual — still working";
  if (leftMs < 60000) return "Less than a minute left";
  if (leftMs < 120000) return "About a minute left";
  return `About ${Math.ceil(leftMs / 60000)} minutes left`;
}

/** "This usually takes about 4 minutes for 7 people", shown under the bar until the first estimate; null when unknown. */
export function expectedText(order: OrderView, stage: ProgressStage): string | null {
  const mins = (ms: number) => Math.max(1, Math.ceil(ms / 60000));
  const minutes = (n: number) => `${n} ${plural(n, "minute", "minutes")}`;
  if (stage === "making") {
    const pages = order.pagesTotal;
    if (!pages || pages <= 0) return null;
    return `This usually takes about ${minutes(mins(pages * TYPICAL_ITEM_MS.pages! + pages * TYPICAL_ITEM_MS.coloring!))}`;
  }
  const people = order.family.people.length;
  if (people <= 0) return null;
  const per = stage === "describe" ? TYPICAL_ITEM_MS.descriptions! : TYPICAL_ITEM_MS.sheets!;
  return `This usually takes about ${minutes(mins(people * per))} for ${people} ${plural(people, "person", "people")}`;
}

/** "Still working — last update just now" / "… N seconds ago". */
export function heartbeatText(sinceMs: number): string {
  const s = Math.max(0, Math.floor(sinceMs / 1000));
  return s < 2 ? "Still working — last update just now" : `Still working — last update ${s} seconds ago`;
}

/**
 * Real counts for one long step. Never `done > total`; an unknown total gives `total: 0` (indeterminate). With
 * `run.current`, a per-item bar's `done` gains the share of the current item likely finished (at most 90%), so the
 * bar keeps moving between items; the label always shows whole counts.
 */
export function runProgress(order: OrderView, stage: ProgressStage, now: number = Date.now()): ProgressInfo {
  const cur = order.run.current ?? null;
  const nowLine = cur ? nowLineOf(cur) : null;
  const itemMs = cur ? (cur.avgItemMs ?? TYPICAL_ITEM_MS[cur.step] ?? 30000) : 0;
  const elapsed = cur ? Math.max(0, now - Date.parse(cur.itemStartedAt) || 0) : 0;
  const frac = cur ? Math.min(0.9, elapsed / itemMs) : 0;
  /** The bar value with the current item's share added when `cur` is on one of `steps`. */
  const smooth = (existing: number, total: number, steps: string[]) =>
    cur && steps.includes(cur.step) ? Math.min(total, Math.max(existing, cur.index - 1) + frac) : existing;
  const eta = (left: number) => (cur ? etaWords(left, elapsed, itemMs) : null);

  const people = order.family.people;
  if (stage === "describe" || stage === "characters") {
    const isDescribe = stage === "describe";
    const key = isDescribe ? "descriptions" : "sheets";
    const total = people.length;
    const have = clamp(
      people.filter((p) => (isDescribe ? order.descriptions?.[p.id] : order.sheets?.[p.id])).length,
      total,
    );
    const done = smooth(have, total, [key]);
    const whole = Math.floor(done);
    const noun = isDescribe ? plural(total, "person", "people") : plural(total, "character", "characters");
    const label = total ? `${whole} of ${total} ${noun} ${isDescribe ? "described" : "drawn"}` : "Working…";
    let etaText: string | null = null;
    if (cur && total) {
      if (cur.step === key) etaText = eta((total - done) * itemMs);
      else if (isDescribe && cur.step === "photos") {
        etaText = eta((cur.total - cur.index + 1 - frac) * itemMs + total * TYPICAL_ITEM_MS.descriptions!);
      }
    }
    return { done, total, label, stageLabel: STAGE_WORDS[key]!, nowLine, etaText };
  }
  const steps = stepsFor(order.run.until);
  const current = steps.find(([key]) => order.run.steps[key] !== "done");
  const stageLabel = current ? (STAGE_WORDS[current[0]] ?? current[1]) : "Finishing up";
  const pics = pictureCounts(order);
  const redo = order.run.until === "book" && !!order.run.redoPages?.length;
  if (pics && (redo || current?.[0] === "pages")) {
    const done = smooth(pics.done, pics.total, redo ? ["pages", "coloring"] : ["pages"]);
    const whole = Math.floor(done);
    return {
      done,
      total: pics.total,
      stageLabel,
      nowLine,
      label: `${whole} of ${pics.total} ${plural(pics.total, "picture", "pictures")} drawn${redo ? " again" : ""}`,
      etaText: cur ? eta((pics.total - done) * itemMs) : null,
    };
  }
  const total = steps.length;
  const done = clamp(steps.filter(([key]) => order.run.steps[key] === "done").length, total);
  return { done, total, label: `${done} of ${total} steps done`, stageLabel, nowLine, etaText: null };
}
