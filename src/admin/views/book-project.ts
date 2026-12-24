// One book project: the page frame of the engine steps (`#books/<id>` and `#books/<id>/<step>`). It loads the project,
// draws the steps, the spend line and the progress of a running job, polls while a job runs and the page is visible,
// and gives each step's view a session to save with and to start paid work with.
//
// Every step has its renderer in STEP_RENDERERS below, each in its own file.
import type { BookEstimateView, BookProjectView, BookStep } from "../../create/api-types";
import { progressBar } from "../../create/ui";
import { AdminApiError, adminApi } from "../api";
import {
  CONFLICT_TEXT,
  canOpen,
  canOpenPart,
  dollars,
  estimateLine,
  isConflict,
  type ManuscriptPart,
  nextPart,
  type ProjectSession,
  parsePart,
  parseStep,
  partAfterRun,
  runNote,
  runProgress,
  type SpendOptions,
  sentence,
  serverChanged,
  shouldPoll,
  spendLine,
  stepItems,
} from "../book-checklist";
import { rememberStart, startOf } from "../book-start";
import { hrefOf, setLeaveGuard } from "../router";
import { button, emptyState, h, loadingState, msgRegion, pageHeader, setMsg, type ViewContext } from "../ui";
import { renderApprove } from "./book-approve";
import { frameStep, syncPrimary } from "./book-frame";
import { renderManuscript } from "./book-manuscript";
import { setOpenPage } from "./book-page-list";
import { showPage } from "./book-pages";
import { renderPictures } from "./book-pictures";
import { renderPublish } from "./book-publish";
import { renderSetup } from "./book-setup";
import "./books.css";

type StepRenderer = (session: ProjectSession) => HTMLElement;

const STEP_RENDERERS: Record<BookStep, StepRenderer> = {
  manuscript: renderManuscript,
  approve: renderApprove,
  setup: renderSetup,
  pictures: renderPictures,
  publish: renderPublish,
};

const POLL_MS = 2000;
const LEAVE_TEXT = "You have words that are not saved. Leave without saving them?";

interface Live {
  ctx: ViewContext;
  id: string;
  view: BookProjectView;
  shown: BookStep;
  /** The part of the Manuscript step on screen. */
  part: ManuscriptPart;
  /** Typed words are being saved and work is being started in one click: no second start in between. */
  starting: boolean;
  /** The stage of the work started or seen running last (what a finished run leads on from). */
  runStage: string | null;
  timer: number | null;
  head: HTMLElement;
  banner: HTMLElement;
  runBox: HTMLElement;
  runLive: HTMLElement;
  msg: HTMLElement;
  body: HTMLElement;
  estimates: Map<string, Promise<BookEstimateView>>;
  /** Writes and runs go one after the other, each with the newest `updatedAt`. */
  queue: Promise<unknown>;
  /** Where focus was when a save or a run was asked (its button is disabled while it goes): `""` = somewhere in the step. */
  wantFocus: string | null;
  /** A start was refused for the spending limit; it is forgotten when the limit is raised. */
  capRefused: boolean;
  /** The run (by its times) whose "stopped at the limit" notice was dismissed by raising the limit. */
  capDismissed: string | null;
  onVisible: () => void;
  onUnload: (ev: BeforeUnloadEvent) => void;
}

let live: Live | null = null;

type Draft = HTMLInputElement | HTMLTextAreaElement;

function drafts(root: HTMLElement): Draft[] {
  return Array.from(root.querySelectorAll<Draft>("[data-draft]"));
}

const dirtyIn = (root: HTMLElement, prefix = ""): boolean =>
  drafts(root).some((c) => c.value !== c.defaultValue && (c.dataset.draft ?? "").startsWith(prefix));

function stop(l: Live): void {
  if (l.timer !== null) window.clearInterval(l.timer);
  l.timer = null;
}

// --- drawing ---

function drawHead(l: Live): void {
  const v = l.view;
  const items = stepItems(v.step, l.shown);
  const nav = h("nav", { "aria-label": "Steps of this book" }, [
    h(
      "ol",
      { class: "stepper books-stepper" },
      items.map((it) => {
        const label = [
          h("span", { class: "step-no" }, String(it.number)),
          " ",
          h("span", { class: "step-label" }, it.label),
        ];
        if (it.state === "locked")
          return h("li", { class: "locked" }, [
            h("span", {}, label),
            h("span", { class: "sr-only" }, ", not reached yet"),
          ]);
        return h(
          "li",
          { "aria-current": it.state === "current" ? "step" : null },
          h("a", { href: hrefOf("books", v.id, it.step) }, label),
        );
      }),
    ),
  ]);
  const live1 = v.published ? `Live version ${v.published.version}.` : "Not published yet.";
  l.head.replaceChildren(
    pageHeader(v.title, [v.subtitle, v.ages ? `Ages ${v.ages}` : ""].filter(Boolean).join(" · ") || undefined),
    h("p", { class: "hint" }, `${live1} ${spendLine(v.spentUsd, v.capUsd)}`),
    nav,
  );
}

const STAGE_STEP: Record<string, BookStep> = {
  outline: "manuscript",
  drafts: "manuscript",
  questions: "manuscript",
  setup: "setup",
  sheets: "setup",
  pictures: "pictures",
  coloring: "pictures",
};
/** The step each book's newest run belongs to, kept while the page is open (a finished run does not say). */
const lastRunStep = new Map<string, BookStep>();

function drawRun(l: Live): void {
  const run = l.view.run;
  const p = runProgress(run);
  if (p) {
    const bar = progressBar("Work in progress");
    bar.update({
      done: p.done,
      total: p.total,
      label: p.label,
      stageLabel: p.stageLabel,
      nowLine: null,
      etaText: null,
    });
    l.runBox.replaceChildren(
      h("h3", {}, "Work in progress"),
      bar.root,
      h("p", {}, `Now: ${p.label}`),
      h(
        "p",
        { class: "hint" },
        "You can keep this page open or close it. The work keeps going and shows here when you come back.",
      ),
    );
    return;
  }
  const note = runNote(run);
  // The note of a finished run shows on the step that ran it, not on every step.
  // When the step of the run is unknown (a reload, or another tab ran it), only a note about a problem shows.
  const ranHere = lastRunStep.get(l.id);
  const problem = !!note && (note.kind !== "ok" || run.refused.length > 0);
  if (!note || (ranHere ? ranHere !== l.shown : !problem)) {
    l.runBox.replaceChildren();
    return;
  }
  l.runBox.replaceChildren(
    h("p", { class: note.kind === "bad" ? "adm-msg bad" : note.kind === "warn" ? "books-warn" : "adm-msg" }, note.text),
  );
}

function drawBody(l: Live, carry: Map<string, string>, ticks: Map<string, boolean>): void {
  const step = frameStep(STEP_RENDERERS[l.shown](sessionOf(l)), {
    step: l.shown,
    reached: l.view.step,
    part: l.part,
    hasOutline: canOpenPart(l.view, "outline"),
    hasPages: canOpenPart(l.view, "pages"),
    go: (to) => l.ctx.navigate(hrefOf("books", l.id, to)),
    goPart: (part) => l.ctx.navigate(hrefOf("books", l.id, "manuscript", part)),
  });
  l.body.replaceChildren(step);
  syncPrimary(l.body);
  for (const c of drafts(l.body)) {
    const kept = carry.get(c.dataset.draft ?? "");
    if (kept !== undefined) c.value = kept;
  }
  // A tick changed here (not the server's value) stays as it is, whatever was saved meanwhile.
  for (const box of l.body.querySelectorAll<HTMLInputElement>("input[data-mark]")) {
    const kept = ticks.get(box.dataset.mark ?? "");
    if (kept !== undefined) box.checked = kept;
  }
}

const headingOf = (l: Live): HTMLElement | null => {
  const hd = l.body.querySelector<HTMLElement>("[data-part-heading]") ?? l.body.querySelector<HTMLElement>("h3");
  hd?.setAttribute("tabindex", "-1");
  return hd;
};

/**
 * Redraws everything for a project that was just saved or loaded. Typed words of other fields are carried over;
 * `saved: null` drops them all. With `side`, a carried field gets the saved words shown under it (after a reload that
 * followed a conflict). Focus stays on the control it was on, or goes to the step's heading, never to the page.
 */
function applyView(l: Live, v: BookProjectView, saved?: string | null, side = false): void {
  const carry = new Map<string, string>();
  for (const c of drafts(l.body)) {
    const key = c.dataset.draft ?? "";
    if (saved !== null && c.value !== c.defaultValue && !(saved && key.startsWith(saved))) carry.set(key, c.value);
  }
  const ticks = new Map<string, boolean>();
  if (saved !== null)
    for (const box of l.body.querySelectorAll<HTMLInputElement>("input[data-mark]"))
      if (box.checked !== box.defaultChecked) ticks.set(box.dataset.mark ?? "", box.checked);
  const active = document.activeElement as HTMLElement | null;
  const had = (!!active && l.body.contains(active)) || l.wantFocus !== null;
  const typing = active?.dataset?.draft && l.body.contains(active) ? active : null;
  const caret = typing ? [(typing as Draft).selectionStart, (typing as Draft).selectionEnd] : null;
  const focusKey = (active && l.body.contains(active) ? active.dataset.key : undefined) ?? (l.wantFocus || undefined);
  l.wantFocus = null;
  const ranStep = v.run.state === "running" ? STAGE_STEP[v.run.current?.step ?? ""] : undefined;
  if (ranStep) lastRunStep.set(l.id, ranStep);
  if (v.run.state === "running" && v.run.current?.step) l.runStage = v.run.current.step;
  if (v.capUsd > l.view.capUsd) {
    l.capRefused = false;
    l.capDismissed = runKey(v.run);
  }
  l.view = v;
  l.estimates.clear();
  l.banner.replaceChildren();
  drawHead(l);
  drawRun(l);
  drawBody(l, carry, ticks);
  if (side)
    for (const c of drafts(l.body))
      if (c.value !== c.defaultValue)
        c.closest(".field")?.append(
          h("p", { class: "books-saved" }, [h("strong", {}, "Saved words: "), c.defaultValue || "(nothing)"]),
        );
  const again = typing ? l.body.querySelector<Draft>(`[data-draft="${CSS.escape(typing.dataset.draft ?? "")}"]`) : null;
  if (again) {
    again.focus();
    const [from, to] = caret ?? [];
    if (typeof from === "number" && typeof to === "number") again.setSelectionRange(from, to);
  } else if (had) {
    const t = focusKey ? l.body.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(focusKey)}"]`) : null;
    (t && !t.disabled ? t : headingOf(l))?.focus();
  }
  if (v.run.state === "running") startPolling(l);
}

const runKey = (r: BookProjectView["run"]): string => `${r.startedAt ?? ""}|${r.finishedAt ?? ""}`;

function showConflict(l: Live): void {
  if (l.banner.firstChild) return;
  l.banner.replaceChildren(
    h("div", { class: "books-warn", role: "alert" }, [
      h("p", {}, CONFLICT_TEXT),
      button("Reload the newest version", () => void reload(l), { primary: true }),
    ]),
  );
}

async function reload(l: Live): Promise<void> {
  try {
    applyView(l, await adminApi.project(l.id), undefined, true);
    setMsg(l.msg, "Reloaded the newest version. Your typed words are kept; the saved words show under them.");
    (drafts(l.body).find((c) => c.value !== c.defaultValue) ?? headingOf(l))?.focus();
  } catch (e) {
    setMsg(l.msg, `The book could not be loaded. ${sentence(e instanceof Error ? e.message : "")}`, true);
  }
}

// --- polling ---

async function tick(l: Live): Promise<void> {
  if (live !== l || !shouldPoll(document.visibilityState === "visible", l.view.run)) return;
  let v: BookProjectView;
  try {
    v = await adminApi.project(l.id);
  } catch {
    return;
  }
  if (live !== l) return;
  const before = l.view;
  const wasRunning = before.run.state === "running";
  if (v.updatedAt === before.updatedAt && JSON.stringify(v.run) === JSON.stringify(before.run)) return;
  const typing = dirtyIn(l.body);
  if (typing) {
    // Typed words stay. When none of them was changed on the server, the newest version is drawn around them (the
    // words are carried over), so the save that follows is not refused; when one was, the conflict shows now and the
    // old `updatedAt` stays.
    const keys = drafts(l.body)
      .filter((c) => c.value !== c.defaultValue)
      .map((c) => c.dataset.draft ?? "");
    if (serverChanged(before, v, keys)) {
      l.view = { ...before, run: v.run, spentUsd: v.spentUsd };
      showConflict(l);
      drawHead(l);
      drawRun(l);
    } else applyView(l, v);
  } else applyView(l, v);
  if (v.run.state !== "running") {
    stop(l);
    if (wasRunning) {
      setMsg(l.msg, "");
      const note = runNote(v.run);
      l.runLive.textContent = note ? note.text : "The work finished.";
      leadOn(l, typing);
    }
  }
}

/** When a run ends, the person is led on to the next part, unless they started typing or went to another part. */
function leadOn(l: Live, typing: boolean): void {
  const next = partAfterRun(l.runStage);
  if (typing || !next || l.shown !== "manuscript" || l.part !== next.from) return;
  if (l.view.run.state !== "done" || !canOpenPart(l.view, next.to)) return;
  l.ctx.navigate(hrefOf("books", l.id, "manuscript", next.to));
}

function startPolling(l: Live): void {
  if (l.timer !== null) return;
  l.timer = window.setInterval(() => void tick(l), POLL_MS);
}

// --- the session a step gets ---

function sessionOf(l: Live): ProjectSession {
  const busy = (): boolean => l.view.run.state === "running";
  return {
    get view() {
      return l.view;
    },
    get capHit() {
      const v = l.view;
      const stopped = v.run.state === "stopped" && (v.run.status ?? "").includes("spend cap");
      return l.capRefused || v.spentUsd >= v.capUsd || (stopped && l.capDismissed !== runKey(v.run));
    },
    isDirty: (prefix) => dirtyIn(l.body, prefix),
    say: (text, bad = false) => setMsg(l.msg, text, bad),
    go: (step) => l.ctx.navigate(hrefOf("books", l.id, step)),
    get part() {
      return l.part;
    },
    goPart: (part, note) => {
      carried = note ?? null;
      l.ctx.navigate(hrefOf("books", l.id, "manuscript", part));
    },
    save(opts, send) {
      const buttons = opts.buttons ?? [];
      noteFocus(l);
      for (const b of buttons) b.disabled = true;
      return enqueue(l, async () => {
        l.banner.replaceChildren();
        setMsg(l.msg, opts.working);
        try {
          const v = await send(l.view.updatedAt);
          applyView(l, v, opts.saved);
          setMsg(l.msg, opts.done);
          return true;
        } catch (e) {
          failed(l, e);
          return false;
        } finally {
          for (const b of buttons) b.disabled = false;
        }
      });
    },
    spend(opts) {
      const line = h("p", { class: "hint", id: `spend-line-${++spendSeq}` }, "Checking the price…");
      const go = button(opts.label, () => void start(l, opts, go), {
        primary: true,
        disabled: true,
      });
      go.setAttribute("aria-describedby", line.id);
      if (opts.key) go.dataset.key = opts.key;
      const why = opts.disabledWhy ?? (busy() ? "Work is already going on in this book." : null);
      if (why) {
        line.textContent = why;
        go.disabled = true;
        return h("div", { class: "books-spend" }, [line, go]);
      }
      void priceOf(l, opts).then(
        (price) => {
          if (live !== l || !line.isConnected) return;
          line.textContent = estimateLine(price.usd, price.items, l.view.spentUsd, l.view.capUsd);
          if (opts.nothingLeft && price.items === 0) {
            go.replaceWith(h("p", { class: "books-done" }, opts.nothingLeft));
            line.remove();
            return;
          }
          go.textContent = `${opts.label} (about ${dollars(price.usd)})`;
          go.dataset.priced = "";
          go.disabled = l.starting;
          syncPrimary(l.body);
        },
        (e) => {
          if (live !== l || !line.isConnected) return;
          line.textContent = `The price could not be checked. ${sentence(e instanceof Error ? e.message : "")}`;
        },
      );
      return h("div", { class: "books-spend" }, [line, go]);
    },
  };
}

let spendSeq = 0;
/** A line to show on the next part that opens (said by the part that was left). */
let carried: string | null = null;

function enqueue<T>(l: Live, fn: () => Promise<T>): Promise<T> {
  const next = l.queue.then(fn, fn);
  l.queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** The price of a button, from the API: the stage's estimate for the items the button works on. */
function priceOf(l: Live, opts: SpendOptions): Promise<BookEstimateView> {
  const sc = opts.scope ?? {};
  const k = `${opts.stage}|${(sc.pages ?? []).join(",")}|${(sc.cast ?? []).join(",")}|${sc.redo ? 1 : 0}`;
  let est = l.estimates.get(k);
  if (!est) {
    est = adminApi.estimate(l.id, opts.stage, sc);
    l.estimates.set(k, est);
  }
  return est;
}

/** Remembers where focus is before a button is disabled (a disabled button loses it). */
function noteFocus(l: Live): void {
  const a = document.activeElement as HTMLElement | null;
  l.wantFocus = a && l.body.contains(a) ? (a.dataset.key ?? "") : null;
}

async function start(l: Live, opts: SpendOptions, go: HTMLButtonElement): Promise<void> {
  noteFocus(l);
  go.disabled = true;
  l.starting = true;
  try {
    await startWork(l, opts, go);
  } finally {
    l.starting = false;
    // The buttons drawn after the save were held back while the start was pending; a refused start frees them.
    for (const b of l.body.querySelectorAll<HTMLButtonElement>("button[data-priced]"))
      b.disabled = l.view.run.state === "running";
  }
}

async function startWork(l: Live, opts: SpendOptions, go: HTMLButtonElement): Promise<void> {
  // Words typed for this work are saved in the same click; the work does not start when that fails.
  if (opts.before && !(await opts.before())) {
    go.disabled = false;
    return;
  }
  await enqueue(l, async () => {
    l.banner.replaceChildren();
    setMsg(l.msg, "Starting the work…");
    try {
      const v = await adminApi.runStage(l.id, { ...opts.request(), expectedUpdatedAt: l.view.updatedAt });
      opts.started?.();
      l.runStage = opts.stage;
      lastRunStep.set(l.id, STAGE_STEP[opts.stage] ?? l.shown);
      applyView(l, v, opts.used);
      setMsg(l.msg, "The work has started.");
    } catch (e) {
      go.disabled = false;
      if (e instanceof AdminApiError && e.status === 409 && /spending limit/i.test(e.message)) {
        l.capRefused = true;
        applyView(l, l.view);
      }
      failed(l, e);
    }
  });
}

function failed(l: Live, e: unknown): void {
  if (e instanceof AdminApiError && isConflict(e.status, e.message)) {
    showConflict(l);
    setMsg(l.msg, "Not saved.", true);
    return;
  }
  const text = e instanceof Error ? e.message : "Something went wrong.";
  // A queued change whose target is gone (removed by an earlier queued change) is a plain note, not an error.
  if (!(e instanceof AdminApiError) && GONE.test(text)) setMsg(l.msg, sentence(text));
  else setMsg(l.msg, `That did not work. ${sentence(text)}`, true);
}

const GONE = /\b(no longer in the book|is already gone|cannot move further)\b/;

// --- mounting ---

export async function mountProject(ctx: ViewContext, params: string[]): Promise<void> {
  const [id = "", seg, partSeg, pageSeg] = params;
  ctx.root.append(loadingState());
  let view: BookProjectView;
  try {
    view = await adminApi.project(id);
  } catch (e) {
    if (e instanceof AdminApiError && e.status === 404) return noProject(ctx, id);
    ctx.root.replaceChildren(
      pageHeader("Books"),
      h(
        "p",
        { class: "adm-msg bad", "aria-live": "polite" },
        `The book could not be loaded. ${sentence(e instanceof Error ? e.message : "")}`,
      ),
    );
    return;
  }
  const asked = parseStep(seg);
  const shown = asked && canOpen(view.step, asked) ? asked : view.step;
  const asPart = parsePart(partSeg);
  const part = asPart && canOpenPart(view, asPart) ? asPart : nextPart(view, startOf(id));
  if (part === "describe" || part === "upload") rememberStart(id, part);
  const pageNo = Number(pageSeg);
  if (part === "pages" && pageSeg !== undefined && view.pages.some((p) => p.number === pageNo)) showPage(id, pageNo);
  // `#books/<id>/setup/<n>` and `#books/<id>/pictures/<n>` open that page.
  const listPage = Number(partSeg);
  if ((shown === "setup" || shown === "pictures") && partSeg && view.pages.some((p) => p.number === listPage))
    setOpenPage(id, shown, listPage);
  const l: Live = {
    ctx,
    id,
    view,
    shown,
    part,
    runStage: null,
    starting: false,
    timer: null,
    head: h("div", {}),
    banner: h("div", {}),
    runBox: h("section", { class: "books-run", "aria-label": "Work in progress" }),
    runLive: h("p", { class: "sr-only", role: "status", "aria-live": "polite" }),
    msg: msgRegion(),
    body: h("div", { class: "books-step" }),
    estimates: new Map(),
    queue: Promise.resolve(),
    wantFocus: null,
    capRefused: false,
    capDismissed: null,
    onVisible: () => {
      if (live) void tick(live);
    },
    onUnload: (ev) => {
      if (live && dirtyIn(live.body)) {
        ev.preventDefault();
        ev.returnValue = "";
      }
    },
  };
  live = l;
  ctx.root.replaceChildren(l.head, l.banner, l.msg, l.runLive, l.runBox, l.body);
  l.body.addEventListener("input", () => syncPrimary(l.body));
  document.addEventListener("visibilitychange", l.onVisible);
  window.addEventListener("beforeunload", l.onUnload);
  setLeaveGuard(() => (live && dirtyIn(live.body) ? LEAVE_TEXT : null));
  applyView(l, view);
  if (seg && asked !== shown) ctx.navigate(hrefOf("books", id, shown));
  else if (shown === "manuscript" && asPart !== part)
    // The part that is next to do replaces the address, so Back does not come back to the same redirect.
    history.replaceState(history.state, "", hrefOf("books", id, "manuscript", part));
  if (carried) setMsg(l.msg, carried);
  carried = null;
  headingOf(l)?.focus({ preventScroll: true });
}

function noProject(ctx: ViewContext, id: string): void {
  const msg = msgRegion();
  const make = button(
    "Start from the published version",
    () => {
      make.disabled = true;
      setMsg(msg, "Making the draft…");
      void adminApi
        .projectFromPublished(id)
        .then(() => ctx.navigate(hrefOf("books", id)))
        .catch((e) => {
          make.disabled = false;
          setMsg(msg, `That did not work. ${sentence(e instanceof Error ? e.message : "")}`, true);
        });
    },
    { primary: true },
  );
  ctx.root.replaceChildren(
    pageHeader("Books"),
    emptyState(`There is no draft of ${id} yet. You can make one from the published version.`, make),
    msg,
    h("div", { class: "books-actions" }, [button("Back to Books", () => ctx.navigate("#books"))]),
  );
}

export function unmountProject(): void {
  if (!live) return;
  stop(live);
  document.removeEventListener("visibilitychange", live.onVisible);
  window.removeEventListener("beforeunload", live.onUnload);
  live = null;
}
