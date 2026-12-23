// Small field builders shared by the Manuscript parts and Approve text. Every field that holds typed words carries
// `data-draft`, which is how the project frame knows about unsaved words (see book-project.ts).
import type { BookPageView, BookPageWords } from "../../create/api-types";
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
