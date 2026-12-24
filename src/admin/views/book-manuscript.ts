// The Manuscript step: one part on screen at a time, each with its own address (`#books/<id>/manuscript/<part>`).
// Part 1 is "Describe the book" or "Upload your file" (a link switches between the two), part 2 checks the outline
// (book-outline.ts) and part 3 reads and edits the pages (book-pages.ts). Contract: docs/family-book/book-engine.md.
import {
  BOOK_BRIEF_FIELD_MAX,
  BOOK_MAX_PAGES,
  BOOK_MIN_PAGES,
  MANUSCRIPT_TYPES,
  MAX_MANUSCRIPT_BYTES,
} from "../../create/api-types";
import { adminApi } from "../api";
import {
  canOpenPart,
  type ManuscriptPart,
  type ProjectSession,
  partLine,
  partNumber,
  partTitle,
} from "../book-checklist";
import { BOOK_IDEAS } from "../book-ideas";
import { button, type Child, field, h } from "../ui";
import { draft, LOCK_NOTE, pagesWords, textArea, textInput, wordPages } from "./book-fields";
import { syncPrimary } from "./book-frame";
import { renderOutline } from "./book-outline";
import { renderPages } from "./book-pages";
import { capNotice } from "./book-pictures";

export function renderManuscript(s: ProjectSession): HTMLElement {
  const v = s.view;
  const body: Child =
    s.part === "describe"
      ? describePart(s)
      : s.part === "upload"
        ? uploadPart(s)
        : s.part === "outline"
          ? renderOutline(s)
          : renderPages(s);
  return h("section", {}, [
    h("h3", {}, "Manuscript"),
    h("div", { class: "books-part" }, [
      partNav(s),
      h("h4", { class: "books-part-title", tabindex: "-1", "data-part-heading": "" }, partLine(s.part)),
      capNotice(s, `${v.pages.length} ${v.pages.length === 1 ? "page is" : "pages are"} in the book.`),
      body,
    ]),
  ]);
}

/** The three parts as a short list: reached ones are links, the others are plain words. */
function partNav(s: ProjectSession): HTMLElement {
  const shown = partNumber(s.part);
  const items: Array<[number, ManuscriptPart]> = [
    [1, s.part === "upload" ? "upload" : "describe"],
    [2, "outline"],
    [3, "pages"],
  ];
  return h("nav", { "aria-label": "Parts of the manuscript" }, [
    h(
      "ol",
      { class: "books-parts" },
      items.map(([n, p]) => {
        const label = [
          h("span", { class: "step-no" }, String(n)),
          " ",
          h("span", { class: "step-label" }, partTitle(p)),
        ];
        if (n === shown) return h("li", { "aria-current": "step" }, h("span", {}, label));
        if (!canOpenPart(s.view, p)) return h("li", { class: "locked" }, h("span", {}, label));
        return h("li", {}, h("a", { href: `#books/${encodeURIComponent(s.view.id)}/manuscript/${p}` }, label));
      }),
    ),
  ]);
}

const switchLink = (s: ProjectSession, to: ManuscriptPart, text: string): HTMLElement =>
  h("p", { class: "books-switch" }, [
    h("a", { class: "adm-link", href: `#books/${encodeURIComponent(s.view.id)}/manuscript/${to}` }, text),
  ]);

// --- part 1, upload ---

function uploadPart(s: ProjectSession): HTMLElement {
  const have = s.view.pages.length > 0;
  const input = h("input", {
    type: "file",
    accept: `.docx,.odt,${MANUSCRIPT_TYPES.join(",")}`,
  });
  const f = field(
    "Manuscript file (.docx or .odt)",
    input,
    `A Word or LibreOffice file, at most ${MAX_MANUSCRIPT_BYTES / 1024 / 1024} MB.`,
  );
  const send = (file: File, type: string, buttons: HTMLButtonElement[]) =>
    s
      .save({ working: "Uploading and reading the file…", done: "The file was read.", buttons }, (e) =>
        adminApi.putManuscript(s.view.id, file, type, e),
      )
      .then((ok) => {
        if (ok) s.goPart("pages", "The file was read. Here are its pages.");
      });
  const confirmBox = h("div", { class: "books-warn", role: "group", "aria-label": "Replace the pages?" });
  confirmBox.hidden = true;
  // One listener for every time the box is shown: Escape is "Keep my pages".
  let keepBox: HTMLButtonElement | null = null;
  confirmBox.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") keepBox?.click();
  });
  const go = button(
    "Upload the file",
    () => {
      f.setError(null);
      const file = input.files?.[0];
      const ext = file?.name.toLowerCase().match(/\.(docx|odt)$/)?.[1];
      if (!file || !ext) return f.setError("Choose a .docx or .odt file.");
      if (file.size > MAX_MANUSCRIPT_BYTES) return f.setError("The file is too big. The most is 5 MB.");
      const type = MANUSCRIPT_TYPES[ext === "docx" ? 0 : 1];
      if (!have) return void send(file, type, [go]);
      // The pages in the book are replaced: ask first, with the safe answer in focus.
      const keep = button("Keep my pages", () => {
        confirmBox.hidden = true;
        syncPrimary(root);
        go.focus();
      });
      keep.dataset.default = "";
      keepBox = keep;
      const yes = button("Yes, replace the pages", () => void send(file, type, [yes, keep, go]), { primary: true });
      confirmBox.replaceChildren(
        h("p", {}, `This replaces all ${pagesWords(s.view.pages)} with the pages of ${file.name}. Replace them?`),
        h("div", { class: "books-actions" }, [yes, keep]),
      );
      confirmBox.hidden = false;
      syncPrimary(root);
      keep.focus();
    },
    { primary: true },
  );
  const root = h("div", {}, [
    h("p", {}, "The pages in your file become the pages of the book. You can edit every page afterwards."),
    have
      ? h(
          "p",
          { class: "books-warn" },
          `The book has ${pagesWords(s.view.pages)}. Uploading a file replaces all of them, and their approval.`,
        )
      : false,
    f.root,
    h("div", { class: "books-actions" }, [go]),
    confirmBox,
    have
      ? h("p", { class: "books-switch" }, [
          h(
            "a",
            { class: "adm-link", href: `#books/${encodeURIComponent(s.view.id)}/manuscript/pages` },
            "Keep the pages I have and read them",
          ),
        ])
      : false,
    switchLink(s, "describe", "I do not have a file. Help me write the story instead."),
  ]);
  return root;
}

// --- part 1, describe ---

function describePart(s: ProjectSession): HTMLElement {
  const v = s.view;
  const b = v.brief;
  const topic = textArea("brief:topic", b?.topic ?? "", BOOK_BRIEF_FIELD_MAX, 3);
  const passages = textInput("brief:passages", b?.passages ?? "", BOOK_BRIEF_FIELD_MAX);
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
    topic: field(
      "What the book is about",
      topic,
      "A few sentences. For example: a family walks home on a dark night, and a small light helps them find the way.",
    ),
    passages: field("Passages to follow", passages, "Optional. For example Daniel 3 or Esther 4."),
    ages: field("Ages", ages),
    count: field("Number of pages", count, `From ${BOOK_MIN_PAGES} to ${BOOK_MAX_PAGES}, the cover included.`),
    message: field("Key message", message),
    notes: field("Notes for the writer", notes, "Anything the drafts should keep in mind."),
  };

  // An idea fills fields that are still empty and never overwrites words that were typed.
  const ideas = BOOK_IDEAS.map((idea) =>
    button(
      idea.name,
      () => {
        if (!topic.value.trim()) topic.value = idea.topic;
        if (!passages.value.trim()) passages.value = idea.passages;
        topic.focus();
      },
      { ariaLabel: `Start from the idea ${idea.name}` },
    ),
  );
  ideas.push(button("My own idea", () => topic.focus()));

  const saveBrief = (): Promise<boolean> | null => {
    for (const x of Object.values(f)) x.setError(null);
    const n = Number(count.value);
    const bad = (x: keyof typeof f, text: string): null => {
      f[x].setError(text);
      (x === "topic" ? topic : count).focus();
      return null;
    };
    if (!topic.value.trim()) return bad("topic", "Say what the book is about.");
    if (!Number.isInteger(n) || n < BOOK_MIN_PAGES || n > BOOK_MAX_PAGES)
      return bad("count", `Enter a whole number from ${BOOK_MIN_PAGES} to ${BOOK_MAX_PAGES}.`);
    return s.save({ working: "Saving the brief…", done: "Saved the brief.", saved: "brief:", buttons: [later] }, (e) =>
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
  };
  const later = button("Save for later", () => void saveBrief());

  const more = h("details", { class: "books-details" }, [
    h("summary", {}, "More options"),
    f.message.root,
    f.notes.root,
  ]);
  if (b?.keyMessage || b?.notes) more.open = true;

  const outlineButton = s.spend({
    label: v.outline ? "Write a new outline" : "Write the outline",
    stage: "outline",
    key: "spend-outline",
    before: async () => {
      if (!s.isDirty("brief:") && v.brief) return true;
      const saving = saveBrief();
      return saving ? await saving : false;
    },
    request: () => ({ stage: "outline" }),
  });

  return h("div", {}, [
    h("div", { class: "books-ideas", role: "group", "aria-label": "Start from an idea" }, [
      h("p", { class: "books-ideas-title" }, "Start from an idea"),
      h("div", { class: "books-actions" }, ideas),
    ]),
    f.topic.root,
    f.passages.root,
    f.ages.root,
    f.count.root,
    more,
    v.outline ? h("p", { class: "hint" }, "A new outline replaces the outline you have now.") : false,
    wordPages(v).length > 0
      ? h("p", { class: "books-warn" }, [
          `The book already has ${wordPages(v).length} ${wordPages(v).length === 1 ? "page" : "pages"} with words. A new outline does not change them: it only changes the list in the next part. There you can choose to write those pages again from the new outline, which replaces their words and takes back their approval.`,
          v.locked ? ` ${LOCK_NOTE}` : "",
        ])
      : false,
    outlineButton,
    h("div", { class: "books-actions" }, [later]),
    switchLink(s, "upload", "I already have the story in a file. Upload it instead."),
  ]);
}
