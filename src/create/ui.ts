// Shared wizard types and small DOM helpers. All text goes in through textContent.

import { ACCOUNT_HEADING, accountHelp } from "../account-help";
import { signInPageHref } from "./account";
import { ApiRequestError, type createApiClient } from "./api";
import type { OrderView, WizardStep } from "./api-types";
import { friendlyError, HOSTED } from "./hosted";
import type { ProgressInfo } from "./run-progress";

export interface StepContext {
  api: ReturnType<typeof createApiClient>;
  order: OrderView | null;
  go(step: WizardStep): Promise<void>;
  refresh(): Promise<OrderView>;
  setOrder(o: OrderView): void;
  resetOrder(): void;
  announce(msg: string): void;
  /** Shows a message at the top of the next rendered step and announces it. */
  flash(message: string): void;
  /** Aborted when the step is left. */
  signal: AbortSignal;
}

export type StepModule = {
  title: string;
  render(ctx: StepContext): HTMLElement | Promise<HTMLElement>;
};

type Attr = string | number | boolean | null | undefined | ((ev: Event) => void);
export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, Attr> = {},
  children: Child[] | Child = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (typeof value === "function") node.addEventListener(key.replace(/^on/, "").toLowerCase(), value);
    else if (key === "class") node.className = String(value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const c of Array.isArray(children) ? children : [children]) {
    if (c == null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export function button(
  label: string,
  onClick: (ev: Event) => void,
  opts: { primary?: boolean; type?: "button" | "submit"; disabled?: boolean; ariaLabel?: string; nav?: boolean } = {},
): HTMLButtonElement {
  const b = h(
    "button",
    {
      type: opts.type ?? "button",
      class: opts.primary ? "btn primary" : "btn",
      "aria-label": opts.ariaLabel,
      "data-nav": opts.nav ? "" : null,
      onclick: onClick,
    },
    label,
  );
  b.disabled = !!opts.disabled;
  return b;
}

/** A Back button: navigation only, so it stays usable while a run is going (see main.ts lockControls). */
export function backButton(onClick: (ev: Event) => void, label = "Back"): HTMLButtonElement {
  return button(label, onClick, { nav: true });
}

export const PICTURE_FAILED = "This picture could not be shown — try Reload";

/** The url with a fresh `r` query value, so the browser asks for it again. */
export function reloadUrl(src: string, stamp: number = Date.now()): string {
  const base = typeof location === "undefined" ? "http://localhost/" : location.href;
  const u = new URL(src, base);
  u.searchParams.set("r", String(stamp));
  return u.origin === new URL(base).origin ? `${u.pathname}${u.search}` : u.href;
}

/**
 * An <img> that, when it cannot be loaded, is replaced by a visible text and a Reload button (never a blank
 * box). Reload asks for the picture again.
 */
export function picture(src: string, alt: string, attrs: Record<string, Attr> = {}): HTMLElement {
  const holder = h("span", { class: "pic" });
  const show = (url: string) => {
    const img = h("img", { ...attrs, src: url, alt });
    img.addEventListener(
      "error",
      () => {
        const again = button("Reload", () => show(reloadUrl(src)), {
          ariaLabel: `Reload the picture: ${alt}`,
          nav: true,
        });
        holder.replaceChildren(
          h("span", { class: "pic-failed", role: "note" }, [h("span", {}, PICTURE_FAILED), again]),
        );
      },
      { once: true },
    );
    holder.replaceChildren(img);
  };
  show(src);
  return holder;
}

export interface Field {
  root: HTMLDivElement;
  setError(msg: string | null): void;
}

let uid = 0;
export function nextId(prefix: string): string {
  uid += 1;
  return `${prefix}-${uid}`;
}

/** A label wired to its control with `for`; an error line linked by aria-describedby. */
export function field(label: string, control: HTMLElement, hint?: string, describedBy: string[] = []): Field {
  const id = control.id || nextId("f");
  control.id = id;
  const errId = `${id}-err`;
  const hintId = `${id}-hint`;
  const err = h("p", { class: "field-error", id: errId, role: "alert" });
  err.hidden = true;
  const hintEl = hint ? h("p", { class: "hint", id: hintId }, hint) : null;
  const base = [hintEl ? hintId : "", ...describedBy].filter(Boolean).join(" ");
  if (base) control.setAttribute("aria-describedby", base);
  const root = h("div", { class: "field" }, [h("label", { for: id }, label), control, hintEl, err]);
  return {
    root,
    setError(msg) {
      err.textContent = msg ?? "";
      err.hidden = !msg;
      if (msg) {
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", [base, errId].filter(Boolean).join(" "));
      } else {
        control.removeAttribute("aria-invalid");
        if (base) control.setAttribute("aria-describedby", base);
        else control.removeAttribute("aria-describedby");
      }
    },
  };
}

/**
 * When a redraw of the step took away the focused control (focus fell back to the page), puts focus on the step's
 * heading so a keyboard or screen-reader user is not left at the top of the page.
 */
export function restoreFocus(root: HTMLElement): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
}

/** Moves focus to the first field marked invalid inside `root` (after a failed submit). */
export function focusFirstInvalid(root: ParentNode): void {
  root.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
}

/** The site's sign-in page; it comes back to the page the person was on (path, query and the step's hash). */
export function signInHref(): string {
  return signInPageHref(location.pathname + location.search + location.hash);
}

/** The one panel shown for any 401: focus moves to its heading once it is on the page. */
export function signInPanel(level: 1 | 2 = 2): HTMLElement {
  const heading = h(level === 1 ? "h1" : "h2", { tabindex: "-1" }, ACCOUNT_HEADING);
  const panel = h("div", { class: "error-box signin-panel", role: "alert" }, [heading, accountHelp(signInHref())]);
  queueMicrotask(() => heading.focus());
  return panel;
}

/** Percent done, 0 to 100 (whole numbers); 0 when the total is unknown. */
export function percentOf(done: number, total: number): number {
  return total > 0 ? Math.round((Math.max(0, Math.min(done, total)) / total) * 100) : 0;
}

/** The percent the live region reasons about: whole counts only, so the smooth fractional fill never speaks. */
export function announcePct(p: ProgressInfo): number {
  return percentOf(Math.floor(p.done), p.total);
}

/**
 * True when a progress change should be spoken: the stage changed, or the bar crossed a 25% step. Polls that
 * change nothing (or only a few percent) stay silent.
 */
export function shouldAnnounce(
  prev: { pct: number; stage: string } | null,
  next: { pct: number; stage: string },
): boolean {
  if (!prev) return true;
  return prev.stage !== next.stage || Math.floor(next.pct / 25) !== Math.floor(prev.pct / 25);
}

/**
 * A progress bar with real counts: role="progressbar" (aria-valuemin/max/now/valuetext), a visible text label and,
 * when the total is unknown, an indeterminate look with no aria-valuenow. The width is set through the CSSOM (the
 * hosted CSP blocks a style attribute). A polite live region speaks only stage changes and every 25%.
 */
export function progressBar(name: string): {
  root: HTMLElement;
  update(p: ProgressInfo): void;
  showText(show: boolean): void;
} {
  const fill = h("div", { class: "pbar-fill" });
  const track = h(
    "div",
    {
      class: "pbar-track",
      role: "progressbar",
      "aria-label": name,
      "aria-valuemin": 0,
    },
    [fill],
  );
  const text = h("p", { class: "pbar-text", "aria-hidden": "true" });
  const live = h("p", { class: "sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const root = h("div", { class: "pbar" }, [track, text, live]);
  let prev: { pct: number; stage: string } | null = null;
  return {
    root,
    /** Hides the visible label when another line already shows the count (aria-valuetext stays). */
    showText(show) {
      text.hidden = !show;
    },
    update(p) {
      const known = p.total > 0;
      const pct = announcePct(p);
      track.classList.toggle("indeterminate", !known);
      if (known) {
        track.setAttribute("aria-valuemax", String(p.total));
        track.setAttribute("aria-valuenow", String(Math.max(0, Math.min(Math.floor(p.done), p.total))));
        fill.style.width = `${percentOf(p.done, p.total)}%`;
      } else {
        track.removeAttribute("aria-valuenow");
        track.removeAttribute("aria-valuemax");
        fill.style.width = "";
      }
      track.setAttribute("aria-valuetext", p.label);
      text.textContent = p.label;
      const next = { pct, stage: p.stageLabel };
      if (shouldAnnounce(prev, next)) live.textContent = known ? `${p.stageLabel}. ${p.label}.` : `${p.stageLabel}.`;
      prev = next;
    },
  };
}

/** The open order's id (set by main.ts), so a server error can offer help about that book. */
let helpOrderId: string | null = null;
export function setHelpOrder(id: string | null): void {
  helpOrderId = id;
}

/** "Ask for help with this book": a real link to the new-message form with the order pre-linked. */
export function askHelpLink(orderId: string): HTMLElement {
  return h("a", { class: "btn help-ask", href: `#support/new/${orderId}` }, "Ask for help with this book");
}

/**
 * Renders an API error: the message, then the server's problems as a list. A server error (not a local check)
 * while a book is open also offers "Ask for help with this book" (not on the support pages themselves).
 */
export function errorBox(err: unknown): HTMLElement {
  if (err instanceof ApiRequestError && err.signInNeeded) return signInPanel();
  const box = h("div", { class: "error-box", role: "alert" });
  const f = friendlyError(err, HOSTED);
  if (err instanceof ApiRequestError) {
    box.append(h("p", {}, f.message));
    if (f.problems.length)
      box.append(
        h(
          "ul",
          {},
          f.problems.map((p) => h("li", {}, p)),
        ),
      );
  } else {
    box.append(h("p", {}, f.message));
  }
  if (err instanceof ApiRequestError && helpOrderId && !location.hash.startsWith("#support")) {
    box.append(h("p", { class: "help-ask-row" }, [askHelpLink(helpOrderId)]));
  }
  return box;
}

/** Shows (or clears) an error box inside a holder element. */
export function showError(holder: HTMLElement, err: unknown | null): void {
  holder.replaceChildren(...(err ? [errorBox(err)] : []));
}

export function stubStep(title: string): StepModule {
  return {
    title,
    render() {
      return h("section", {}, [h("h1", { tabindex: "-1" }, title), h("p", {}, "This step is coming next.")]);
    },
  };
}
