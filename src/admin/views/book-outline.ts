// Manuscript part 2, "Check the outline": a compact list (title and summary, opening to edit), Up, Down, Remove and
// Add, and one button that saves the edits and writes the pages in the same click.
import {
  BOOK_PAGE_TITLE_MAX,
  BOOK_REFERENCE_MAX,
  BOOK_SUMMARY_MAX,
  type BookOutlineItem,
} from "../../create/api-types";
import { adminApi } from "../api";
import { canOpenPart, freeNumber, moveItem, type ProjectSession, toList } from "../book-checklist";
import { button, field, h } from "../ui";
import { type Draft, textArea, textInput, typedField } from "./book-fields";

/** Items left open, kept while the step is redrawn after a save: `<book id>:<item number>`. */
const opened = new Set<string>();

export function renderOutline(s: ProjectSession): HTMLElement {
  const v = s.view;
  const items: BookOutlineItem[] = v.outline ?? [];
  const current = (): BookOutlineItem[] => s.view.outline ?? [];
  const keyOf = (n: number, part: string): string => `outline:${n}:${part}`;
  /** The outline as typed now. */
  const typed = (): BookOutlineItem[] =>
    current().map((o) => {
      const q = (part: string): Draft | null => typedField(keyOf(o.number, part));
      return {
        number: o.number,
        title: q("title")?.value.trim() ?? o.title,
        summary: q("summary")?.value.trim() ?? o.summary,
        references: toList(q("refs")?.value ?? o.references.join(", ")),
      };
    });
  // The list is built when the change is SENT, from the newest outline; an item is found by its number.
  const send = (
    build: (cur: BookOutlineItem[]) => BookOutlineItem[] | string,
    working: string,
    done: string,
    buttons: HTMLButtonElement[],
    saved: string,
  ) =>
    s.save({ working, done, buttons, saved }, (e) => {
      const list = build(current());
      if (typeof list === "string") throw new Error(list);
      return adminApi.putOutline(v.id, { outline: list, expectedUpdatedAt: e });
    });
  const shift = (number: number, by: number) => (cur: BookOutlineItem[]) => {
    const at = cur.findIndex((o) => o.number === number);
    if (at < 0) return "That outline item is no longer in the book, so it was not moved.";
    if (at + by < 0 || at + by >= cur.length) return "That outline item cannot move further.";
    return moveItem(cur, at, at + by);
  };

  const rows = items.map((o, i) => {
    const pos = i + 1;
    const mark = `${v.id}:${o.number}`;
    const title = field(
      `Title of outline item ${pos}`,
      textInput(keyOf(o.number, "title"), o.title, BOOK_PAGE_TITLE_MAX),
    );
    const summary = field(
      `Summary of outline item ${pos}`,
      textArea(keyOf(o.number, "summary"), o.summary, BOOK_SUMMARY_MAX, 3),
    );
    const refs = field(
      `Passages of outline item ${pos}`,
      textInput(keyOf(o.number, "refs"), o.references.join(", "), BOOK_REFERENCE_MAX * 4),
      "Separate with commas.",
    );
    const up = button("Up", () => void send(shift(o.number, -1), "Moving…", "Moved.", [up], ""), {
      ariaLabel: `Move outline item ${pos} up`,
      disabled: i === 0,
    });
    const down = button("Down", () => void send(shift(o.number, 1), "Moving…", "Moved.", [down], ""), {
      ariaLabel: `Move outline item ${pos} down`,
      disabled: i === items.length - 1,
    });
    const del = button(
      "Remove",
      () =>
        void send(
          (cur) =>
            cur.some((x) => x.number === o.number)
              ? cur.filter((x) => x.number !== o.number)
              : "That outline item is already gone, so nothing was removed.",
          "Removing…",
          "Removed from the outline.",
          [del],
          `outline:${o.number}:`,
        ),
      { ariaLabel: `Remove outline item ${pos}` },
    );
    const more = h("details", { class: "books-item" }, [
      h("summary", {}, [
        h("span", { class: "books-item-no" }, `${pos}.`),
        h("span", { class: "books-item-text" }, [
          h("strong", {}, o.title || "(no title)"),
          h("span", { class: "books-item-sum" }, o.summary),
        ]),
        h("span", { class: "books-item-edit" }, "Edit"),
      ]),
      title.root,
      summary.root,
      refs.root,
    ]);
    more.open = opened.has(mark);
    more.addEventListener("toggle", () => {
      if (more.open) opened.add(mark);
      else opened.delete(mark);
    });
    return h("li", { class: "books-card" }, [more, h("div", { class: "books-actions" }, [up, down, del])]);
  });

  const addTitle = textInput("outline-new:title", "", BOOK_PAGE_TITLE_MAX);
  const addSummary = textArea("outline-new:summary", "", BOOK_SUMMARY_MAX, 2);
  const af = {
    title: field("Title of a new outline item", addTitle),
    summary: field("Summary of a new outline item", addSummary),
  };
  const add = button("Add to the outline", () => {
    af.title.setError(null);
    af.summary.setError(null);
    if (!addTitle.value.trim()) return af.title.setError("Enter a title.");
    if (!addSummary.value.trim()) return af.summary.setError("Enter a summary.");
    const title = addTitle.value.trim();
    const summary = addSummary.value.trim();
    void send(
      (cur) => {
        const number = freeNumber([...cur.map((o) => o.number), ...s.view.pages.map((p) => p.number)]);
        return [...typed(), { number, title, summary, references: [] }];
      },
      "Adding…",
      "Added to the outline.",
      [add],
      "outline-new:",
    );
  });
  const addBox = h("details", { class: "books-add" }, [
    h("summary", {}, "Add an item to the outline"),
    af.title.root,
    af.summary.root,
    h("div", { class: "books-actions" }, [add]),
  ]);
  const save = button(
    "Save the outline",
    () => void send(() => typed(), "Saving the outline…", "Saved the outline.", [save], "outline:"),
  );

  const pages = s.spend({
    label: "Write the pages",
    stage: "drafts",
    key: "spend-drafts",
    // The edits are saved in the same click; when that fails, no work starts.
    before: async () =>
      s.isDirty("outline:")
        ? await send(() => typed(), "Saving the outline…", "Saved the outline.", [save], "outline:")
        : true,
    request: () => ({ stage: "drafts" }),
  });

  return h("div", {}, [
    h("p", { class: "hint" }, "Each item becomes one page. Open an item to change it, or move, remove or add items."),
    h("ol", { class: "books-cards books-outline", "aria-label": "Outline" }, rows),
    addBox,
    pages,
    h("div", { class: "books-actions" }, [
      save,
      canOpenPart(v, "pages")
        ? h("a", { class: "adm-link", href: `#books/${encodeURIComponent(v.id)}/manuscript/pages` }, "Read the pages")
        : false,
    ]),
    h("p", { class: "books-switch" }, [
      h(
        "a",
        { class: "adm-link", href: `#books/${encodeURIComponent(v.id)}/manuscript/describe` },
        "Change the description of the book",
      ),
    ]),
  ]);
}
