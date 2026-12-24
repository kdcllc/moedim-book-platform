// The "page list beside one item" layout of the Characters and scenes and Pictures steps: a list of pages with their
// state, one open page with Previous / Next, a page picker when the content is narrow, and the open page in the hash.
// The first part of this file is a pure model (no DOM); nothing here touches the DOM at import.
import { hrefOf } from "../router";
import { type BadgeVariant, badge, button, h } from "../ui";

// --- the model ---

interface PageState {
  /** Words, so the state is never told by color alone. */
  text: string;
  variant: BadgeVariant;
}

export type SceneState = "none" | "saved" | "changed";

export function sceneState(hasScene: boolean, changed: boolean): SceneState {
  if (changed) return "changed";
  return hasScene ? "saved" : "none";
}

/** The open page's place in the list; a page that is not there (any more) opens the first one. */
export function currentIndex(numbers: number[], open: number | undefined): number {
  return Math.max(0, open === undefined ? 0 : numbers.indexOf(open));
}

/** The pages before and after the one at `index`; null at the ends. */
export function neighbours(numbers: number[], index: number): { previous: number | null; next: number | null } {
  return { previous: numbers[index - 1] ?? null, next: numbers[index + 1] ?? null };
}

/** Where an arrow, Home or End key moves in a list of `length` items from `index`; null for another key. */
export function keyTarget(key: string, index: number, length: number): number | null {
  if (key === "ArrowUp" || key === "ArrowLeft") return Math.max(0, index - 1);
  if (key === "ArrowDown" || key === "ArrowRight") return Math.min(length - 1, index + 1);
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return null;
}

/** The page open after asking to move: typed changes are saved first, and a failed save stays where it was. */
export async function moveWithSave(
  from: number,
  to: number,
  dirty: () => boolean,
  save: () => Promise<boolean>,
): Promise<number> {
  if (to === from || !dirty()) return to;
  return (await save()) ? to : from;
}

/** A page's name, as the list shows it and as it is announced. */
export const nameOf = (e: { label: string; title: string }): string => (e.title ? `${e.label}: ${e.title}` : e.label);

/** The words of one choice of the page picker. */
export const optionText = (e: { label: string; title: string }, state: string): string => `${nameOf(e)} — ${state}`;

// --- the page that is open, by book and step ---

type ListStep = "setup" | "pictures";

const openPages = new Map<string, number>();
/** Lists whose page was named by the address and is still to be scrolled to. */
const toShow = new Set<string>();
const keyOf = (bookId: string, step: ListStep): string => `${bookId}/${step}`;

export function setOpenPage(bookId: string, step: ListStep, page: number): void {
  openPages.set(keyOf(bookId, step), page);
  toShow.add(keyOf(bookId, step));
}

// --- the component ---

interface PageEntry {
  number: number;
  label: string;
  title: string;
}

interface PageListOptions {
  bookId: string;
  step: ListStep;
  /** The accessible name of the list. */
  name: string;
  entries: PageEntry[];
  stateOf(page: number, changed: boolean): PageState;
  /** The open page's content. */
  render(page: number): HTMLElement;
  /** True when the open page has words that must be saved before leaving it. */
  dirty?(page: number): boolean;
  save?(page: number): Promise<boolean>;
  /** Called after another page was opened by a move. */
  shown?(pane: HTMLElement): void;
}

type Draft = HTMLInputElement | HTMLTextAreaElement;

/** The newest list drawn for a step: a save redraws the step, and the move finishes on the new one. */
const drawn = new Map<string, { root: HTMLElement; open(page: number): void; reset(): void }>();
const moving = new Set<string>();
/** Words typed on a page that was left without saving them (a note for the artist); they come back with the page. */
const stash = new Map<string, string>();

const changedIn = (pane: HTMLElement): boolean =>
  Array.from(pane.querySelectorAll<Draft>("[data-draft]")).some((c) => c.value !== c.defaultValue) ||
  Array.from(pane.querySelectorAll<HTMLInputElement>("input[data-mark]")).some((b) => b.checked !== b.defaultChecked);

export function pageList(o: PageListOptions): HTMLElement {
  const key = keyOf(o.bookId, o.step);
  const numbers = o.entries.map((e) => e.number);
  let at = currentIndex(numbers, openPages.get(key));
  const pageAt = (i: number): number => numbers[i] ?? 0;
  const list = h("ol", { class: "books-pagelist-nav", "aria-label": o.name });
  const select = h("select", { id: `pages-${o.step}`, name: "page", class: "books-picker-select" });
  const picker = h("div", { class: "books-picker" }, [
    h("label", { for: select.id, class: "books-picker-label" }, "Page to show"),
    select,
  ]);
  const prev = button("Previous", () => void go(neighbours(numbers, at).previous));
  const next = button("Next", () => void go(neighbours(numbers, at).next));
  prev.classList.add("books-movebtn");
  next.classList.add("books-movebtn");
  prev.dataset.key = `${o.step}-previous`;
  next.dataset.key = `${o.step}-next`;
  const status = h("p", { class: "books-pagestate" });
  const pane = h("div", { class: "books-pane" });
  // Says which page a move opened; focus stays on the control that was used.
  const announce = h("p", { class: "sr-only", "aria-live": "polite" });
  const main = h("div", { class: "books-pages-main" }, [
    picker,
    h("div", { class: "books-pagemove" }, [prev, status, next]),
    pane,
  ]);
  const reveal = (): void => main.scrollIntoView({ block: "start", behavior: "instant" });
  const root = h("div", { class: "books-pages" }, [announce, h("div", { class: "books-pages-grid" }, [list, main])]);

  const rows = o.entries.map((e, i) => {
    const row = h("button", { type: "button", class: "books-pagerow", "data-key": `${o.step}-page-${e.number}` });
    row.addEventListener("click", () => void go(e.number));
    row.addEventListener("keydown", (ev) => {
      const to = keyTarget(ev.key, i, numbers.length);
      if (to === null) return;
      ev.preventDefault();
      rows[to]?.focus();
    });
    return row;
  });
  list.append(...rows.map((r) => h("li", {}, r)));
  const options = o.entries.map((e) => h("option", { value: String(e.number) }));
  select.append(...options);
  select.addEventListener("change", () => void go(Number(select.value)));

  const drawState = (i: number, changed: boolean): void => {
    const e = o.entries[i];
    if (!e) return;
    const state = o.stateOf(e.number, changed);
    rows[i]?.replaceChildren(
      h("span", { class: "books-pagerow-name" }, nameOf(e)),
      " ",
      badge(state.text, state.variant),
    );
    const option = options[i];
    if (option) option.textContent = optionText(e, state.text);
    if (i === at) status.replaceChildren(badge(`This page: ${state.text}`, state.variant));
  };

  const draw = (): void => {
    const { previous, next: after } = neighbours(numbers, at);
    const labelOf = (n: number | null): string => o.entries.find((e) => e.number === n)?.label ?? "no page";
    prev.disabled = previous === null;
    next.disabled = after === null;
    prev.setAttribute("aria-label", `Previous: ${labelOf(previous)}`);
    next.setAttribute("aria-label", `Next: ${labelOf(after)}`);
    rows.forEach((r, i) => {
      if (i === at) r.setAttribute("aria-current", "page");
      else r.removeAttribute("aria-current");
    });
    select.value = String(pageAt(at));
    pane.replaceChildren(...(o.entries.length ? [o.render(pageAt(at))] : []));
    for (const c of pane.querySelectorAll<Draft>("[data-draft]")) {
      const k = `${key}/${c.dataset.draft}`;
      const kept = stash.get(k);
      if (kept !== undefined) c.value = kept;
      stash.delete(k);
    }
    o.entries.forEach((_, i) => {
      drawState(i, false);
    });
  };

  const address = (): void =>
    history.replaceState(history.state, "", hrefOf("books", o.bookId, o.step, String(pageAt(at))));

  const open = (page: number): void => {
    for (const c of pane.querySelectorAll<Draft>("[data-draft]"))
      if (c.value !== c.defaultValue) stash.set(`${key}/${c.dataset.draft}`, c.value);
    at = currentIndex(numbers, page);
    openPages.set(key, pageAt(at));
    const lost = document.activeElement === prev || document.activeElement === next;
    draw();
    address();
    // A move button that reached the end is disabled; focus goes to the other one, not to the top of the document.
    if (lost && (document.activeElement === document.body || (document.activeElement as HTMLButtonElement).disabled))
      (prev.disabled ? next : prev).focus();
    const row = rows[at];
    if (row)
      list.scrollTop = Math.max(
        0,
        Math.min(list.scrollTop, row.offsetTop),
        row.offsetTop - list.clientHeight + row.offsetHeight,
      );
    o.shown?.(pane);
    const { top } = main.getBoundingClientRect();
    if (top < 0 || top >= window.innerHeight) reveal();
    const e = o.entries[at];
    // After a save the region was only just drawn; a moment lets screen readers notice the change.
    if (e) setTimeout(() => (announce.textContent = nameOf(e)), 100);
  };

  async function go(to: number | null): Promise<void> {
    const from = pageAt(at);
    if (to === null || to === from || moving.has(key)) return;
    moving.add(key);
    try {
      const reached = await moveWithSave(
        from,
        to,
        () => o.dirty?.(from) ?? false,
        () => o.save?.(from) ?? Promise.resolve(true),
      );
      const last = drawn.get(key);
      // The person may have left the step while the words were being saved.
      if (!last?.root.isConnected) return;
      if (reached === from) last.reset();
      else last.open(reached);
    } finally {
      moving.delete(key);
    }
  }

  const changed = (): void => drawState(at, changedIn(pane));
  pane.addEventListener("input", changed);
  pane.addEventListener("change", changed);
  drawn.set(key, {
    root,
    open,
    reset: () => {
      select.value = String(pageAt(at));
      changed();
    },
  });
  draw();
  // A redraw of a step that is not on screen (any more) must not rewrite the address.
  if (at > 0) queueMicrotask(() => root.isConnected && address());
  queueMicrotask(() => {
    if (root.isConnected && toShow.delete(key)) reveal();
  });
  // Words carried over a redraw are put back after this returns.
  queueMicrotask(changed);
  return root;
}
