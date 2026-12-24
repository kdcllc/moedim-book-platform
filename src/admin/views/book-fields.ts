// Small field builders shared by the Manuscript parts and Approve text. Every field that holds typed words carries
// `data-draft`, which is how the project frame knows about unsaved words (see book-project.ts).
import type { BookPageView, BookPageWords, BookProjectView } from "../../create/api-types";
import { h } from "../ui";

export type Draft = HTMLInputElement | HTMLTextAreaElement;

export function draft<T extends Draft>(el: T, key: string): T {
  el.dataset.draft = key;
  return el;
}

export const textInput = (key: string, value: string, max: number): HTMLInputElement =>
  draft(h("input", { type: "text", value, maxlength: String(max) }), key);

export const textArea = (key: string, value: string, max: number, rows = 4): HTMLTextAreaElement =>
  draft(h("textarea", { rows: String(rows), maxlength: String(max) }, value), key);

export const wordsOf = (p: BookPageView): BookPageWords => ({
  title: p.title,
  text: p.text,
  references: p.references,
  ...(p.questions?.length ? { questions: p.questions } : {}),
});

/** The typed field with this `data-draft` key, if it is on screen. */
export const typedField = (key: string): Draft | null => document.querySelector<Draft>(`[data-draft="${key}"]`);

/** "3 pages (2 approved)": what a change of the pages touches. */
export const pagesWords = (pages: BookPageView[]): string => {
  const approved = pages.filter((p) => p.approved).length;
  return `${pages.length} ${pages.length === 1 ? "page" : "pages"} (${approved} approved)`;
};

/** The story pages (not the cover) that already have words. */
export const wordPages = (v: Pick<BookProjectView, "pages">): BookPageView[] =>
  v.pages.filter((p) => p.number !== 0 && (p.text.length > 0 || (p.questions?.length ?? 0) > 0));

/** Said wherever rewriting the words of pages is on offer: what it replaces, and the lock. */
export const REWRITE_NOTE =
  "Rewriting replaces the words of the pages it rewrites and takes back their approval. Their pictures stay, marked as made for the older words.";
export const LOCK_NOTE =
  "The text is locked now, because every page is approved. Rewriting unlocks it: you approve the pages again on the Approve text step.";
