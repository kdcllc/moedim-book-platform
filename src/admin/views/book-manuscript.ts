// The first two engine steps of a book project: Manuscript (upload a file, or brief, outline and drafts, then edit
// every page) and Approve text (the pages as readers see them, approved one by one). Contract:
// docs/family-book/book-engine.md. Every field that holds typed words carries `data-draft`, which is how the project
// frame knows about unsaved words (see book-project.ts).
import {
  BOOK_BRIEF_FIELD_MAX,
  BOOK_MAX_PAGES,
  BOOK_MIN_PAGES,
  BOOK_NOTE_MAX,
  BOOK_PAGE_TITLE_MAX,
  BOOK_PARAGRAPH_MAX,
  BOOK_REFERENCE_MAX,
  BOOK_SUMMARY_MAX,
  type BookOutlineItem,
  type BookPageView,
  type BookPageWords,
  MANUSCRIPT_TYPES,
  MAX_MANUSCRIPT_BYTES,
} from "../../create/api-types";
import { adminApi } from "../api";
import {
  approvalLine,
  canOpen,
  EDIT_APPROVED_NOTE,
  freeNumber,
  moveItem,
  type ProjectSession,
  pageLabels,
  pagesLeft,
  toLines,
  toList,
  toParagraphs,
} from "../book-checklist";
import { badge, button, type Child, field, h } from "../ui";
import { capNotice } from "./book-pictures";

type Draft = HTMLInputElement | HTMLTextAreaElement;

function draft<T extends Draft>(el: T, key: string): T {
  el.dataset.draft = key;
  return el;
}
const textInput = (key: string, value: string, max: number): HTMLInputElement =>
  draft(h("input", { type: "text", value, maxlength: String(max) }), key);
const textArea = (key: string, value: string, max: number, rows = 4): HTMLTextAreaElement =>
  draft(h("textarea", { rows: String(rows), maxlength: String(max) }, value), key);

const block = (title: string, children: Child[]): HTMLElement =>
  h("section", { class: "books-block" }, [h("h4", {}, title), ...children]);

const wordsOf = (p: BookPageView): BookPageWords => ({
  title: p.title,
  text: p.text,
  references: p.references,
  ...(p.questions?.length ? { questions: p.questions } : {}),
});

// --- Manuscript ---

export function renderManuscript(s: ProjectSession): HTMLElement {
  const v = s.view;
  const next = canOpen(v.step, "approve")
    ? h("div", { class: "books-actions" }, [button("Next: Approve text", () => s.go("approve"), { primary: true })])
    : h("p", { class: "hint" }, "When the book has pages, you can go on to Approve text.");
  return h("section", {}, [
    h("h3", {}, "Manuscript"),
    h(
      "p",
      { class: "hint" },
      "Start from a file you already have, or describe the book and have the pages drafted. You can edit every page afterwards.",
    ),
    capNotice(s, `${v.pages.length} ${v.pages.length === 1 ? "page is" : "pages are"} in the book.`),
    uploadBlock(s),
    briefBlock(s),
    v.outline ? outlineBlock(s) : false,
    pagesBlock(s),
    next,
  ]);
}

function uploadBlock(s: ProjectSession): HTMLElement {
  const input = h("input", {
    type: "file",
    accept: `.docx,.odt,${MANUSCRIPT_TYPES.join(",")}`,
  });
  const f = field(
    "Manuscript file (.docx or .odt)",
    input,
    `At most ${MAX_MANUSCRIPT_BYTES / 1024 / 1024} MB. Uploading replaces the pages now in the book.`,
  );
  const go = button(
    "Upload the file",
    () => {
      f.setError(null);
      const file = input.files?.[0];
      const ext = file?.name.toLowerCase().match(/\.(docx|odt)$/)?.[1];
      if (!file || !ext) return f.setError("Choose a .docx or .odt file.");
      if (file.size > MAX_MANUSCRIPT_BYTES) return f.setError("The file is too big. The most is 5 MB.");
      const type = MANUSCRIPT_TYPES[ext === "docx" ? 0 : 1];
      void s.save(
        {
          working: "Uploading and reading the file…",
          done: "The file was read. Check the pages below.",
          buttons: [go],
        },
        (e) => adminApi.putManuscript(s.view.id, file, type, e),
      );
    },
    { primary: true },
  );
  return block("Upload a file", [f.root, go]);
}

function briefBlock(s: ProjectSession): HTMLElement {
  const v = s.view;
  const b = v.brief;
  const topic = textArea("brief:topic", b?.topic ?? "", BOOK_BRIEF_FIELD_MAX, 3);
  const passages = textArea("brief:passages", b?.passages ?? "", BOOK_BRIEF_FIELD_MAX, 2);
  const ages = textInput("brief:ages", b?.ages ?? v.ages ?? "", BOOK_BRIEF_FIELD_MAX);
  const count = draft(
    h("input", {
      type: "number",
      min: String(BOOK_MIN_PAGES),
      max: String(BOOK_MAX_PAGES),
      step: "1",
      value: String(b?.pageCount ?? 12),
    }),
    "brief:pageCount",
  );
  const message = textArea("brief:keyMessage", b?.keyMessage ?? "", BOOK_BRIEF_FIELD_MAX, 2);
  const notes = textArea("brief:notes", b?.notes ?? "", BOOK_BRIEF_FIELD_MAX, 2);
  const f = {
    topic: field("What the book is about", topic, "The story or teaching, in a few sentences."),
    passages: field("Passages to follow", passages, "Optional. For example Daniel 3 or Esther 4."),
    ages: field("Ages", ages),
    count: field("Number of pages", count, `From ${BOOK_MIN_PAGES} to ${BOOK_MAX_PAGES}, the cover included.`),
    message: field("Key message", message),
    notes: field("Notes for the writer", notes, "Optional. Anything the drafts should keep in mind."),
  };
  const save = button(
    "Save the brief",
    () => {
      for (const x of Object.values(f)) x.setError(null);
      const n = Number(count.value);
      if (!topic.value.trim()) return f.topic.setError("Say what the book is about.");
      if (!Number.isInteger(n) || n < BOOK_MIN_PAGES || n > BOOK_MAX_PAGES)
        return f.count.setError(`Enter a whole number from ${BOOK_MIN_PAGES} to ${BOOK_MAX_PAGES}.`);
      void s.save({ working: "Saving the brief…", done: "Saved the brief.", saved: "brief:", buttons: [save] }, (e) =>
        adminApi.putBrief(v.id, {
          topic: topic.value.trim(),
          passages: passages.value.trim(),
          ages: ages.value.trim(),
          pageCount: n,
          keyMessage: message.value.trim(),
          notes: notes.value.trim(),
          expectedUpdatedAt: e,
        }),
      );
    },
    { primary: true },
  );
  return block("Or describe the book", [
    f.topic.root,
    f.passages.root,
    f.ages.root,
    f.count.root,
    f.message.root,
    f.notes.root,
    h("div", { class: "books-actions" }, [save]),
    s.spend({
      label: v.outline ? "Make the outline again" : "Make the outline",
      stage: "outline",
      key: "spend-outline",
      disabledWhy: v.brief ? null : "Save the brief first.",
      request: () => {
        if (s.isDirty("brief:")) throw new Error("save the brief first; the outline uses the saved words");
        return { stage: "outline" };
      },
    }),
  ]);
}

// --- outline ---

function outlineBlock(s: ProjectSession): HTMLElement {
  const v = s.view;
  const items: BookOutlineItem[] = v.outline ?? [];
  const current = (): BookOutlineItem[] => s.view.outline ?? [];
  const keyOf = (n: number, part: string): string => `outline:${n}:${part}`;
  /** The outline as typed now. */
  const typed = (): BookOutlineItem[] =>
    current().map((o) => {
      const q = (part: string): Draft | null =>
        document.querySelector<Draft>(`[data-draft="${keyOf(o.number, part)}"]`);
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
    return h("li", { class: "books-card" }, [
      title.root,
      summary.root,
      refs.root,
      h("div", { class: "books-actions" }, [up, down, del]),
    ]);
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
  const save = button(
    "Save the outline",
    () => void send(() => typed(), "Saving the outline…", "Saved the outline.", [save], "outline:"),
    { primary: true },
  );
  return block("Outline", [
    h(
      "p",
      { class: "hint" },
      "Each item becomes one page. Change the titles and summaries, add, remove or move items, then draft the pages.",
    ),
    h("ol", { class: "books-cards", "aria-label": "Outline" }, rows),
    h("div", { class: "books-actions" }, [save]),
    h("h5", {}, "Add an item"),
    af.title.root,
    af.summary.root,
    h("div", { class: "books-actions" }, [add]),
    s.spend({
      label: "Draft the pages",
      stage: "drafts",
      key: "spend-drafts",
      request: () => {
        if (s.isDirty("outline:")) throw new Error("save the outline first; the drafts follow the saved outline");
        return { stage: "drafts" };
      },
    }),
  ]);
}

// --- pages ---

function pagesBlock(s: ProjectSession): HTMLElement {
  const v = s.view;
  const labels = pageLabels(v.pages);
  const inOutline = new Set((v.outline ?? []).map((o) => o.number));
  const asList = (list: BookPageView[]) => list.map((p) => ({ number: p.number, ...wordsOf(p) }));
  const keyOf = (n: number, part: string): string => `page:${n}:${part}`;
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
    return block("Pages", [
      h("p", { class: "hint" }, "There are no pages yet. Upload a file, or make the outline and draft the pages."),
      addPageForm(s),
    ]);

  const cards = v.pages.map((p, i) => {
    const label = labels.get(p.number) ?? `Page ${p.number}`;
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
    const save = button(
      "Save the words",
      () => {
        title.setError(null);
        text.setError(null);
        const t = document.querySelector<Draft>(`[data-draft="${keyOf(p.number, "title")}"]`);
        const body = document.querySelector<Draft>(`[data-draft="${keyOf(p.number, "text")}"]`);
        const r = document.querySelector<Draft>(`[data-draft="${keyOf(p.number, "refs")}"]`);
        const q = document.querySelector<Draft>(`[data-draft="${keyOf(p.number, "questions")}"]`);
        const paragraphs = toParagraphs(body?.value ?? "");
        const qs = toLines(q?.value ?? "");
        // An uploaded page may have no heading, and a questions page has no paragraphs: both can be saved as they are.
        if (paragraphs.length === 0 && qs.length === 0 && p.number !== 0)
          return text.setError("Write at least one paragraph, or a question.");
        const words: BookPageWords = {
          title: (t?.value ?? p.title).trim(),
          text: paragraphs,
          references: toList(r?.value ?? ""),
          ...(qs.length ? { questions: qs } : {}),
        };
        void s.save(
          { working: `Saving ${label}…`, done: `Saved ${label}.`, saved: `page:${p.number}:`, buttons: [save] },
          (e) => adminApi.putPageWords(v.id, p.number, { ...words, expectedUpdatedAt: e }),
        );
      },
      { primary: true, ariaLabel: `Save the words of ${label}` },
    );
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
              `page:${p.number}:`,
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

    const note = textInput(`note:${p.number}:`, "", BOOK_NOTE_MAX);
    const noteField = field(`Note for redrafting ${label}`, note, "Optional. Tell the writer what to change.");
    const redraft = inOutline.has(p.number)
      ? h("div", { class: "books-redraft" }, [
          noteField.root,
          s.spend({
            label: `Redraft ${label}`,
            stage: "drafts",
            scope: { pages: [p.number], redo: true },
            used: `note:${p.number}:`,
            key: `redraft-${p.number}`,
            request: () => {
              if (s.isDirty(`page:${p.number}:`))
                throw new Error("save the words you typed first; a new draft replaces them");
              const n = note.value.trim();
              return { stage: "drafts", pages: [p.number], redo: true, ...(n ? { note: n } : {}) };
            },
          }),
        ])
      : false;
    return h("li", { class: "books-card" }, [
      h("h5", {}, label),
      p.approved ? badge("Approved", "success") : badge("Not approved", "warning"),
      title.root,
      text.root,
      refs.root,
      questions.root,
      actions,
      redraft,
    ]);
  });

  return block("Pages", [
    h("p", { class: "hint" }, "Changing the words of an approved page takes back its approval; nothing else changes."),
    h("ol", { class: "books-cards", "aria-label": "Pages" }, cards),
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
  return h("div", { class: "books-add" }, [
    h("h5", {}, "Add a page at the end"),
    f.title.root,
    f.text.root,
    h("div", { class: "books-actions" }, [add]),
  ]);
}

// --- Approve text ---

export function renderApprove(s: ProjectSession): HTMLElement {
  const v = s.view;
  const left = pagesLeft(v.pages);
  const labels = pageLabels(v.pages);
  const everyone = (approved: boolean): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(approved ? "[data-approve]" : "[data-unapprove]"));

  const approveAll = button(
    left === 1 ? "Approve the last page" : `Approve all ${left} remaining pages`,
    () => {
      void (async () => {
        approveAll.disabled = true;
        for (const p of v.pages.filter((x) => !x.approved)) {
          const label = labels.get(p.number) ?? `Page ${p.number}`;
          // Read the page again each time: every save returns the whole project.
          const now = s.view.pages.find((x) => x.number === p.number);
          if (!now || now.approved) continue;
          const ok = await s.save(
            { working: `Approving ${label}…`, done: `Approved ${label}.`, buttons: everyone(true) },
            (e) =>
              adminApi.putPageApproval(v.id, p.number, {
                approved: true,
                textHash: now.textHash,
                expectedUpdatedAt: e,
              }),
          );
          if (!ok) return;
        }
        s.say(approvalLine(pagesLeft(s.view.pages), s.view.pages.length));
      })();
    },
    { primary: true, disabled: left === 0 },
  );

  const previews = v.pages.map((p) => {
    const label = labels.get(p.number) ?? `Page ${p.number}`;
    const toggle = p.approved
      ? button(
          "Take back approval",
          () =>
            void s.save(
              {
                working: `Taking back approval of ${label}…`,
                done: `${label} needs approving again.`,
                buttons: [toggle],
              },
              (e) =>
                adminApi.putPageApproval(v.id, p.number, {
                  approved: false,
                  textHash: p.textHash,
                  expectedUpdatedAt: e,
                }),
            ),
          { ariaLabel: `Take back approval of ${label}` },
        )
      : button(
          "Approve",
          () =>
            void s.save({ working: `Approving ${label}…`, done: `Approved ${label}.`, buttons: [toggle] }, (e) =>
              adminApi.putPageApproval(v.id, p.number, { approved: true, textHash: p.textHash, expectedUpdatedAt: e }),
            ),
          { primary: true, ariaLabel: `Approve ${label}` },
        );
    toggle.dataset.key = `approve-${p.number}`;
    toggle.setAttribute(p.approved ? "data-unapprove" : "data-approve", "");
    return h("li", { class: "books-preview" }, [
      h("div", { class: "books-preview-head" }, [
        h("h4", {}, p.title ? `${label}: ${p.title}` : label),
        p.approved ? badge("Approved", "success") : badge("Not approved", "warning"),
      ]),
      ...p.text.map((t) => h("p", { class: "books-words" }, t)),
      p.references.length ? h("p", { class: "hint" }, `Passages: ${p.references.join(", ")}`) : false,
      p.questions?.length
        ? h("div", {}, [
            h("p", { class: "hint" }, "Questions"),
            h(
              "ul",
              {},
              p.questions.map((q) => h("li", {}, q)),
            ),
          ])
        : false,
      h("div", { class: "books-actions" }, [
        toggle,
        h(
          "a",
          { class: "adm-link", href: `#books/${encodeURIComponent(v.id)}/manuscript` },
          `Edit the words of ${label}`,
        ),
      ]),
    ]);
  });

  return h("section", {}, [
    h("h3", {}, "Approve text"),
    h(
      "p",
      { class: "hint" },
      "Read each page as readers will see it, then approve it. Pictures and characters can start when every page is approved.",
    ),
    h("p", { class: "hint" }, EDIT_APPROVED_NOTE),
    h("p", { class: "books-count", role: "status" }, approvalLine(left, v.pages.length)),
    left > 0 ? h("div", { class: "books-actions" }, [approveAll]) : false,
    h("ol", { class: "books-cards", "aria-label": "Pages to approve" }, previews),
    v.locked && canOpen(v.step, "setup")
      ? h("div", { class: "books-actions" }, [
          button("Next: Characters and scenes", () => s.go("setup"), { primary: true }),
        ])
      : h("p", { class: "hint" }, "Characters and scenes open when every page is approved."),
  ]);
}
