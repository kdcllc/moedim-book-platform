import "./styles.css";
import { readerSignInHelp } from "./account-help";
import {
  bareBookId,
  bookUrls,
  contentCacheName,
  markNoindex,
  namesBook,
  setSearchTags,
  WAKING_LINE,
  type WaitState,
} from "./books";
import { downloadColoring, printColoring } from "./coloring";
import { loadMe, signInPageHref } from "./create/account";
import { DEFAULT_BOOK_ID } from "./create/api-types";
import {
  assetUrl,
  BookLoadError,
  CREATE_AVAILABLE,
  emptyDraft,
  hashIsDedication,
  isHome,
  type LoadedBook,
  loadBook,
  needsResave,
  ORDERS_VIA_API,
  pictureUrls,
  previewRefused,
  readerPlan,
  readHash,
  store,
  writeHash,
} from "./data";
import { byId, el } from "./dom";
import { buildPage, DEDICATION_NUMBER, dedicationView, pageName, speechText } from "./pageView";
import { groupVoices, type ReadAloudSettings, type ReadSpeed, resolveVoice, speechLang, speechRate } from "./readAloud";
import { mountThemeToggle } from "./shared/theme";
import type { Page } from "./types";

// Must match the content cache names in public/sw.js (pinned by tests/unit/sw-cache.test.ts). A book's cache is kept across app versions.
const APP_VERSION = __APP_VERSION__;

const ui = {
  stage: byId("stage"),
  prev: byId<HTMLButtonElement>("btn-prev"),
  next: byId<HTMLButtonElement>("btn-next"),
  indicator: byId("page-indicator"),
  progress: byId("progress-fill"),
  title: byId("book-title"),
  tocBtn: byId<HTMLButtonElement>("btn-toc"),
  toc: byId("toc"),
  tocClose: byId<HTMLButtonElement>("btn-toc-close"),
  tocList: byId("toc-list"),
  readBtn: byId<HTMLButtonElement>("btn-read"),
  offlineBtn: byId<HTMLButtonElement>("btn-offline"),
  offlineStatus: byId("offline-status"),
  popover: byId("popover"),
  popTerm: byId("popover-term"),
  popDef: byId("popover-def"),
  popClose: byId<HTMLButtonElement>("popover-close"),
};

// A family book is opened as "/?order=<id>"; without it the foundation book is read.
// "/?share=<token>" opens a shared family book read-only without sign-in; it wins over "?order=".
// "/?book=<id>" opens a catalog book; it is ignored when "share" or "order" is present.
// "/?preview=<id>" opens a draft for an admin; it wins over all of them (see `readerPlan`).
const plan = readerPlan(location.search);
const { previewId, shareToken, orderId, hasSource, badShare } = plan;
let { bookId, positionKey: bookKey } = plan;
// A bare address opens the catalog's first published book: `start` asks which one that is.
let bareUnresolved = !plan.isPrivate && !hasSource && !namesBook(location.search);
// A preview, family or shared book is private: search engines are asked to skip the page before anything is drawn.
if (plan.noindex) markNoindex();
const contentCache = (): string => contentCacheName(bookId ?? DEFAULT_BOOK_ID);
const MAKE_LABEL = "Make your own family book";
// Builds with the wizard: "/" without a reader link is the home page, and the reader does not start.
const home = CREATE_AVAILABLE && isHome(location.search, location.hash);

// Where the make-a-book links go: the waiting list, or the wizard once the session says someone is signed in.
let makeHref = "/waitlist.html";
let askedWhoIsHere = false;

/** Points a make-a-book link; the first one shown asks, once per page load, who is signed in. */
function pointToMaker(a: HTMLAnchorElement): void {
  a.href = makeHref;
  a.dataset.make = "";
  if (!CREATE_AVAILABLE || askedWhoIsHere) return;
  askedWhoIsHere = true;
  // On a shared book the Referer would carry the share token, so none is sent.
  void loadMe((url, init) => fetch(url, shareToken ? { ...init, referrerPolicy: "no-referrer" } : init)).then((me) => {
    if (!me) return;
    makeHref = "/create.html";
    for (const link of document.querySelectorAll<HTMLAnchorElement>("a[data-make]")) link.href = makeHref;
  });
}

/** A real link to the wizard; shown only in builds that include it. Same-origin Referer would carry a share token, so no referrer is sent. */
function makeLink(className: string): HTMLAnchorElement {
  const a = el("a", className, MAKE_LABEL);
  pointToMaker(a);
  if (shareToken) a.rel = "noreferrer";
  return a;
}

let data: LoadedBook;
let views: Page[] = [];
let index = 0;
let lastNumber = 0; // highest story page number; set once per book load, when the views are built
let track: HTMLElement | null = null;
let busy = false;

// ---------------------------------------------------------------- start
/** The loading line of the stage: a live region, so a slow start is announced ("Waking up the library..."). */
function showWait(state: WaitState): void {
  let line = ui.stage.querySelector<HTMLElement>(".loading");
  if (!line) {
    ui.stage.textContent = "";
    line = el("p", "loading");
    ui.stage.append(line);
  }
  line.setAttribute("role", "status"); // also after "Try again": the failure message was an alert
  const text = state === "waking" ? WAKING_LINE : "Opening the book…";
  if (line.textContent !== text) line.textContent = text;
}

// Until the book's own title is known, the page names no book.
ui.title.textContent = "moedim.dev books";
document.title = "moedim.dev books";

async function start(): Promise<void> {
  if (badShare) throw new BookLoadError("shared book: invalid link", 404);
  if (bareUnresolved) {
    showWait("loading");
    ({ bookId, positionKey: bookKey } = readerPlan(location.search, await bareBookId()));
    bareUnresolved = false;
  }
  if (bookId === null) throw new BookLoadError("book: invalid id", 404);
  data = await loadBook(orderId, shareToken, bookId, showWait, previewId);
  const titleLine = data.book.personalization?.titleLine;
  document.title = titleLine ? `${data.book.title} — ${titleLine}` : data.book.title;
  if (plan.searchTags && bookId !== null) setSearchTags(bookId, data.book);
  // Preview, family and shared books are never put into a cache from the page (the service worker ignores /api/ and order files).
  if (!plan.offline) {
    ui.offlineBtn.hidden = true;
    ui.offlineStatus.hidden = true;
  }
  if (previewId) showDraftMarker();
  refreshVoices();
  ui.title.textContent = data.book.title;
  buildSources();
  buildBookInfo();

  if (emptyDraft(previewId, data.pages)) {
    showNotice("This draft has no pages yet.");
    return;
  }

  views = [...data.pages];
  const dedication = dedicationView(data.book);
  // The dedication comes right after the cover.
  if (dedication) views.splice(Math.min(1, views.length), 0, dedication);
  const wanted =
    readHash() ?? (dedication && hashIsDedication() ? DEDICATION_NUMBER : null) ?? store.getPage(bookKey) ?? 0;
  lastNumber = Math.max(...views.map((v) => v.number));
  const i = views.findIndex((p) => p.number === wanted);
  index = i < 0 ? 0 : i;
  buildToc();
  render();
  // A new version of this book was published since this device saved it offline: save it again.
  // Order books are never put into a cache from the page.
  if (
    plan.offline &&
    data.book.version &&
    needsResave(store.getSavedVersion(bookId ?? DEFAULT_BOOK_ID), data.book.version) &&
    navigator.onLine !== false
  )
    void saveOffline(true);
}

/** The "Draft preview" bar under the header. It takes its own row (styles.css moves the book down), so it covers nothing. */
function showDraftMarker(): void {
  if (document.querySelector(".draft-marker")) return;
  const marker = el("p", "draft-marker", "Draft preview: readers do not see this yet");
  marker.setAttribute("role", "note");
  marker.tabIndex = 0;
  document.body.classList.add("draft-preview");
  document.querySelector(".topbar")?.after(marker);
}

/** A message in place of the book: the reading controls are hidden. */
function showNotice(text: string, link?: HTMLAnchorElement): void {
  document.body.classList.add("reader-notice");
  ui.stage.textContent = "";
  const box = el("div", "notice-box");
  const h = el("h2", undefined, text);
  h.tabIndex = -1;
  box.append(h);
  if (link) {
    const links = el("p", "notice-links");
    links.append(link);
    box.append(links);
  }
  ui.stage.append(box);
  h.focus();
}

// ---------------------------------------------------------------- rendering
function render(): void {
  // A page turn closes the coloring sheet; if focus was in it, it moves to the bottom bar (below).
  const refocus = !sheet.hidden && sheetCard.contains(document.activeElement);
  stopReading();
  hidePopover();
  closeSheet(false);
  ui.stage.textContent = "";
  track = el("div", "track");
  for (const offset of [-1, 0, 1]) {
    const view = views[index + offset];
    if (!view) continue;
    const page = buildPage(view, data.book, data.glossary);
    page.style.left = `calc(${offset * 100}% + 10px)`;
    page.dataset.offset = String(offset);
    if (offset !== 0) {
      page.setAttribute("inert", "");
      page.setAttribute("aria-hidden", "true");
    }
    // "Make your own family book" on the foundation book's cover and last page (wizard builds only).
    if (CREATE_AVAILABLE && plan.makeLink && (view.number === 0 || view === views[views.length - 1])) {
      const wrap = el("p", "make-wrap");
      wrap.append(makeLink("make-link"));
      page.querySelector(".page-body")?.append(wrap);
    }
    watchPicture(page);
    track.append(page);
  }
  ui.stage.append(track);

  const view = views[index];
  if (!view) return;
  ui.prev.disabled = index === 0;
  ui.next.disabled = index === views.length - 1;
  coloringBtn.hidden = !view.coloring;
  // Story page n is "n" everywhere (indicator, URL, PDF folio); the dedication is unnumbered.
  ui.indicator.textContent =
    view.number === 0
      ? "Cover"
      : view.number === DEDICATION_NUMBER
        ? "Dedication"
        : `Page ${view.number} of ${lastNumber}`;
  ui.progress.style.transform = `scaleX(${index / Math.max(1, views.length - 1)})`;
  for (const b of ui.tocList.querySelectorAll<HTMLButtonElement>("button")) {
    if (Number(b.dataset.index) === index) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  store.setPage(view.number, bookKey);
  writeHash(view.number === DEDICATION_NUMBER ? "dedication" : view.number);
  // Screen readers hear the page number and title, not the whole page (main is not a live region).
  pageStatus.textContent =
    view.number === 0
      ? `Cover: ${data.book.title}`
      : view.number === DEDICATION_NUMBER
        ? "Dedication"
        : `${ui.indicator.textContent}: ${pageName(view)}`;
  if (refocus) {
    if (!coloringBtn.hidden) coloringBtn.focus();
    else {
      const main = byId("book");
      main.tabIndex = -1;
      main.focus();
    }
  }
}

/** A picture that fails is asked for again twice (2 s, then 4 s later), then a Reload button is offered. */
function watchPicture(page: HTMLElement): void {
  const img = page.querySelector<HTMLImageElement>("img.page-image");
  const figure = img?.closest(".page-figure");
  const src = img?.getAttribute("src");
  if (!img || !figure || !src) return;
  let tries = 0;
  let button: HTMLButtonElement | null = null;
  const again = (): void => {
    img.removeAttribute("src");
    img.src = src;
  };
  img.addEventListener("load", () => {
    figure.classList.remove("missing");
    button?.remove();
    button = null;
  });
  img.addEventListener("error", () => {
    if (tries < 2) {
      tries++;
      window.setTimeout(again, tries * 2000);
      return;
    }
    if (button) return;
    button = el("button", "text-btn picture-reload", "Reload picture");
    button.type = "button";
    button.addEventListener("click", () => {
      tries = 0;
      button?.remove();
      button = null;
      again();
    });
    figure.after(button);
  });
}

const current = (): HTMLElement | null => track?.querySelector<HTMLElement>('[data-offset="0"]') ?? null;

function go(dir: 1 | -1): void {
  const target = index + dir;
  if (busy || target < 0 || target >= views.length || !track) {
    snapBack();
    return;
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    index = target;
    render();
    return;
  }
  busy = true;
  const w = ui.stage.clientWidth;
  track.classList.add("animating");
  track.style.transform = `translateX(${-dir * w}px)`;
  const cur = current();
  if (cur) {
    cur.classList.add("turning");
    cur.style.transform = `rotateY(${dir > 0 ? -8 : 8}deg)`;
  }
  let finished = false;
  const done = (): void => {
    if (finished) return;
    finished = true;
    index = target;
    busy = false;
    render();
  };
  track.addEventListener("transitionend", done, { once: true });
  window.setTimeout(done, 600);
}

function goTo(i: number): void {
  if (!views.length) return;
  index = Math.max(0, Math.min(views.length - 1, i));
  render();
}

function snapBack(): void {
  if (!track) return;
  const t = track;
  t.classList.add("animating");
  t.style.transform = "translateX(0)";
  const cur = current();
  if (cur) {
    cur.classList.add("turning");
    cur.style.transform = "";
  }
  window.setTimeout(() => {
    t.classList.remove("animating");
    cur?.classList.remove("turning");
  }, 400);
}

// ---------------------------------------------------------------- swiping
interface Drag {
  x: number;
  y: number;
  t: number;
  dx: number;
  horizontal: boolean | null;
  id: number;
}
let drag: Drag | null = null;

ui.stage.addEventListener("pointerdown", (e) => {
  if (busy || e.button > 0 || (e.target as Element).closest("button, a, summary")) return;
  drag = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, horizontal: null, id: e.pointerId };
});

ui.stage.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id || !track) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (drag.horizontal === null && Math.hypot(dx, dy) > 10) {
    drag.horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
    if (drag.horizontal) {
      ui.stage.setPointerCapture(e.pointerId);
      ui.stage.classList.add("dragging");
      track.classList.remove("animating");
    }
  }
  if (!drag.horizontal) return;
  const atEdge = (dx > 0 && index === 0) || (dx < 0 && index === views.length - 1);
  drag.dx = atEdge ? dx * 0.25 : dx;
  track.style.transform = `translateX(${drag.dx}px)`;
  const cur = current();
  if (cur) cur.style.transform = `rotateY(${(drag.dx / ui.stage.clientWidth) * 10}deg)`;
});

function endDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  ui.stage.classList.remove("dragging");
  if (!d.horizontal) return;
  const w = ui.stage.clientWidth;
  const speed = Math.abs(d.dx) / Math.max(1, performance.now() - d.t);
  if (d.dx < -w * 0.2 || (d.dx < -30 && speed > 0.5)) go(1);
  else if (d.dx > w * 0.2 || (d.dx > 30 && speed > 0.5)) go(-1);
  else snapBack();
}
ui.stage.addEventListener("pointerup", endDrag);
ui.stage.addEventListener("pointercancel", endDrag);

ui.prev.addEventListener("click", () => go(-1));
ui.next.addEventListener("click", () => go(1));

document.addEventListener("keydown", (e) => {
  if (!sheet.hidden) {
    sheetKey(e);
    return;
  }
  if (!ui.toc.hidden) {
    if (e.key === "Escape") closeToc();
    return;
  }
  if (!readPanel.hidden) {
    if (e.key === "Escape") closeReadPanel();
    return;
  }
  // The arrow keys belong to the theme radios while they have focus.
  if ((e.target as Element).closest?.(".theme-toggle")) return;
  if (e.key === "ArrowRight" || e.key === "PageDown") go(1);
  else if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
  else if (e.key === "Home") goTo(0);
  else if (e.key === "End") goTo(views.length - 1);
  else if (e.key === "Escape") hidePopover();
});

window.addEventListener("hashchange", () => {
  const wanted = readHash() ?? (hashIsDedication() ? DEDICATION_NUMBER : null);
  const i = views.findIndex((p) => p.number === wanted);
  if (i >= 0 && i !== index) goTo(i);
});
window.addEventListener("resize", () => {
  if (!busy && track) track.style.transform = "translateX(0)";
});

// ---------------------------------------------------------------- glossary
ui.stage.addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>(".gloss");
  if (!b?.dataset.term) return;
  const g = data.glossary.get(b.dataset.term);
  if (!g) return;
  closeSheet(false);
  ui.popTerm.textContent = g.term;
  ui.popDef.textContent = g.definition;
  ui.popover.hidden = false;
  ui.popClose.focus();
});
function hidePopover(): void {
  ui.popover.hidden = true;
}
ui.popClose.addEventListener("click", hidePopover);

// ---------------------------------------------------------------- contents
function buildToc(): void {
  ui.tocList.textContent = "";
  views.forEach((v, i) => {
    const li = el("li");
    const b = el("button");
    b.type = "button";
    b.dataset.index = String(i);
    b.append(
      el("span", "toc-num", v.number > 0 ? String(v.number) : ""),
      el("span", null, v.number === 0 ? "Cover" : pageName(v)),
    );
    b.addEventListener("click", () => {
      closeToc();
      goTo(i);
    });
    li.append(b);
    ui.tocList.append(li);
  });
}
/** "Version 1.2.0 · Published by moedim.dev" at the foot of the contents drawer. */
function buildBookInfo(): void {
  const foot = document.querySelector(".drawer-foot");
  if (!foot) return;
  foot.querySelector(".book-info")?.remove();
  const info = el("p", "book-info", `Version ${data.book.version ?? APP_VERSION}`);
  const pub = data.book.publisher;
  if (pub) {
    info.append(" · Published by ");
    const a = el("a", "publisher-link", pub.name);
    a.href = pub.url;
    a.target = "_blank";
    a.rel = "noopener";
    info.append(a);
  }
  foot.append(info);
  foot.querySelector(".make-wrap")?.remove();
  foot.querySelector(".library-wrap")?.remove();
  if (CREATE_AVAILABLE) {
    if (!previewId) {
      const wrap = el("p", "make-wrap");
      wrap.append(makeLink("make-link"));
      info.before(wrap);
    }
    // The catalog of books (wizard and dev builds only).
    const lib = el("p", "make-wrap library-wrap");
    const a = el("a", "make-link", "Library");
    a.href = "/library.html";
    lib.append(a);
    info.before(lib);
  }
}

function buildSources(): void {
  const list = byId("sources-list");
  list.textContent = "";
  for (const s of data.book.sources ?? []) {
    const a = el("a", "ref-link", s.label);
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const li = el("li");
    li.append(a);
    list.append(li);
  }
  byId("sources").hidden = !(data.book.sources ?? []).length;
}
function openToc(): void {
  closeSheet(false);
  ui.toc.hidden = false;
  ui.tocList.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus();
}
function closeToc(): void {
  ui.toc.hidden = true;
  ui.tocBtn.focus();
}
ui.tocBtn.addEventListener("click", () => (ui.toc.hidden ? openToc() : closeToc()));
ui.tocClose.addEventListener("click", closeToc);

// ---------------------------------------------------------------- read aloud
const canSpeak = "speechSynthesis" in window;
if (!canSpeak) ui.readBtn.hidden = true;

const SVG_NS = "http://www.w3.org/2000/svg";
function svgIcon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

let readSettings: ReadAloudSettings = store.getReadSettings();
let voices: SpeechSynthesisVoice[] = [];

const readSettingsBtn = el("button", "icon-btn");
readSettingsBtn.type = "button";
readSettingsBtn.id = "btn-read-settings";
readSettingsBtn.title = "Read-aloud settings";
readSettingsBtn.setAttribute("aria-label", "Read-aloud settings");
readSettingsBtn.setAttribute("aria-haspopup", "dialog");
readSettingsBtn.setAttribute("aria-controls", "read-panel");
readSettingsBtn.setAttribute("aria-expanded", "false");
readSettingsBtn.append(svgIcon(["M4 7h9M17 7h3M4 17h3M11 17h9", "M15 4v6M9 14v6"]));
ui.readBtn.after(readSettingsBtn);

// Once per page load: each mount adds a storage listener.
if (!home) document.querySelector(".topbar")?.append(mountThemeToggle()); // the home page mounts its own

const readPanel = el("div", "read-panel");
readPanel.id = "read-panel";
readPanel.setAttribute("role", "dialog");
readPanel.setAttribute("aria-modal", "false");
readPanel.setAttribute("aria-labelledby", "read-panel-title");
readPanel.hidden = true;

const ONLINE_HELP = "Online voices need internet and send the page text to your browser's speech service.";
const FALLBACK_NOTE = "Online voice not available, using device voice";
const START_WATCHDOG_MS = 3000;
const NOTE_MS = 4000;
const NOTE_FILL_MS = 100; // the note's text arrives this long after the note shows
const RESPEAK_DELAY_MS = 100; // pause between cancel() and the fallback speak()

const readPanelTitle = el("h2", "read-panel-title", "Read aloud");
readPanelTitle.id = "read-panel-title";

const voiceLabel = el("label", "read-field-label", "Voice");
voiceLabel.htmlFor = "read-voice";
const voiceSelect = el("select", "read-select");
voiceSelect.id = "read-voice";

const voiceHelp = el("p", "read-help", ONLINE_HELP);
voiceHelp.id = "read-voice-help";
voiceHelp.hidden = true;
voiceSelect.setAttribute("aria-describedby", "read-voice-help");

const previewBtn = el("button", "text-btn read-btn", "Hear this voice");
previewBtn.type = "button";
previewBtn.id = "btn-voice-preview";

const speedRadios = new Map<ReadSpeed, HTMLInputElement>();
const speedSet = el("fieldset", "read-group");
speedSet.append(el("legend", null, "Speed"));
for (const [value, label] of [
  ["slow", "Slow"],
  ["normal", "Normal"],
  ["fast", "Fast"],
] as const) {
  const row = el("label", "read-row");
  const input = el("input");
  input.type = "radio";
  input.name = "read-speed";
  input.value = value;
  speedRadios.set(value, input);
  row.append(input, el("span", null, label));
  speedSet.append(row);
}

const readCloseBtn = el("button", "text-btn read-btn", "Done");
readCloseBtn.type = "button";
readCloseBtn.id = "btn-read-panel-close";

readPanel.append(readPanelTitle, voiceLabel, voiceSelect, voiceHelp, previewBtn, speedSet, readCloseBtn);
document.body.append(readPanel);

if (!canSpeak) readSettingsBtn.hidden = true;

function filteredVoices(): { device: SpeechSynthesisVoice[]; online: SpeechSynthesisVoice[] } {
  return groupVoices(voices, speechLang(data?.book.language));
}

function voiceGroup(label: string, list: SpeechSynthesisVoice[], suffix: string): HTMLOptGroupElement {
  const group = el("optgroup");
  group.label = label;
  for (const v of list) {
    const o = el("option", null, v.name + suffix);
    o.value = v.voiceURI;
    group.append(o);
  }
  return group;
}

/** Rebuild the voice list from the device. Never erases a saved voice from storage. */
function refreshVoices(): void {
  if (!canSpeak) return;
  voices = speechSynthesis.getVoices();
  const { device, online } = filteredVoices();
  voiceSelect.textContent = "";
  const none = el("option", null, "Default voice");
  none.value = "";
  voiceSelect.append(none);
  if (device.length) voiceSelect.append(voiceGroup("On this device", device, ""));
  if (online.length) voiceSelect.append(voiceGroup("Online voices (need internet)", online, " (needs internet)"));
  voiceHelp.hidden = online.length === 0;
  const saved = readSettings.voiceURI;
  const listed = saved !== null && [...device, ...online].some((v) => v.voiceURI === saved);
  voiceSelect.value = listed && saved !== null ? saved : "";
}

function syncSpeedRadios(): void {
  for (const [value, input] of speedRadios) input.checked = value === readSettings.speed;
}

syncSpeedRadios();

function saveReadSettings(next: Partial<ReadAloudSettings>): void {
  readSettings = { ...readSettings, ...next };
  store.setReadSettings(readSettings);
  stopReading();
}

// A page turn, a setting change or a new reading bumps `session`; late events from older ones do nothing.
let session = 0;
let watchdog: number | undefined;
let noteTimer: number | undefined;

function clearWatchdog(): void {
  if (watchdog !== undefined) window.clearTimeout(watchdog);
  watchdog = undefined;
}

// Chrome stops online (network) voices after about 15 s of one utterance; pausing and resuming
// every 10 s keeps them going. Only for online voices.
const KEEP_ALIVE_MS = 10_000;
let keepAlive: number | undefined;
function stopKeepAlive(): void {
  if (keepAlive !== undefined) window.clearInterval(keepAlive);
  keepAlive = undefined;
}
function startKeepAlive(): void {
  stopKeepAlive();
  keepAlive = window.setInterval(() => {
    if (!speechSynthesis.speaking || speechSynthesis.paused) return;
    if (typeof speechSynthesis.pause !== "function" || typeof speechSynthesis.resume !== "function") return;
    speechSynthesis.pause();
    speechSynthesis.resume();
  }, KEEP_ALIVE_MS);
}

function stopReading(): void {
  session++;
  clearWatchdog();
  stopKeepAlive();
  if (canSpeak) speechSynthesis.cancel();
  ui.readBtn.classList.remove("speaking");
}

// Built here, not in index.html, so the service-worker cache does not turn over.
const fallbackNote = el("div", "read-note");
fallbackNote.setAttribute("role", "status");
fallbackNote.setAttribute("aria-live", "polite");
fallbackNote.hidden = true;
document.body.append(fallbackNote);

// Announces "Page 3 of 20: title" on every page turn (main is not a live region any more).
const pageStatus = el("p", "sr-only");
pageStatus.setAttribute("role", "status");
pageStatus.setAttribute("aria-live", "polite");
document.body.append(pageStatus);

function hideNote(): void {
  if (noteTimer !== undefined) window.clearTimeout(noteTimer);
  noteTimer = undefined;
  fallbackNote.hidden = true;
  fallbackNote.textContent = "";
  if (fallbackNote.parentElement !== document.body) document.body.append(fallbackNote);
}

function showNote(): void {
  // Never over the open coloring sheet: reading goes on, the note stays away from its buttons.
  if (!sheet.hidden) return;
  if (noteTimer !== undefined) window.clearTimeout(noteTimer);
  // The live region is shown empty and filled a moment later, so screen readers announce the text
  // (a region that appears together with its text is often not read), also when it is shown again.
  fallbackNote.textContent = "";
  // With the read-aloud panel open the note sits inside it, under "Hear this voice", not over the panel.
  if (!readPanel.hidden) previewBtn.after(fallbackNote);
  else if (fallbackNote.parentElement !== document.body) document.body.append(fallbackNote);
  fallbackNote.hidden = false;
  window.setTimeout(() => {
    if (!fallbackNote.hidden) fallbackNote.textContent = FALLBACK_NOTE;
  }, NOTE_FILL_MS);
  noteTimer = window.setTimeout(hideNote, NOTE_MS);
}

function makeUtterance(text: string, voice: SpeechSynthesisVoice | undefined): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(text);
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else u.lang = speechLang(data.book.language);
  u.rate = speechRate(readSettings.speed);
  return u;
}

/** Speak with the saved voice; an online voice that fails or stays silent is replaced once by the device default. */
function speakText(text: string, isRead: boolean): void {
  const { device, online } = filteredVoices();
  const resolved = resolveVoice(device, online, readSettings.voiceURI, navigator.onLine !== false);
  if (resolved.fellBack) showNote();
  if (isRead) ui.readBtn.classList.add("speaking");
  utter(text, resolved.voice, resolved.voice !== undefined && online.includes(resolved.voice), isRead);
}

function utter(text: string, voice: SpeechSynthesisVoice | undefined, isOnlineVoice: boolean, isRead: boolean): void {
  const mine = session;
  let dead = false;
  const u = makeUtterance(text, voice);
  const fallBack = (): void => {
    if (dead || mine !== session) return;
    dead = true;
    clearWatchdog();
    stopKeepAlive();
    speechSynthesis.cancel();
    showNote();
    // Some Chrome versions drop a speak() that comes right after cancel(): wait a moment.
    window.setTimeout(() => {
      if (mine === session) utter(text, undefined, false, isRead);
    }, RESPEAK_DELAY_MS);
  };
  const alive = (): boolean => !dead && mine === session;
  u.onstart = u.onboundary = () => {
    if (alive()) clearWatchdog();
  };
  u.onend = () => {
    if (!alive()) return;
    clearWatchdog();
    stopKeepAlive();
    if (isRead) ui.readBtn.classList.remove("speaking");
  };
  u.onerror = (e) => {
    if (!alive()) return;
    clearWatchdog();
    const real = e.error !== "interrupted" && e.error !== "canceled";
    if (isOnlineVoice && real) {
      fallBack();
      return;
    }
    // Anything else ends this reading: the Read button must not stay "on".
    stopKeepAlive();
    if (isRead && real) ui.readBtn.classList.remove("speaking");
  };
  clearWatchdog();
  if (isOnlineVoice) {
    watchdog = window.setTimeout(fallBack, START_WATCHDOG_MS);
    startKeepAlive();
  }
  speechSynthesis.speak(u);
}

// biome-ignore lint/style/useNamingConvention: voiceURI is the stored setting, named as in the Web Speech API
voiceSelect.addEventListener("change", () => saveReadSettings({ voiceURI: voiceSelect.value || null }));
for (const [value, input] of speedRadios) {
  input.addEventListener("change", () => {
    if (input.checked) saveReadSettings({ speed: value });
  });
}

previewBtn.addEventListener("click", () => {
  if (!canSpeak) return;
  stopReading();
  speakText("Hello! I will read the story to you.", false);
});

function openReadPanel(): void {
  if (!canSpeak) return;
  closeSheet(false);
  readPanel.hidden = false;
  readSettingsBtn.setAttribute("aria-expanded", "true");
  voiceSelect.focus();
}
function closeReadPanel(): void {
  if (readPanel.contains(fallbackNote)) hideNote();
  readPanel.hidden = true;
  readSettingsBtn.setAttribute("aria-expanded", "false");
  readSettingsBtn.focus();
}
readSettingsBtn.addEventListener("click", () => (readPanel.hidden ? openReadPanel() : closeReadPanel()));
readCloseBtn.addEventListener("click", closeReadPanel);
readPanel.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeReadPanel();
  }
});
if (canSpeak) speechSynthesis.addEventListener?.("voiceschanged", refreshVoices);

ui.readBtn.addEventListener("click", () => {
  const view = views[index];
  if (!canSpeak || !view) return;
  // Stop when the app is reading, even if a stalled online voice reports speaking === false.
  if (ui.readBtn.classList.contains("speaking") || speechSynthesis.speaking || speechSynthesis.pending) {
    stopReading();
    return;
  }
  speakText(speechText(view, data.book), true);
});

// ---------------------------------------------------------------- coloring sheet
const coloringBtn = el("button", "bar-btn");
coloringBtn.type = "button";
coloringBtn.id = "btn-coloring";
coloringBtn.setAttribute("aria-label", "Coloring page");
coloringBtn.setAttribute("aria-haspopup", "dialog");
coloringBtn.setAttribute("aria-controls", "coloring-sheet");
coloringBtn.setAttribute("aria-expanded", "false");
coloringBtn.hidden = true;
coloringBtn.append(
  svgIcon([
    "M12 3a9 9 0 1 0 0 18c1.7 0 2.5-1 2.5-2.2 0-1.5-1.3-1.8-1.3-3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z",
  ]),
  el("span", null, "Color"),
);
document.querySelector(".bottombar")?.append(coloringBtn);

const sheet = el("div", "sheet-backdrop");
sheet.hidden = true;
const sheetCard = el("div", "color-sheet");
sheetCard.id = "coloring-sheet";
sheetCard.setAttribute("role", "dialog");
sheetCard.setAttribute("aria-modal", "true");
sheetCard.setAttribute("aria-labelledby", "coloring-sheet-title");
sheet.append(sheetCard);
document.body.append(sheet);

function sheetButtons(): HTMLButtonElement[] {
  return [...sheetCard.querySelectorAll<HTMLButtonElement>("button")].filter((b) => !b.disabled);
}

function closeSheet(restoreFocus: boolean): void {
  if (sheet.hidden) return;
  sheet.hidden = true;
  coloringBtn.setAttribute("aria-expanded", "false");
  if (restoreFocus) coloringBtn.focus();
}

function openSheet(): void {
  const view = views[index];
  if (!view?.coloring) return;
  const file = view.coloring.file;
  if (!readPanel.hidden) closeReadPanel();
  if (!ui.toc.hidden) closeToc();
  hidePopover();
  hideNote();

  const heading = el("h2", "sheet-heading", "Coloring page");
  heading.id = "coloring-sheet-title";
  const img = el("img", "sheet-img");
  img.alt = `Coloring page: ${pageName(view)}`;
  img.width = 1024;
  img.height = 1536;
  const msg = el(
    "p",
    "sheet-msg",
    "The picture can't be shown right now. Connect to the internet to download or print it.",
  );
  msg.hidden = true;

  const row = el("div", "sheet-row");
  const dl = el("button", "text-btn sheet-btn", "Download");
  dl.type = "button";
  dl.addEventListener("click", () => {
    void downloadColoring(file, view.number);
  });
  const pr = el("button", "text-btn sheet-btn", "Print");
  pr.type = "button";
  // After printing, the sheet closes and focus goes back to the Color button.
  pr.addEventListener("click", () => printColoring(file, pageName(view), data.book.title, () => closeSheet(true)));
  const cl = el("button", "text-btn sheet-btn", "Close");
  cl.type = "button";
  cl.addEventListener("click", () => closeSheet(true));
  row.append(dl, pr, cl);
  // Without the picture (offline and not saved) Download and Print would fail: turn them off.
  img.addEventListener(
    "error",
    () => {
      img.hidden = true;
      msg.hidden = false;
      const hadFocus = document.activeElement === dl || document.activeElement === pr;
      dl.disabled = true;
      pr.disabled = true;
      if (hadFocus) cl.focus();
    },
    { once: true },
  );
  img.src = assetUrl(file);

  sheetCard.textContent = "";
  sheetCard.append(heading, el("p", "sheet-page", pageName(view)), img, msg, row);
  sheet.hidden = false;
  coloringBtn.setAttribute("aria-expanded", "true");
  dl.focus();
}

function sheetKey(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    e.preventDefault();
    closeSheet(true);
    return;
  }
  if (e.key !== "Tab") return;
  const items = sheetButtons();
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  if (!sheetCard.contains(active)) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

coloringBtn.addEventListener("click", () => (sheet.hidden ? openSheet() : closeSheet(true)));
sheet.addEventListener("click", (e) => {
  if (e.target === sheet) closeSheet(true);
});
// A top-bar button pressed while the sheet is open closes it first; that button then does its own job.
document.querySelector(".topbar")?.addEventListener("click", () => closeSheet(false), true);
// A tap on the bottom bar outside the Color button (progress bar, page counter) closes the sheet like the backdrop.
document.querySelector(".bottombar")?.addEventListener("click", (e) => {
  if (!coloringBtn.contains(e.target as Node)) closeSheet(true);
});

// ---------------------------------------------------------------- offline
/**
 * Saves the book for offline reading: the newest book.json is read from the network, every picture and coloring page it
 * names is stored, and only then book.json itself. A new version replaces the old copy only when it is complete; an
 * interrupted save leaves the old copy as it was. `update`: re-saving after a new version.
 */
const OUT_OF_SPACE = "The book could not be saved. Your device may be out of space; free some room and try again.";
async function saveOffline(update = false): Promise<void> {
  if (!("caches" in window)) {
    ui.offlineStatus.textContent = "This browser can't save the book offline.";
    return;
  }
  const cache = await caches.open(contentCache());
  const jsonUrl = data.files[0] ?? "";
  let fresh: Response;
  try {
    fresh = await fetch(jsonUrl, { cache: "no-cache", headers: { "X-Newest-Book": "1" } });
  } catch {
    fresh = new Response(null, { status: 0 });
  }
  const book = fresh.ok
    ? await fresh
        .clone()
        .json()
        .catch(() => null)
    : null;
  if (!book || !Array.isArray(book.pages)) {
    ui.offlineStatus.textContent = "The book could not be saved right now. Please try again.";
    return;
  }
  const urls = pictureUrls(book);
  const total = urls.length + 1;
  let done = 0;
  let failed = 0;
  let full = false;
  for (const url of urls) {
    try {
      if (!(await cache.match(url))) {
        const res = await fetch(url);
        if (res.status === 200) await cache.put(url, res);
        else failed++;
      }
    } catch (err) {
      failed++;
      if ((err as { name?: string })?.name === "QuotaExceededError") full = true;
    }
    done++;
    ui.offlineStatus.textContent = `${update ? "Updating the saved book" : "Saving"}… ${done} of ${total}`;
  }
  if (full) {
    ui.offlineStatus.textContent = OUT_OF_SPACE;
    return;
  }
  if (failed) {
    ui.offlineStatus.textContent = `Saved ${done - failed} of ${total} files. Some pictures are missing.`;
    return;
  }
  try {
    await cache.put(jsonUrl, fresh);
    // Pictures that only an older version used are dropped now that the new copy is whole.
    const keep = new Set(urls.map((u) => new URL(u, location.origin).pathname));
    for (const req of await cache.keys()) {
      const path = new URL(req.url).pathname;
      if (/\/(images|coloring)\//.test(path) && !keep.has(path)) await cache.delete(req);
    }
    // Written last: the worker keeps a book whole (pictures of a new version included) only when it carries this marker.
    await cache.put(`${bookUrls(bookId ?? DEFAULT_BOOK_ID).base}.saved`, new Response(String(book.version ?? "")));
  } catch {
    ui.offlineStatus.textContent =
      "The book could not be saved. Your device may be out of space; free some room and try again.";
    return;
  }
  store.setSavedVersion(String(book.version ?? APP_VERSION), bookId ?? DEFAULT_BOOK_ID);
  ui.offlineStatus.textContent = update
    ? `The saved book was updated to version ${book.version ?? APP_VERSION}. You can read it without internet.`
    : "The whole book is saved, coloring pages too. You can read it without internet.";
}
ui.offlineBtn.addEventListener("click", () => {
  void saveOffline();
});

// ---------------------------------------------------------------- skip link
// Built here, not in index.html, so the service-worker cache does not turn over.
const skipLink = el("a", "skip-link", "Skip to the story");
skipLink.href = "#book";
skipLink.addEventListener("click", (e) => {
  e.preventDefault();
  const main = byId("book");
  main.tabIndex = -1;
  main.focus();
});
document.body.prepend(skipLink);

// ---------------------------------------------------------------- go
// ---------------------------------------------------------------- new versions
// The service worker of a new version takes over at once and drops the old caches (public/sw.js).
// The page checks for one when it opens, when it comes back into view and every 30 minutes; when one
// has taken over it offers a reload, and reloads by itself the next time the reader leaves the page.
const updateBanner = el("div", "update-banner");
updateBanner.setAttribute("role", "status");
updateBanner.hidden = true;
const updateText = el("span", null, "A new version of the book is ready.");
const updateBtn = el("button", "text-btn update-btn", "Reload");
updateBtn.type = "button";
updateBtn.addEventListener("click", () => location.reload());
updateBanner.append(updateText, updateBtn);
document.body.append(updateBanner);
let updateReady = false;

function showUpdate(version?: string): void {
  updateReady = true;
  if (version) updateText.textContent = `This book was updated to version ${version}.`;
  updateBanner.hidden = false;
}

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  const sw = navigator.serviceWorker;
  const hadController = Boolean(sw.controller);
  sw.addEventListener("controllerchange", () => {
    if (hadController) showUpdate();
  });
  sw.addEventListener("message", (e: MessageEvent) => {
    const msg = e.data as { type?: string; version?: string } | null;
    if (msg?.type === "activated" && msg.version && msg.version !== APP_VERSION) showUpdate(msg.version);
  });
  document.addEventListener("visibilitychange", () => {
    // Never on the home page: a reload would throw away a half-filled waiting-list form.
    if (document.visibilityState === "hidden" && updateReady && !home) location.reload();
  });
  window.addEventListener("load", () => {
    sw.register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        const check = (): void => {
          if (navigator.onLine !== false) void reg.update().catch(() => undefined);
        };
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") check();
        });
        setInterval(check, 30 * 60 * 1000);
      })
      .catch(() => undefined);
  });
}

/** A notice's way out: the home page in wizard builds, else the reader's bare address. */
function homeLink(): HTMLAnchorElement {
  const a = el("a", "notice-btn", CREATE_AVAILABLE ? "See the books" : "Read a book");
  a.href = "/";
  return a;
}

function fail(err: unknown): void {
  ui.stage.textContent = "";
  const status = err instanceof BookLoadError ? err.status : 0;
  const sharedHandled = (!!shareToken || badShare) && (status === 404 || status === 401);
  // Only an explicit ?book= id gets the "not found" message; a bare address keeps the generic error.
  const bookMissing = !plan.isPrivate && !badShare && !hasSource && namesBook(location.search) && status === 404;
  const handled = bookMissing || sharedHandled || (!!orderId && ORDERS_VIA_API && (status === 401 || status === 404));
  const refused = previewRefused(previewId, status);
  if (handled || refused) console.warn(err);
  else console.error(err);
  if (refused) {
    const signIn = el("a", "notice-btn", "Go to the admin page");
    signIn.href = "/admin.html";
    showNotice("This preview is only for the site's admins. Sign in on the admin page first.", signIn);
    return;
  }
  if (bookMissing) {
    // The page header must not name a book above a "not found" message.
    ui.title.textContent = "moedim.dev books";
    document.title = "Book not found — moedim.dev books";
    document.body.classList.add("reader-notice");
    const box = el("div", "notice-box");
    const h = el("h2", undefined, "This book was not found.");
    h.tabIndex = -1;
    const links = el("p", "notice-links");
    links.append(homeLink());
    box.append(h, links);
    ui.stage.append(box);
    h.focus();
    return;
  }
  if (handled) {
    document.body.classList.add("reader-notice");
    const box = el("div", "notice-box");
    const h = el(
      "h2",
      undefined,
      sharedHandled
        ? "This link does not work any more. Ask the person who shared it for a new one."
        : status === 401
          ? "Please sign in to read this book."
          : "This book could not be found. It may have been deleted, or it belongs to another account.",
    );
    h.tabIndex = -1;
    box.append(h);
    if (status === 401 && !sharedHandled) {
      box.append(readerSignInHelp(signInPageHref(location.pathname + location.search + location.hash)));
    } else {
      const links = el("p", "notice-links");
      links.append(homeLink());
      if (CREATE_AVAILABLE) {
        const make = el("a", "notice-btn", "Make a book");
        pointToMaker(make);
        if (shareToken) make.rel = "noreferrer";
        links.append(make);
      }
      box.append(links);
    }
    ui.stage.append(box);
    h.focus();
    return;
  }
  const what = previewId
    ? "This draft preview could not be opened."
    : shareToken
      ? "This shared book could not be opened."
      : orderId
        ? `This family book (${orderId}) could not be opened.`
        : "The book could not be opened.";
  const line = el("p", "loading", `${what} Please check your connection and try again.`);
  line.setAttribute("role", "alert");
  const retry = el("button", "text-btn load-retry", "Try again");
  retry.type = "button";
  retry.addEventListener("click", () => {
    showWait("loading");
    start().catch(fail);
  });
  line.append(el("br"), retry);
  ui.stage.append(line);
  retry.focus();
}

function openHome(load: () => Promise<typeof import("./home/main")>): void {
  document.body.style.visibility = "hidden"; // no reader controls while the home page loads
  void load()
    .then(({ mountHome }) => mountHome())
    // The home page's code could not be fetched (offline, never loaded): open the book instead.
    .catch((err: unknown) => {
      console.warn(err);
      return start().catch(fail);
    })
    .finally(() => {
      document.body.style.visibility = "";
    });
}

// The env test is written out: only then is the import() dropped before the plain build makes its chunk.
if (import.meta.env.DEV || import.meta.env.VITE_CREATE === "1") {
  if (home) openHome(() => import("./home/main"));
  else start().catch(fail);
} else start().catch(fail);
