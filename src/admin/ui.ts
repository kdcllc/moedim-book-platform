// Shared helpers and components of the admin page (docs/family-book/admin-design.md, Components).
// No DOM work at import time: everything happens inside functions.
import type { AdminAdmins, AdminMe, AdminPerson, AdminSettings } from "../create/api-types";
import { button, type Child, field, h } from "../create/ui";
import { adminApi } from "./api";

export { button, type Child, field, h };

export const MAX_USD = 500;

/** What a view may use (admin-design.md, View contract). */
export interface ViewContext {
  root: HTMLElement;
  me: AdminMe;
  query: URLSearchParams;
  say(msg: string): void;
  /** Shows an error box (`role="alert"`) with the message; `null` clears it. */
  showError(err: unknown | null): void;
  navigate(hash: string): void;
  setBadge(view: string, n: number): void;
}

export interface ViewModule {
  mount(ctx: ViewContext, params: string[]): void | Promise<void>;
  unmount?(): void;
}

let active: ViewContext | null = null;
export function setActiveContext(ctx: ViewContext | null): void {
  active = ctx;
}

export const usd = (n: number, digits = 2): string => `$${(Number(n) || 0).toFixed(digits)}`;
export const when = (iso: string | null): string => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

const regions: HTMLElement[] = [];
/** One live region per section, so a result shows next to the form or button that was used. */
export function msgRegion(): HTMLElement {
  const r = h("p", { class: "adm-msg", "aria-live": "polite" });
  regions.push(r);
  return r;
}
/** Forgets the result regions of the view that is going away. */
export function resetRegions(): void {
  regions.length = 0;
}

export function setMsg(out: HTMLElement, text: string, bad = false): void {
  out.textContent = text;
  out.classList.toggle("bad", bad);
}

/** The API's field names become the page's own labels. */
function plain(text: string): string {
  return text
    .replace(
      /userCapUsd and orderCapUsd must be a number above 0 and at most (\d+)/,
      "Both amounts must be above 0 and at most $1.",
    )
    .replace(
      /capUsd must be a number above 0 and at most (\d+), or null to clear it/,
      "Enter an amount above 0 and at most $1, or leave it empty.",
    );
}

/** The Run column: the state once when the status says the same, else "state (status)". */
export function runLabel(state: string, st: string | null): string {
  if (!st) return state;
  const rest = st.startsWith(`${state}: `) ? st.slice(state.length + 2) : st;
  return rest === state ? state : `${state} (${rest})`;
}

/** Runs an action with its buttons disabled; its progress, success or failure shows in `out`, next to the form. */
export async function act(
  out: HTMLElement,
  buttons: HTMLButtonElement[],
  working: string,
  fn: () => Promise<string | undefined>,
): Promise<boolean> {
  active?.showError(null);
  active?.say("");
  for (const m of regions) setMsg(m, "");
  setMsg(out, working);
  for (const b of buttons) b.disabled = true;
  try {
    const done = await fn();
    setMsg(out, done || "Done.");
    return true;
  } catch (e) {
    setMsg(out, `That did not work. ${plain(e instanceof Error ? e.message : "Something went wrong.")}`, true);
    return false;
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

export function tableWrap(label: string, table: HTMLElement): HTMLElement {
  return h("div", { class: "table-wrap", role: "region", "aria-label": label, tabindex: "0" }, table);
}

export function row(cells: Child[], cls: Record<number, string> = {}): HTMLElement {
  return h(
    "tr",
    {},
    cells.map((c, i) => h("td", { class: cls[i] ?? "" }, c)),
  );
}

export function head(cols: string[], numeric: number[] = []): HTMLElement {
  return h(
    "thead",
    {},
    h(
      "tr",
      {},
      cols.map((c, i) => h("th", { scope: "col", class: numeric.includes(i) ? "num" : "" }, c)),
    ),
  );
}

export function parseUsd(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= MAX_USD ? n : null;
}

export function moneyInput(value: string): HTMLInputElement {
  return h("input", { type: "number", inputmode: "decimal", step: "0.01", min: "0.01", max: String(MAX_USD), value });
}

// --- data shared by the People and Settings views ---
export const store: {
  people: AdminPerson[];
  settings: AdminSettings | null;
  adminList: AdminAdmins | null;
} = { people: [], settings: null, adminList: null };

/** Loads the people, settings and admin list (all three, as the page always did). */
export async function loadStore(): Promise<void> {
  const [people, settings, adminList] = await Promise.all([adminApi.people(), adminApi.settings(), adminApi.admins()]);
  store.people = people;
  store.settings = settings;
  store.adminList = adminList;
}

// --- components ---
export function pageHeader(title: string, lead?: string, actions: Child[] = []): HTMLElement {
  return h("header", { class: "page-header" }, [
    h("h2", { tabindex: "-1" }, title),
    lead ? h("p", { class: "lead" }, lead) : null,
    actions.length ? h("div", { class: "actions" }, actions) : null,
  ]);
}

export type BadgeVariant = "neutral" | "info" | "success" | "warning" | "danger";
export function badge(text: string, variant: BadgeVariant = "neutral"): HTMLElement {
  return h("span", { class: `pill ${variant}` }, text);
}

export function emptyState(text: string, action?: HTMLElement): HTMLElement {
  return h("div", { class: "empty-state" }, [h("p", {}, text), action ?? null]);
}

export function loadingState(text = "Loading…"): HTMLElement {
  return h("div", { class: "loading-state", role: "status" }, text);
}

export function errorBox(err: unknown): HTMLElement {
  const text = err instanceof Error ? err.message : "Something went wrong.";
  return h("div", { class: "error-box", role: "alert", tabindex: "-1" }, h("p", {}, text));
}

export interface ConfirmDelete {
  title: string;
  body: Child[];
  /** Text the person must type before "Delete" enables. */
  typed?: { label: string; matches(value: string): boolean };
  run(typed: string): Promise<unknown>;
  /** The words for a failure; the API's message when absent. */
  errorText?(err: unknown): string | null;
  /** After success, once the dialog is gone. */
  done(): void;
}

/**
 * A modal dialog for an action that cannot be undone, added to `holder`. Escape and "Cancel" close it and return
 * focus to the control that opened it; a failure shows inside it.
 */
export function confirmDelete(holder: HTMLElement, opts: ConfirmDelete): void {
  const opener = document.activeElement as HTMLElement | null;
  active?.say("");
  const input = h("input", { type: "text", name: "confirm", autocomplete: "off", spellcheck: "false" });
  const typed = opts.typed ? field(opts.typed.label, input) : null;
  const error = h("p", { class: "adm-dialog-error", role: "alert" });
  const cancel = button("Cancel", () => close());
  const ok = button("Delete", () => {}, { type: "submit" });
  ok.classList.add("danger");
  const matches = (): boolean => !opts.typed || opts.typed.matches(input.value);
  ok.disabled = !matches();
  input.addEventListener("input", () => {
    ok.disabled = !matches();
  });
  let busy = false;
  const form = h(
    "form",
    {
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        void submit();
      },
    },
    [...opts.body, typed?.root ?? null, error, h("div", { class: "actions" }, [cancel, ok])],
  );
  const dialog = h("dialog", { class: "adm-dialog", "aria-labelledby": "adm-dialog-title" }, [
    h("h3", { id: "adm-dialog-title" }, opts.title),
    form,
  ]);
  function close(): void {
    dialog.close();
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  }
  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    if (!busy) close();
  });
  // Chrome can close a modal on a second Escape whatever "cancel" says: while the request goes, the key is
  // blocked, and a dialog that closed anyway opens again so the error or result is seen.
  const holdEscape = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") ev.preventDefault();
  };
  dialog.addEventListener("close", () => {
    if (busy && dialog.isConnected && !dialog.open) dialog.showModal();
  });
  async function submit(): Promise<void> {
    if (busy || !matches()) return;
    busy = true;
    ok.disabled = true;
    cancel.disabled = true;
    error.textContent = "";
    // On the document: the focused button is disabled now, so the key may not reach the dialog.
    document.addEventListener("keydown", holdEscape, true);
    try {
      await opts.run(input.value.trim());
    } catch (e) {
      busy = false;
      ok.disabled = !matches();
      cancel.disabled = false;
      error.textContent = opts.errorText?.(e) ?? (e instanceof Error ? e.message : "Something went wrong.");
      cancel.focus();
      return;
    } finally {
      document.removeEventListener("keydown", holdEscape, true);
    }
    close();
    opts.done();
  }
  holder.append(dialog);
  dialog.showModal();
  (typed ? input : cancel).focus();
}
