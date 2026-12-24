// The Pictures step of a book project: a page list with each picture's state (missing, new, accepted, stale) beside one
// large picture with Accept, Redo with a note and Use the earlier one, and its coloring page under it once accepted. Also the pieces the setup step shares: the "redo with a note" control and the notice at the
// spending limit. Every write goes through the project frame's save queue (`ProjectSession`).
import { BOOK_NOTE_MAX, type BookPageView, type BookRefusedItem } from "../../create/api-types";
import { picture } from "../../create/ui";
import { adminApi } from "../api";
import { dollars, type ProjectSession, pageLabels } from "../book-checklist";
import { badge, button, field, h, moneyInput, parseUsd } from "../ui";
import { syncPrimary } from "./book-frame";
import { pageList } from "./book-page-list";

type PictureState = "missing" | "new" | "accepted" | "stale";
type ColoringState = "missing" | "ready" | "stale";

/** What a page's picture is: not made, made and waiting, accepted, or made for words that changed since. */
export function pictureState(p: Pick<BookPageView, "image">): PictureState {
  const img = p.image;
  if (!img) return "missing";
  if (img.stale) return "stale";
  return img.accepted ? "accepted" : "new";
}

export function coloringState(p: Pick<BookPageView, "coloring">): ColoringState {
  if (!p.coloring) return "missing";
  return p.coloring.stale ? "stale" : "ready";
}

const STATE_WORDS: Record<PictureState | ColoringState, string> = {
  missing: "Missing",
  new: "New",
  accepted: "Accepted",
  stale: "Stale",
  ready: "Ready",
};

const stateVariant = (state: PictureState | ColoringState) =>
  state === "accepted" || state === "ready" ? "success" : state === "new" ? "info" : "warning";

/**
 * What the newest run could not draw in `stage`, with the page or character and a plain reason; false when nothing was
 * left out. Never silent: a refused item is a page or a character the admin has to change or draw again.
 */
export function refusedNotice(s: ProjectSession, stage: BookRefusedItem["stage"]): HTMLElement | false {
  const v = s.view;
  const items = v.run.refused.filter((r) => r.stage === stage);
  if (items.length === 0) return false;
  const labels = pageLabels(v.pages);
  const what = (r: BookRefusedItem): string =>
    r.page !== undefined
      ? (labels.get(r.page) ?? `Page ${r.page}`)
      : r.castId !== undefined
        ? `Character ${r.castId}`
        : "An item";
  const thing = stage === "sheets" ? "sheet" : stage === "coloring" ? "coloring page" : "picture";
  // What the admin can do about it: redo the earlier one with a note, or draw the missing one again.
  const advice = (r: BookRefusedItem): string => {
    const who = what(r);
    const has =
      r.castId !== undefined
        ? !!v.cast.find((c) => c.id === r.castId)?.sheetUrl
        : stage === "coloring"
          ? !!v.pages.find((p) => p.number === r.page)?.coloring
          : !!v.pages.find((p) => p.number === r.page)?.image;
    return has
      ? `${who} still has its earlier ${thing}. Use Redo with a note on ${who} to try again.`
      : stage === "sheets"
        ? `${who} has no sheet yet. Change its description, then use "Draw the missing character sheets" to try again.`
        : stage === "coloring"
          ? `${who} has no coloring page yet. Use "Make the missing coloring pages" to try again.`
          : `${who} has no picture yet. Change what it shows on Characters and scenes, then use "Draw the missing pictures" to try again.`;
  };
  const noun = stage === "sheets" ? "character sheet" : stage === "coloring" ? "coloring page" : "picture";
  return h("section", { class: "books-warn books-refused", "aria-label": "Not drawn" }, [
    h("h4", {}, `${items.length} ${items.length === 1 ? noun : `${noun}s`} could not be drawn`),
    h(
      "ul",
      { class: "books-problems" },
      items.map((r) => h("li", {}, `${what(r)}: ${r.reason} ${advice(r)}`)),
    ),
  ]);
}

/** Pictures and coloring pages that exist, counted for the notice at the limit. */
export function finishedLine(pages: Array<Pick<BookPageView, "number" | "image" | "coloring">>): string {
  const withImage = pages.filter((p) => p.image).length;
  const open = pages.filter((p) => p.number !== 0 && p.image?.accepted);
  const withColoring = open.filter((p) => p.coloring).length;
  return `${withImage} of ${pages.length} pictures and ${withColoring} of ${open.length} coloring pages are made.`;
}

// --- shared: redo with a note ---

/** Keys of the redo forms that are open; they stay open across redraws of the step. */
const openRedo = new Set<string>();
let seenBook = "";

/** Forgets what was open for another book (called by the steps that draw redo controls). */
export function forgetOtherBook(id: string): void {
  if (id === seenBook) return;
  seenBook = id;
  openRedo.clear();
}

/**
 * A button that opens a small form (a note and a paid button) under it. Forms are built only when opened, so a long
 * book does not ask for a price for every item. `close` forgets that the form is open (the work has started).
 */
export function redoControl(
  key: string,
  toggleLabel: string,
  ariaLabel: string,
  form: (close: () => void) => HTMLElement,
): HTMLElement {
  const box = h("div", { class: "books-redo" });
  const draw = (focus: boolean): void => {
    const open = openRedo.has(key);
    const toggle = button(
      open ? "Close" : toggleLabel,
      () => {
        if (open) openRedo.delete(key);
        else openRedo.add(key);
        draw(true);
      },
      { ariaLabel: open ? `Close: ${ariaLabel}` : ariaLabel },
    );
    toggle.setAttribute("aria-expanded", String(open));
    toggle.dataset.key = `toggle-${key}`;
    box.replaceChildren(toggle, ...(open ? [form(() => openRedo.delete(key))] : []));
    if (focus) toggle.focus();
  };
  draw(false);
  return box;
}

/** The note field and paid button of one redo. */
export function redoForm(
  s: ProjectSession,
  o: {
    key: string;
    label: string;
    stage: "sheets" | "pictures" | "coloring";
    page?: number;
    cast?: string;
    noteLabel: string;
    close: () => void;
  },
): HTMLElement {
  const note = h("input", { type: "text", maxlength: String(BOOK_NOTE_MAX) });
  note.dataset.draft = `${o.key}:note`;
  const f = field(o.noteLabel, note, "Optional. Tell the artist what to change.");
  const scope = {
    ...(o.page !== undefined ? { pages: [o.page] } : {}),
    ...(o.cast ? { cast: [o.cast] } : {}),
    redo: true,
  };
  return h("div", { class: "books-redo-form" }, [
    f.root,
    s.spend({
      label: o.label,
      stage: o.stage,
      scope,
      used: `${o.key}:`,
      key: `spend-${o.key}`,
      started: o.close,
      request: () => {
        const n = note.value.trim();
        return { stage: o.stage, ...scope, ...(n ? { note: n } : {}) };
      },
    }),
  ]);
}

// --- shared: the spending limit ---

/**
 * What the page says when the last run stopped at the spending limit: what was finished, and a field to raise the
 * limit for this book. False when the last run did not stop for that reason.
 */
export function capNotice(s: ProjectSession, finished: string): HTMLElement | false {
  const v = s.view;
  if (!s.capHit) return false;
  const input = moneyInput(String(Math.ceil(v.capUsd + 10)));
  input.dataset.draft = "cap:new";
  const f = field("New limit for this book, in dollars", input, `The limit now is ${dollars(v.capUsd)}.`);
  const raise = button(
    "Raise the limit",
    () => {
      f.setError(null);
      const n = parseUsd(input.value);
      if (n === null || n <= v.capUsd) return f.setError(`Enter an amount above ${dollars(v.capUsd)}, up to $500.`);
      void s.save(
        {
          working: "Raising the limit…",
          done: `The limit for this book is now ${dollars(n)}.`,
          saved: "cap:",
          buttons: [raise],
        },
        (e) => adminApi.putProject(v.id, { capUsd: n, expectedUpdatedAt: e }),
      );
    },
    { primary: true },
  );
  raise.dataset.key = "raise-cap";
  return h("section", { class: "books-warn books-cap", "aria-label": "Spending limit reached" }, [
    h("h4", {}, "The spending limit for this book was reached"),
    h("p", {}, `Finished so far: ${finished} Everything made is kept.`),
    h("p", {}, "To go on, raise the limit for this book, then run the work again."),
    f.root,
    h("div", { class: "books-actions" }, [raise]),
  ]);
}

// --- the step ---

const altOf = (p: BookPageView, label: string): string => p.scene?.alt || `Picture for ${label}: ${p.title}`;

/** A picture that loads lazily and offers Reload when it fails. */
export const pic = (url: string, alt: string): HTMLElement =>
  h("div", { class: "books-pic" }, picture(url, alt, { loading: "lazy", decoding: "async" }));

export function renderPictures(s: ProjectSession): HTMLElement {
  const v = s.view;
  forgetOtherBook(v.id);
  const labels = pageLabels(v.pages);
  const labelOf = (p: BookPageView): string => labels.get(p.number) ?? `Page ${p.number}`;

  const every = v.pages.length > 0 && v.pages.every((p) => p.image && !p.image.stale);
  const draw = s.spend({
    label: "Draw the missing pictures",
    stage: "pictures",
    key: "spend-pictures",
    disabledWhy: every ? "Every page has a picture. Use Redo on a page to draw it again." : null,
    request: () => ({ stage: "pictures" }),
  });

  const pictureCard = (p: BookPageView): HTMLElement => {
    const label = labelOf(p);
    const st = pictureState(p);
    const img = p.image;
    const accept = button(
      "Accept",
      () =>
        void s.save(
          {
            working: `Accepting the picture of ${label}…`,
            done: `Accepted the picture of ${label}.`,
            buttons: [accept],
          },
          (e) => adminApi.putPicture(v.id, p.number, { target: "image", accepted: true, expectedUpdatedAt: e }),
        ),
      { primary: true, ariaLabel: `Accept the picture of ${label}` },
    );
    accept.dataset.key = `accept-${p.number}`;
    const prev = button(
      "Use previous",
      () =>
        void s.save(
          {
            working: `Going back to the earlier picture of ${label}…`,
            done: `${label} has its earlier picture again.`,
            buttons: [prev],
          },
          (e) => adminApi.putPicture(v.id, p.number, { target: "image", usePrevious: true, expectedUpdatedAt: e }),
        ),
      { ariaLabel: `Use the previous picture of ${label}` },
    );
    prev.dataset.key = `prev-${p.number}`;
    return h("div", { class: "books-card books-pic-card books-pic-large" }, [
      h("h4", {}, p.title ? `${label}: ${p.title}` : label),
      img ? pic(img.url, altOf(p, label)) : h("p", { class: "hint" }, "No picture yet."),
      st === "stale" ? h("p", { class: "hint" }, "The words of this page changed after the picture was made.") : false,
      h(
        "div",
        { class: "books-words books-clamp" },
        p.text.map((t) => h("p", {}, t)),
      ),
      h("div", { class: "books-actions" }, [img && st === "new" ? accept : false, img?.previous ? prev : false]),
      img
        ? redoControl(`pic-${p.number}`, "Redo with a note", `Redo the picture of ${label} with a note`, (close) =>
            redoForm(s, {
              key: `picnote-${p.number}`,
              label: `Redo ${label}`,
              stage: "pictures",
              page: p.number,
              noteLabel: `Note for redrawing ${label}`,
              close,
            }),
          )
        : false,
      coloringOf(s, p, label),
    ]);
  };

  const pageOf = (n: number): BookPageView | undefined => v.pages.find((p) => p.number === n);

  return h("section", {}, [
    h("h3", {}, "Pictures"),
    capNotice(s, finishedLine(v.pages)),
    refusedNotice(s, "pictures"),
    h("div", { class: "books-block" }, [draw]),
    coloringBlock(s, labelOf),
    pageList({
      bookId: v.id,
      step: "pictures",
      name: "Pictures",
      entries: v.pages.map((p) => ({ number: p.number, label: labelOf(p), title: p.title })),
      stateOf: (n) => {
        const p = pageOf(n);
        const st = p ? pictureState(p) : "missing";
        return { text: STATE_WORDS[st], variant: stateVariant(st) };
      },
      render: (n) => {
        const p = pageOf(n);
        return p ? pictureCard(p) : h("div", {});
      },
      shown: syncPrimary,
    }),
  ]);
}

function coloringBlock(s: ProjectSession, labelOf: (p: BookPageView) => string): HTMLElement {
  const v = s.view;
  const open = v.pages.filter((p) => p.number !== 0 && p.image?.accepted && !p.image.stale);
  const waiting = v.pages.filter((p) => p.number !== 0).length - open.length;
  const done = open.length > 0 && open.every((p) => coloringState(p) === "ready");
  const make = s.spend({
    label: "Make the missing coloring pages",
    stage: "coloring",
    key: "spend-coloring",
    disabledWhy:
      open.length === 0
        ? "Accept a picture first."
        : done
          ? "Nothing to draw: every accepted picture has a coloring page."
          : null,
    request: () => ({ stage: "coloring" }),
  });
  const waitingPages = v.pages.filter((p) => p.number !== 0 && !(p.image?.accepted && !p.image.stale));
  const names = waitingPages.map(labelOf);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
  const hintLine = [
    waiting > 0
      ? `${list} ${names.length === 1 ? "gets its coloring page" : "get their coloring pages"} after ${names.length === 1 ? "its picture is" : "their pictures are"} accepted.`
      : "Every picture is accepted.",
    done ? "Every accepted picture has a coloring page. Use Redo on a page to draw it again." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return h("section", { class: "books-block" }, [
    h("h4", {}, "Coloring pages"),
    h("p", { class: "hint" }, hintLine),
    refusedNotice(s, "coloring"),
    make,
  ]);
}

/** The coloring page of one page, with its actions: it opens once the picture is accepted. */
function coloringOf(s: ProjectSession, p: BookPageView, label: string): HTMLElement {
  const v = s.view;
  const title = h("h5", {}, "Coloring page");
  const hint = (text: string): HTMLElement =>
    h("div", { class: "books-coloring" }, [title, h("p", { class: "hint" }, text)]);
  if (p.number === 0) return hint("The cover has no coloring page.");
  if (!(p.image?.accepted && !p.image.stale)) return hint("It can be made after this picture is accepted.");
  const st = coloringState(p);
  const col = p.coloring;
  const prev = button(
    "Use previous",
    () =>
      void s.save(
        {
          working: `Going back to the earlier coloring page of ${label}…`,
          done: `${label} has its earlier coloring page again.`,
          buttons: [prev],
        },
        (e) => adminApi.putPicture(v.id, p.number, { target: "coloring", usePrevious: true, expectedUpdatedAt: e }),
      ),
    { ariaLabel: `Use the previous coloring page of ${label}` },
  );
  prev.dataset.key = `cprev-${p.number}`;
  return h("div", { class: "books-coloring" }, [
    title,
    h("ol", { class: "books-cards", "aria-label": "Coloring pages" }, [
      h("li", {}, [
        h("p", {}, badge(`Coloring: ${STATE_WORDS[st]}`, stateVariant(st))),
        col ? pic(col.url, `Coloring page for ${label}`) : h("p", { class: "hint" }, "No coloring page yet."),
        st === "stale" ? h("p", { class: "hint" }, "The picture changed after this coloring page was made.") : false,
        col?.previous ? h("div", { class: "books-actions" }, [prev]) : false,
        col
          ? redoControl(
              `col-${p.number}`,
              "Redo with a note",
              `Redo the coloring page of ${label} with a note`,
              (close) =>
                redoForm(s, {
                  key: `colnote-${p.number}`,
                  label: `Redo coloring of ${label}`,
                  stage: "coloring",
                  page: p.number,
                  noteLabel: `Note for redrawing the coloring page of ${label}`,
                  close,
                }),
            )
          : false,
      ]),
    ]),
  ]);
}
