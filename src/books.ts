// Browser-side book resolver: which URLs and cache name belong to a catalog book.
import { BOOK_ID, BOOKS_URL_PREFIX, DEFAULT_BOOK_ID, DEFAULT_BOOK_JSON } from "./create/api-types";

export function isBookId(s: unknown): s is string {
  return typeof s === "string" && BOOK_ID.test(s);
}

function need(id: string): void {
  if (!isBookId(id)) throw new Error(`bad book id: ${id}`);
}

/** `base` is the URL prefix of the book's pictures (picture URLs are `base + page.image.file`). */
export function bookUrls(id: string): { id: string; base: string; bookJson: string } {
  need(id);
  if (id === DEFAULT_BOOK_ID) return { id, base: "/", bookJson: DEFAULT_BOOK_JSON };
  const base = `${BOOKS_URL_PREFIX}${id}/`;
  return { id, base, bookJson: `${base}book.json` };
}

export function contentCacheName(id: string, version: string): string {
  need(id);
  return id === DEFAULT_BOOK_ID ? `maccabees-content-${version}` : `book-${id}-content-${version}`;
}

/** The `book` query parameter: the default id when absent or empty, null when present and invalid. */
export function readBookParam(search: string): string | null {
  const v = new URLSearchParams(search).get("book");
  if (v === null || v === "") return DEFAULT_BOOK_ID;
  return BOOK_ID.test(v) ? v : null;
}
