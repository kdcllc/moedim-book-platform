import "./create.css";
import { DETAILS_HEADING, DETAILS_HREF } from "../account-help";
import { mountThemeToggle } from "../shared/theme";
import { loadAccount, signOut } from "./account";
import { ApiRequestError, createApiClient } from "./api";
import { DEFAULT_BOOK_ID, type OrderView, WIZARD_STEPS, type WizardStep } from "./api-types";
import { createBookPanel } from "./book-panel";
import { HOSTED, wizardText } from "./hosted";
import {
  bootStep,
  historyTarget,
  isStep,
  laterStep,
  onChange,
  onPop,
  pausedWhileRunning,
  pushStep,
  replaceStep,
  runStep,
  STEP_NAMES,
  type SupportRoute,
  stepFromHash,
  stepIndex,
  supportFromHash,
  supportHash,
} from "./router";
import { waitForRun } from "./run-wait";
import { centerCurrentStep, renderStepper } from "./stepper";
import { clearOrderId, loadFurthest, loadOrderId, saveFurthest, saveOrderId } from "./store";
import { renderSupport, setBadge, unreadCount } from "./support";
import { button, errorBox, h, type StepContext, type StepModule, setHelpOrder, signInPanel } from "./ui";

const loaders: Record<WizardStep, () => Promise<{ step: StepModule }>> = {
  start: () => import("./steps/start"),
  family: () => import("./steps/family"),
  photos: () => import("./steps/photos"),
  describe: () => import("./steps/describe"),
  characters: () => import("./steps/characters"),
  dedication: () => import("./steps/dedication"),
  summary: () => import("./steps/summary"),
  progress: () => import("./steps/progress"),
  review: () => import("./steps/review"),
  delivery: () => import("./steps/delivery"),
};

/** One sign-in panel for any 401, whichever call got it; a pending render stops on the token check. */
let signInShown = false;
function showSignIn(): void {
  renderToken++;
  controller.abort();
  if (signInShown) return;
  signInShown = true;
  body.replaceChildren(signInPanel(1));
}

const api = createApiClient({
  fetch: async (input, init) => {
    const res = await globalThis.fetch(input, init);
    if (res.status === 401) showSignIn();
    return res;
  },
});
// Book titles from the catalog, for the "Your book so far" panel.
const bookTitles = new Map<string, string>([[DEFAULT_BOOK_ID, "The Story of Hanukkah"]]);
const getCatalog = api.getCatalog;
api.getCatalog = async () => {
  const list = await getCatalog();
  for (const b of list.books) bookTitles.set(b.id, b.title);
  drawPanel();
  return list;
};

const app = document.getElementById("app");
if (!app) throw new Error("Missing #app in create.html");

let order: OrderView | null = null;
let current: WizardStep = "start";
let furthest: WizardStep | null = null;

const PAUSED_NOTE = "Your book is being made — changes are paused until it finishes";
let controller = new AbortController();
let renderToken = 0;

const live = h("div", { class: "sr-only", "aria-live": "polite", role: "status" });
const header = h("header", { class: "wiz-head" });
const body = h("div", { class: "wiz-body" });
// "Signed in as … · Sign out" on the hosted site; hidden where /api/auth/me gives nobody (the local dev server).
const account = h("div", { class: "wiz-account" });
account.hidden = true;
// The step list is drawn into `stepsHolder` on every step; the panel keeps its open state.
const stepsHolder = h("div", {});
const panel = createBookPanel();
const side = h("div", { class: "wiz-side" }, [stepsHolder, panel.root]);
const bar = h("div", { class: "page-head" }, [account, mountThemeToggle()]);
// A keyboard user can jump over the ten step buttons to the page's own content (a button, not "#…": the hash is the router's).
const skip = button(
  "Skip to this step",
  () => {
    body.querySelector<HTMLElement>("h1")?.focus();
  },
  { nav: true },
);
skip.classList.add("wiz-skip");
app.classList.add("wizard");
app.append(skip, bar, header, h("div", { class: "wiz-layout" }, [side, body]), live);
void loadAccount().then((email) => {
  if (!email) return;
  const out = button(
    "Sign out",
    () => {
      out.disabled = true;
      void signOut().then(() => location.assign("/signed-out.html"));
    },
    { nav: true },
  );
  out.className = "signout-link";
  account.replaceChildren(
    h("span", {}, `Signed in as ${email}`),
    h("a", { class: "signout-link", href: DETAILS_HREF }, DETAILS_HEADING),
    out,
  );
  account.hidden = false;
});

function announce(msg: string): void {
  live.textContent = "";
  window.setTimeout(() => {
    live.textContent = msg;
  }, 20);
}

let flashMessage: string | null = null;
function flash(message: string): void {
  flashMessage = message;
}

function setOrder(o: OrderView): void {
  order = o;
  setHelpOrder(o.orderId);
  saveOrderId(o.orderId);
  drawPanel();
}

function resetOrder(): void {
  order = null;
  setHelpOrder(null);
  furthest = null;
  clearOrderId();
  drawPanel();
}

// After a reload past Start no step loads the catalog, so the panel asks once for a title it does not know.
let titlesAsked = false;
function drawPanel(): void {
  if (order?.baseBook && !bookTitles.has(order.baseBook) && !titlesAsked) {
    titlesAsked = true;
    // a failure leaves the book's id in the panel
    void api.getCatalog().catch(() => {});
  }
  panel.update(order, current, furthest, bookTitles);
}

function reach(step: WizardStep): void {
  furthest = laterStep(furthest, step);
  if (order && furthest) saveFurthest(order.orderId, furthest);
}

async function refresh(): Promise<OrderView> {
  if (!order) throw new Error("No order yet.");
  setOrder(await api.getOrder(order.orderId));
  return order!;
}

// "Help" is a real link to the support page; the badge shows how many threads have a reply not read yet.
const helpBadge = h("span", { class: "help-badge" });
helpBadge.hidden = true;
const helpLink = h("a", { class: "help-link", href: "#support" }, ["Help", helpBadge]);

/** Fetches the unread count once per step render; any failure is silent (no badge). */
async function refreshBadge(signal: AbortSignal): Promise<void> {
  if (signInShown) return;
  const n = await unreadCount(api, signal);
  if (!signal.aborted) setBadge(helpBadge, n);
}

/** The header ("Step n of 10 — title" and a bar), the step list and the book panel. */
function drawHeader(step: WizardStep, title: string): void {
  const n = stepIndex(step) + 1;
  const total = WIZARD_STEPS.length;
  // The same look as the per-step bar (.pbar-track / .pbar-fill); the visible label names it, and the value text
  // says where the person is. The width is set through the CSSOM: the hosted CSP blocks a style attribute.
  const fill = h("div", { class: "pbar-fill" });
  fill.style.width = `${(n / total) * 100}%`;
  header.replaceChildren(
    h("div", { class: "wiz-top" }, [
      h("p", { class: "step-label", id: "step-label" }, `Step ${n} of ${total} — ${title}`),
      helpLink,
    ]),
    h(
      "div",
      {
        class: "pbar-track step-bar",
        role: "progressbar",
        "aria-labelledby": "step-label",
        "aria-valuemin": 1,
        "aria-valuemax": total,
        "aria-valuenow": n,
        "aria-valuetext": `Step ${n} of ${total}: ${STEP_NAMES[step]}`,
      },
      [fill],
    ),
  );
  stepsHolder.replaceChildren(renderStepper({ current: step, furthest, hasOrder: !!order, go: (s) => void go(s) }));
  side.hidden = false;
  centerCurrentStep(stepsHolder);
  drawPanel();
}

/** Disables every control in `root` that is not navigation (data-nav), now and as the step draws more. */
function lockControls(root: HTMLElement, signal: AbortSignal): void {
  const lock = (el: ParentNode) => {
    el.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "button, input, select, textarea",
    ).forEach((c) => {
      if (!c.closest("[data-nav]")) c.disabled = true;
    });
    el.querySelectorAll("label.btn").forEach((l) => l.classList.add("disabled"));
  };
  lock(root);
  const obs = new MutationObserver(() => lock(root));
  obs.observe(root, { childList: true, subtree: true });
  signal.addEventListener("abort", () => obs.disconnect(), { once: true });
}

/** A step opened while a run is going: a note, its edit and run controls off, and a fresh look when the run ends. */
function pauseStep(node: HTMLElement, step: WizardStep, token: number): void {
  if (!order) return;
  const home = runStep(order.run.until);
  node.prepend(
    h("div", { class: "notice paused", role: "status" }, [
      h("p", {}, PAUSED_NOTE),
      button("See how it is going", () => void go(home), { nav: true }),
    ]),
  );
  const signal = controller.signal;
  lockControls(node, signal);
  void waitForRun(ctx, { intervalMs: 2000 }).then((o) => {
    if (signal.aborted || token !== renderToken || o.run.state === "running") return;
    void show(step, false);
  });
}

const ctx: StepContext = {
  api,
  get order() {
    return order;
  },
  go,
  refresh,
  setOrder,
  resetOrder,
  announce,
  flash,
  get signal() {
    return controller.signal;
  },
};

async function go(step: WizardStep): Promise<void> {
  if (signInShown) return;
  if (order) {
    try {
      await api.putStep(order.orderId, step);
    } catch {
      /* the screen still works; the next change saves again */
    }
  }
  pushStep(step);
  await show(step, false);
}

/** Browser Back/Forward (or a typed hash): open that step; an unknown hash goes back to the current one. */
function onHistory(): void {
  const route = supportFromHash();
  if (route) {
    if (!(onSupport && supportKey === supportHash(route))) void showSupport(route);
    return;
  }
  const step = historyTarget(stepFromHash(), current, order ? furthest : null);
  if (onSupport) {
    onSupport = false;
    supportKey = null;
    if (stepFromHash() !== step) replaceStep(step);
    void show(step, step !== current);
    return;
  }
  if (step === current) {
    if (stepFromHash() !== current) replaceStep(current);
    return;
  }
  void show(step, true);
}

/** True while a support page is on screen (the saved step of the order is not touched by it). */
let onSupport = false;
let supportKey: string | null = null;

function openSupport(route: SupportRoute, replace = false): void {
  const hash = supportHash(route);
  if (!replace) {
    location.hash = hash;
    return;
  }
  history.replaceState(null, "", hash);
  void showSupport(route);
}

/** A support page in the wizard frame: the step header becomes "Back to my book"; the order's step is not saved. */
async function showSupport(route: SupportRoute): Promise<void> {
  if (signInShown) return;
  renderToken++;
  controller.abort();
  controller = new AbortController();
  onSupport = true;
  supportKey = supportHash(route);
  side.hidden = true;
  header.replaceChildren(
    h("p", { class: "wiz-top" }, [h("a", { class: "back-link", href: `#/${current}` }, "Back to my book")]),
  );
  const node = renderSupport(route, {
    api,
    signal: controller.signal,
    orderId: order?.orderId ?? null,
    announce,
    open: openSupport,
  });
  body.replaceChildren(node);
  node.querySelector<HTMLElement>("h1")?.focus();
  window.scrollTo(0, 0);
  document.title = "Help — Make your family's book";
}

async function show(requested: WizardStep, save = true): Promise<void> {
  onSupport = false;
  supportKey = null;
  let step = requested;
  if (!order && step !== "start") {
    step = "start";
    replaceStep(step);
  }
  if (signInShown) return;
  const token = ++renderToken;
  controller.abort();
  controller = new AbortController();
  current = step;
  try {
    if (order) {
      try {
        setOrder(await api.getOrder(order.orderId));
      } catch {
        /* show what we have */
      }
      if (token !== renderToken) return;
      reach(step);
    }
    const mod = (await loaders[step]()).step;
    if (token !== renderToken) return;
    drawHeader(step, mod.title);
    void refreshBadge(controller.signal);
    if (order && save) {
      try {
        await api.putStep(order.orderId, step);
      } catch {
        /* the screen still works; the next change saves again */
      }
    }
    const paused = pausedWhileRunning(step, order?.run);
    const node = await mod.render(ctx);
    if (token !== renderToken) return;
    body.replaceChildren(node);
    if (paused) pauseStep(node, step, token);
    if (flashMessage) {
      const msg = flashMessage;
      flashMessage = null;
      node.prepend(h("p", { role: "status", class: "notice" }, msg));
      announce(msg);
    }
    const heading = node.querySelector<HTMLElement>("h1");
    heading?.focus();
    window.scrollTo(0, 0);
    document.title = `${mod.title} — Make your family's book`;
  } catch (e) {
    if (token !== renderToken) return;
    body.replaceChildren(errorBox(e));
  }
}

async function boot(): Promise<void> {
  const saved = loadOrderId();
  const support = supportFromHash(); // a link to #support or #support/<id> opens that page after the step is set
  let step: WizardStep = stepFromHash() ?? "start";
  if (saved) {
    try {
      setOrder(await api.getOrder(saved));
      const stored = loadFurthest(saved);
      furthest = laterStep(order!.step, stored && isStep(stored) ? stored : null);
      step = bootStep(stepFromHash(), order!.step, furthest);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) {
        resetOrder();
        step = "start";
        flash(wizardText(HOSTED).lostBook(saved));
      } else if (e instanceof ApiRequestError && e.signInNeeded) {
        showSignIn();
        return;
      } else {
        const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
        body.replaceChildren(
          h("div", { class: "error-box", role: "alert" }, [
            h(
              "p",
              {},
              local
                ? "The book maker is not reachable. Start the dev server and reload this page."
                : "The book maker is not reachable right now. Please try again in a moment.",
            ),
          ]),
        );
        return;
      }
    }
  }
  replaceStep(step);
  if (support) {
    current = step;
    history.pushState(null, "", supportHash(support));
    await showSupport(support);
    return;
  }
  await show(step, false);
}

onChange(onHistory);
onPop(onHistory);

void boot();
