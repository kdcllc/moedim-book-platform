// Manuscript part 3, "Read and edit the pages": a list of pages (label, title, first words, approval), one page editor
// open at a time with Previous page / Next page. Going to another page saves typed words first, and stays put when
// that save fails, so words are never lost silently.
import {
  BOOK_NOTE_MAX,
  BOOK_PAGE_TITLE_MAX,
  BOOK_PARAGRAPH_MAX,
  BOOK_REFERENCE_MAX,
  type BookPageView,
  type BookPageWords,
} from "../../create/api-types";
import { adminApi } from "../api";
import { moveItem, type ProjectSession, pageLabels, toLines, toList, toParagraphs } from "../book-checklist";
import { badge, button, field, h } from "../ui";
import { textArea, textInput, typedField, wordsOf } from "./book-fields";

/** The page open in the editor, for each book; kept while the step is redrawn after a save. */
const openPage = new Map<string, number>();

/** The next time the pages part opens for this book, it opens on page `n`. */
export const showPage = (bookId: string, n: number): void => void openPage.set(bookId, n);

const keyOf = (n: number, part: string): string => `page:${n}:${part}`;
const firstWords = (p: BookPageView): string => {
  const t = (p.text[0] ?? p.questions?.[0] ?? "").replace(/\s+/g, " ");
  return t.length > 90 ? `${t.slice(0, 90).trimEnd()}…` : t;
};

export function renderPages(s: ProjectSession): HTMLElement {
  const v = s.view;
  const labels = pageLabels(v.pages);
  const inOutline = new Set((v.outline ?? []).map((o) => o.number));
  const asList = (list: BookPageView[]) => list.map((p) => ({ number: p.number, ...wordsOf(p) }));
  // The list is built when the change is SENT, from the newest pages; a page is found by its number.
  const sendList = (
    build: (cur: BookPageView[]) => BookPageView[] | string,
    working: string,
    done: string,
    buttons: HTMLButtonElement[],
    saved: string,
  ) =>
    s.save({ working, done, buttons, saved }, (e) => {
      const list = build(s.view.pages);
      if (typeof list === "string") throw new Error(list);
      return adminApi.putPages(v.id, { pages: asList(list), expectedUpdatedAt: e });
    });
  const shiftPage = (number: number, by: number, label: string) => (cur: BookPageView[]) => {
    const at = cur.findIndex((x) => x.number === number);
    if (at < 0) return `${label} is no longer in the book, so it was not moved.`;
    if (at + by < 0 || at + by >= cur.length) return `${label} cannot move further.`;
    return moveItem(cur, at, at + by);
  };

  if (v.pages.length === 0)
    return h("div", {}, [
      h("p", { class: "hint" }, "There are no pages yet. Go back and describe the book or upload a file."),
      addPageForm(s),
    ]);

  const wanted = openPage.get(v.id);
  let at = v.pages.some((p) => p.number === wanted) ? (wanted as number) : (v.pages[0]?.number ?? 0);
  openPage.set(v.id, at);
  const list = h("ol", { class: "books-cards books-pagelist", "aria-label": "Pages" });
  const labelOf = (n: number): string => labels.get(n) ?? `Page ${n}`;

  /** The fields and Save button of the open editor, for a move to another page. */
  let active: {
    f: { title: ReturnType<typeof field>; text: ReturnType<typeof field> };
    save: HTMLButtonElement;
  } | null = null;

  /** Saves the words typed for page `n`; false when they are not valid or the save failed. */
  const saveWords = (
    n: number,
    f: { title: ReturnType<typeof field>; text: ReturnType<typeof field> },
    btn: HTMLButtonElement,
  ) => {
    const p = s.view.pages.find((x) => x.number === n);
    if (!p) return Promise.resolve(false);
    f.title.setError(null);
    f.text.setError(null);
    const paragraphs = toParagraphs(typedField(keyOf(n, "text"))?.value ?? "");
    const qs = toLines(typedField(keyOf(n, "questions"))?.value ?? "");
    // An uploaded page may have no heading, and a questions page has no paragraphs: both can be saved as they are.
    if (paragraphs.length === 0 && qs.length === 0 && n !== 0) {
      f.text.setError("Write at least one paragraph, or a question.");
      typedField(keyOf(n, "text"))?.focus();
      return Promise.resolve(false);
    }
    const words: BookPageWords = {
      title: (typedField(keyOf(n, "title"))?.value ?? p.title).trim(),
      text: paragraphs,
      references: toList(typedField(keyOf(n, "refs"))?.value ?? ""),
      ...(qs.length ? { questions: qs } : {}),
    };
    return s.save(
      { working: `Saving ${labelOf(n)}…`, done: `Saved ${labelOf(n)}.`, saved: keyOf(n, ""), buttons: [btn] },
      (e) => adminApi.putPageWords(v.id, n, { ...words, expectedUpdatedAt: e }),
    );
  };

  /** Opens page `n`; typed words of the open page are saved first, and the page stays when that fails. */
  const goTo = async (n: number): Promise<void> => {
    const cur = active;
    if (n === at || !cur) return;
    const from = at;
    const dirty = s.isDirty(keyOf(from, ""));
    openPage.set(v.id, n);
    if (dirty && !(await saveWords(from, cur.f, cur.save))) {
      openPage.set(v.id, from);
      return;
    }
    at = n;
    draw();
    document.querySelector<HTMLElement>("[data-page-heading]")?.focus();
  };

  const editor = (p: BookPageView, i: number): HTMLElement => {
    const label = labelOf(p.number);
    let confirming = false;
    const title = field(`Title of ${label}`, textInput(keyOf(p.number, "title"), p.title, BOOK_PAGE_TITLE_MAX));
    const text = field(
      `Words of ${label}`,
      textArea(keyOf(p.number, "text"), p.text.join("\n\n"), BOOK_PARAGRAPH_MAX * 3, 7),
      "A blank line starts a new paragraph.",
    );
    const refs = field(
      `Passages of ${label}`,
      textInput(keyOf(p.number, "refs"), p.references.join(", "), BOOK_REFERENCE_MAX * 4),
      "Separate with commas.",
    );
    const questions = field(
      `Questions of ${label}`,
      textArea(keyOf(p.number, "questions"), (p.questions ?? []).join("\n"), 600, 2),
      "One question on each line. Optional.",
    );
    const f = { title, text };
    const save = button("Save the words", () => void saveWords(p.number, f, save), {
      primary: true,
      ariaLabel: `Save the words of ${label}`,
    });
    active = { f, save };
    const guardDirty = (): boolean => {
      if (!s.isDirty()) return false;
      s.say("Save the words you typed first, then move or remove a page.", true);
      return true;
    };
    const up = button(
      "Up",
      () => {
        if (!guardDirty()) void sendList(shiftPage(p.number, -1, label), "Moving…", `Moved ${label} up.`, [up], "");
      },
      { ariaLabel: `Move ${label} up`, disabled: i === 0 },
    );
    up.dataset.key = `move-${p.number}-up`;
    const down = button(
      "Down",
      () => {
        if (!guardDirty()) void sendList(shiftPage(p.number, 1, label), "Moving…", `Moved ${label} down.`, [down], "");
      },
      { ariaLabel: `Move ${label} down`, disabled: i === v.pages.length - 1 },
    );
    down.dataset.key = `move-${p.number}-down`;
    const actions = h("div", { class: "books-actions" });
    const drawActions = (): void => {
      if (confirming) {
        const yes = button(
          "Yes, remove",
          () => {
            if (guardDirty()) return;
            void sendList(
              (cur) =>
                cur.some((x) => x.number === p.number)
                  ? cur.filter((x) => x.number !== p.number)
                  : `${label} is already gone, so nothing was removed.`,
              `Removing ${label}…`,
              `Removed ${label}.`,
              [yes],
              keyOf(p.number, ""),
            );
          },
          { primary: true, ariaLabel: `Yes, remove ${label}` },
        );
        actions.replaceChildren(
          h("span", {}, `Remove ${label} and its pictures?`),
          yes,
          button(
            "Keep it",
            () => {
              confirming = false;
              drawActions();
            },
            { ariaLabel: `Keep ${label}` },
          ),
        );
        return;
      }
      actions.replaceChildren(
        save,
        up,
        down,
        button(
          "Remove",
          () => {
            confirming = true;
            drawActions();
          },
          { ariaLabel: `Remove ${label}` },
        ),
      );
    };
    drawActions();

    const before = v.pages[i - 1];
    const after = v.pages[i + 1];
    const prev = button("Previous page", () => before && void goTo(before.number), { disabled: !before });
    const next = button("Next page", () => after && void goTo(after.number), { disabled: !after });
    const note = textInput(`note:${p.number}:`, "", BOOK_NOTE_MAX);
    const redraft = inOutline.has(p.number)
      ? h("div", { class: "books-redraft" }, [
          field(`Note for redrafting ${label}`, note, "Optional. Tell the writer what to change.").root,
          s.spend({
            label: `Redraft ${label}`,
            stage: "drafts",
            scope: { pages: [p.number], redo: true },
            used: `note:${p.number}:`,
            key: `redraft-${p.number}`,
            request: () => {
              if (s.isDirty(keyOf(p.number, "")))
                throw new Error("save the words you typed first; a new draft replaces them");
              const n = note.value.trim();
              return { stage: "drafts", pages: [p.number], redo: true, ...(n ? { note: n } : {}) };
            },
          }),
        ])
      : false;
    return h("div", { class: "books-editor" }, [
      h("h5", { tabindex: "-1", "data-page-heading": "" }, `${label}${p.title ? `: ${p.title}` : ""}`),
      title.root,
      text.root,
      refs.root,
      questions.root,
      actions,
      h("div", { class: "books-actions" }, [prev, next]),
      redraft,
    ]);
  };

  function draw(): void {
    list.replaceChildren(
      ...v.pages.map((p, i) => {
        const label = labelOf(p.number);
        const open = p.number === at;
        const row = h(
          "button",
          {
            type: "button",
            class: "books-row",
            "aria-expanded": open ? "true" : "false",
            onclick: () => void goTo(p.number),
          },
          [
            h("span", { class: "books-row-label" }, label),
            h("span", { class: "books-row-text" }, [
              h("strong", {}, p.title || "(no title)"),
              h("span", { class: "books-row-words" }, firstWords(p)),
            ]),
            p.approved ? badge("Approved", "success") : badge("Not approved", "warning"),
          ],
        );
        return h("li", { class: `books-card${open ? " is-open" : ""}` }, [row, open ? editor(p, i) : false]);
      }),
    );
  }
  draw();

  return h("div", {}, [
    h("p", { class: "hint" }, "Changing the words of an approved page takes back its approval; nothing else changes."),
    list,
    addPageForm(s),
  ]);
}

function addPageForm(s: ProjectSession): HTMLElement {
  const title = textInput("newpage:title", "", BOOK_PAGE_TITLE_MAX);
  const text = textArea("newpage:text", "", BOOK_PARAGRAPH_MAX * 3, 5);
  const f = {
    title: field("Title of the new page", title),
    text: field("Words of the new page", text, "A blank line starts a new paragraph."),
  };
  const add = button("Add the page", () => {
    f.title.setError(null);
    f.text.setError(null);
    const paragraphs = toParagraphs(text.value);
    if (!title.value.trim()) return f.title.setError("Enter a title.");
    if (paragraphs.length === 0) return f.text.setError("Write at least one paragraph.");
    const fresh = { title: title.value.trim(), text: paragraphs, references: [] as string[] };
    void s.save(
      { working: "Adding the page…", done: "Added the page at the end.", saved: "newpage:", buttons: [add] },
      (e) =>
        adminApi.putPages(s.view.id, {
          pages: [...s.view.pages.map((p) => ({ number: p.number, ...wordsOf(p) })), fresh],
          expectedUpdatedAt: e,
        }),
    );
  });
  return h("details", { class: "books-add" }, [
    h("summary", {}, "Add a page at the end"),
    f.title.root,
    f.text.root,
    h("div", { class: "books-actions" }, [add]),
  ]);
}
