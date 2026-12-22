// Waits for a pipeline run to finish by polling the order. Shared by the describe, characters and
// progress steps.
import type { OrderView, PageView } from "./api-types";
import { HOSTED, plainStatus } from "./hosted";
import {
  expectedText,
  heartbeatText,
  PIPELINE,
  type ProgressStage,
  runProgress,
  STAGE_WORDS,
  stepsFor,
} from "./run-progress";
import { errorBox, h, picture, progressBar, type StepContext } from "./ui";

export interface WaitOptions {
  /** Called with every polled order, including the first and the last. */
  onTick?: (order: OrderView) => void;
  intervalMs?: number;
  /** When given, a polling error is shown here as an error box. */
  errorHolder?: HTMLElement;
}

export { PIPELINE, STAGE_WORDS };

/** The current stage in plain words: the first step of this run that is not done yet. */
export function stageLine(order: OrderView): string {
  const next = stepsFor(order.run.until).find(([key]) => order.run.steps[key] !== "done");
  return next ? `Now: ${STAGE_WORDS[next[0]] ?? next[1]}` : "Now: Finishing up";
}

/** True when the page's picture was written by the current run (at or after run.startedAt). */
function drawnThisRun(order: OrderView, p: PageView): boolean {
  const start = order.run.startedAt ? Date.parse(order.run.startedAt) : NaN;
  const at = p.drawnAt ? Date.parse(p.drawnAt) : NaN;
  return !!p.imageUrl && Number.isFinite(start) && Number.isFinite(at) && at >= start;
}

/** The pages a page-redo run draws again; null for any other run. */
function redoSet(order: OrderView): Set<number> | null {
  const list = order.run.until === "book" ? order.run.redoPages : null;
  return list && list.length ? new Set(list) : null;
}

/**
 * "N of M pages drawn" numbers for a book run once the page count is known; null otherwise. For a page redo,
 * M is the number of pages drawn again and N counts only those this run has drawn (redo: true).
 */
export function pageCounts(order: OrderView): { drawn: number; total: number; redo: boolean } | null {
  if (order.run.until !== "book") return null;
  const redo = redoSet(order);
  if (redo) {
    const drawn = (order.pages ?? []).filter((p) => redo.has(p.number) && drawnThisRun(order, p)).length;
    return { drawn: Math.min(drawn, redo.size), total: redo.size, redo: true };
  }
  if (!order.pagesTotal || order.pagesTotal <= 0) return null;
  const drawn = (order.pages ?? []).filter((p) => p.imageUrl).length;
  return { drawn: Math.min(drawn, order.pagesTotal), total: order.pagesTotal, redo: false };
}

/** The counts line: "3 of 11 pages drawn", or "0 of 1 page drawn again" for a page redo. */
export function countsText(c: { drawn: number; total: number; redo: boolean }): string {
  return `${c.drawn} of ${c.total} ${c.total === 1 ? "page" : "pages"} drawn${c.redo ? " again" : ""}`;
}

/** Elapsed time in plain words: "Time so far: 45 seconds", "Time so far: 3 min 05 s". */
export function elapsedText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `Time so far: ${total} second${total === 1 ? "" : "s"}`;
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `Time so far: ${min} min ${String(sec).padStart(2, "0")} s`;
}

/** Milliseconds since the run started, or null when the start time is unknown. */
export function elapsedMs(order: OrderView, now: number = Date.now()): number | null {
  const at = order.run.startedAt ? Date.parse(order.run.startedAt) : NaN;
  return Number.isFinite(at) ? Math.max(0, now - at) : null;
}

/** The pictures already drawn by this run, in order: pages for a book run, character sheets for a sheets run. */
export function livePictures(order: OrderView): Array<{ key: string; url: string; alt: string }> {
  if (order.run.until === "book") {
    const redo = redoSet(order);
    return (order.pages ?? []).flatMap((p) =>
      p.imageUrl && (!redo || (redo.has(p.number) && drawnThisRun(order, p)))
        ? [
            {
              key: `page-${p.number}`,
              url: p.imageUrl,
              alt: p.number === 0 ? "The cover, just drawn" : `Page ${p.number}, just drawn`,
            },
          ]
        : [],
    );
  }
  if (order.run.until === "sheets" && order.sheets) {
    const sheets = order.sheets;
    return order.family.people.flatMap((p) =>
      sheets[p.id] ? [{ key: `sheet-${p.id}`, url: sheets[p.id]!.url, alt: `${p.name}, just drawn` }] : [],
    );
  }
  return [];
}

/**
 * The waiting panel of a run: an animated activity indicator, the current stage in plain words, "N of M pages
 * drawn" (book runs), the time since the run started, the pictures drawn so far (added as they appear), and the
 * log tail in a collapsed "Details for the developer" block. The time ticks every second while the panel is shown.
 */
export function statusBlock(
  prefix: string,
  stage?: ProgressStage,
  signal?: AbortSignal,
): { root: HTMLElement; update(order: OrderView): void } {
  const spinner = h("span", { class: "spinner", "aria-hidden": "true" });
  const lead = h("p", { class: "wait-lead" }, prefix);
  lead.hidden = !prefix;
  const stageEl = h("p", { class: "wait-stage", role: "status", "aria-live": "polite" }, "Starting…");
  const bar = stage
    ? progressBar(
        stage === "making"
          ? "Progress making the book"
          : stage === "characters"
            ? "Progress drawing the characters"
            : "Progress describing the people",
      )
    : null;
  const nowEl = h("p", { class: "wait-now" }); // not a live region
  nowEl.hidden = true;
  const etaEl = h("p", { class: "wait-eta hint" });
  etaEl.hidden = true;
  const beat = h("p", { class: "wait-heartbeat hint" });
  beat.hidden = true;
  const counts = h("p", { class: "wait-counts" });
  counts.hidden = true;
  const elapsed = h("p", { class: "wait-elapsed hint" });
  elapsed.hidden = true;
  const thumbs = h("ul", { class: "thumbs live-thumbs", "aria-label": "Pictures drawn so far" });
  thumbs.hidden = true;
  const log = h("pre", { class: "log" });
  const root = h("div", { class: "wait", "aria-busy": "true" }, [
    h("div", { class: "wait-head" }, [spinner, h("div", {}, [lead, stageEl])]),
    ...(bar ? [bar.root, nowEl, etaEl] : []),
    counts,
    elapsed,
    ...(stage ? [beat] : []),
    thumbs,
    ...(HOSTED ? [] : [h("details", {}, [h("summary", {}, "Details for the developer"), log])]),
  ]);
  const shown = new Map<string, string>(); // key -> url shown
  let last: OrderView | null = null;
  let timer = 0;
  let lastPollAt: number | null = null; // set by polled orders only, not by the first (already known) order
  let updates = 0;
  let sawEta = false;
  const stop = () => {
    if (timer) {
      window.clearInterval(timer);
      timer = 0;
    }
  };
  signal?.addEventListener("abort", stop, { once: true });
  /** Redraws the bar, now line, estimate and heartbeat from the last order; runs every second between polls. */
  const paint = () => {
    if (!last || !stage || !bar) return;
    const now = Date.now();
    const info = runProgress(last, stage, now);
    bar.update(info);
    nowEl.hidden = !info.nowLine;
    nowEl.textContent = info.nowLine ?? "";
    if (info.etaText) sawEta = true;
    const eta = info.etaText ?? (sawEta ? null : expectedText(last, stage));
    etaEl.hidden = !eta;
    etaEl.textContent = eta ?? "";
    beat.hidden = lastPollAt === null;
    if (lastPollAt !== null) beat.textContent = heartbeatText(now - lastPollAt);
  };
  const tick = () => {
    if (signal?.aborted || (!root.isConnected && timer && last)) {
      stop();
      return;
    }
    paint();
    const ms = last ? elapsedMs(last) : null;
    elapsed.hidden = ms === null;
    if (ms !== null) elapsed.textContent = elapsedText(ms);
  };
  return {
    root,
    update(order) {
      last = order;
      if (updates++ > 0) lastPollAt = Date.now();
      stageEl.textContent = stageLine(order);
      const c = pageCounts(order);
      counts.hidden = !c;
      bar?.showText(!c);
      if (c) counts.textContent = countsText(c);
      for (const pic of livePictures(order)) {
        if (shown.get(pic.key) === pic.url) continue;
        const item = h("li", { "data-key": pic.key }, [picture(pic.url, pic.alt)]);
        const old = thumbs.querySelector(`li[data-key="${pic.key}"]`);
        if (old) old.replaceWith(item);
        else thumbs.append(item);
        shown.set(pic.key, pic.url);
      }
      thumbs.hidden = shown.size === 0;
      log.textContent = [order.run.status, ...order.run.logTail].filter(Boolean).join("\n");
      tick();
      if (!timer && !signal?.aborted && typeof window !== "undefined") timer = window.setInterval(tick, 1000);
    },
  };
}

/** True when the run stopped early: a failure, a missing key or the spend cap. */
export function runStoppedEarly(order: OrderView): boolean {
  return order.run.state === "failed" || order.run.status.startsWith("stopped:");
}

/** The run's status in plain words. */
export function plainRunStatus(status: string): string {
  return plainStatus(status, HOSTED);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      window.clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const t = window.setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/**
 * Polls getOrder while run.state is "running" and resolves with the final order. Stops (resolving with the
 * last order seen) when ctx.signal is aborted, and on a polling error (shown with errorBox in errorHolder).
 */
export async function waitForRun(ctx: StepContext, opts: WaitOptions = {}): Promise<OrderView> {
  const { onTick, intervalMs = 2000, errorHolder } = opts;
  const signal = ctx.signal;
  const first = ctx.order;
  if (!first) throw new Error("No order yet.");
  let last: OrderView = first;
  for (;;) {
    if (signal.aborted) return last;
    try {
      last = await ctx.api.getOrder(last.orderId);
    } catch (e) {
      errorHolder?.replaceChildren(errorBox(e));
      return last;
    }
    if (signal.aborted) return last;
    ctx.setOrder(last);
    onTick?.(last);
    if (last.run.state !== "running") return last;
    await sleep(intervalMs, signal);
  }
}
