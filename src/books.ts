// Browser-side book resolver: which URLs and cache name belong to a book, and how a slow API is waited for.
import { BOOK_ID, DEFAULT_BOOK_ID } from "./create/api-types";

/** Every book, Hanukkah included, is read from here (anonymous GET routes of the API). */
const API_BOOKS_PREFIX = "/api/books/";
const PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;

export function isBookId(s: unknown): s is string {
  return typeof s === "string" && BOOK_ID.test(s);
}

function need(id: string): void {
  if (!isBookId(id)) throw new Error(`bad book id: ${id}`);
}

/** `base` is the URL prefix of the book's pictures (picture URLs are `base + page.image.file`). */
export function bookUrls(id: string): { id: string; base: string; bookJson: string } {
  need(id);
  const base = `${API_BOOKS_PREFIX}${id}/`;
  return { id, base, bookJson: `${base}book.json` };
}

/** One cache per book, named without the app version: pool pictures never change under a name (public/sw.js builds the same name). */
export function contentCacheName(id: string): string {
  need(id);
  return `book-${id}-content`;
}

/** The library's cover address, made from the book id and the picture name rules, whatever path the catalog record still holds. */
export function coverUrl(id: string, coverImage: string | undefined): string | null {
  const name = (coverImage ?? "").split("/").pop() ?? "";
  if (!isBookId(id) || !PICTURE_NAME.test(name)) return null;
  return `${bookUrls(id).base}images/${name}`;
}

/** The `book` query parameter: the default id when absent or empty, null when present and invalid. */
export function readBookParam(search: string): string | null {
  const v = new URLSearchParams(search).get("book");
  if (v === null || v === "") return DEFAULT_BOOK_ID;
  return BOOK_ID.test(v) ? v : null;
}

// ---------- waiting for the API (it scales to zero: waking takes about 50 s and the first request can fail with a 5xx) ----------
export const WAKING_AFTER_MS = 4000;
export const RETRY_MS = 5000;
export const GIVE_UP_MS = 120_000;
/** One try is cut off after this long: longer than an answer needs, short enough that a 50 s cold start still ends well inside the limit. */
export const TRY_TIMEOUT_MS = 20_000;
export const LOADING_LINE = "Loading…";
export const WAKING_LINE = "Waking up the library. This can take a minute.";
export type WaitState = "loading" | "waking";

/** Thrown when the API kept failing for two minutes; `status` is the last answer (0: no answer at all). */
export class LoadGaveUp extends Error {
  status: number;
  constructor(status: number) {
    super(`gave up after ${GIVE_UP_MS / 1000} s (last status ${status})`);
    this.name = "LoadGaveUp";
    this.status = status;
  }
}

/**
 * Like fetch, but a network error, 429 or 5xx is tried again 5 s later, for up to two minutes; any other answer
 * (a 404 too) is returned at once. `onState` hears "loading", and "waking" after 4 s or the first failure.
 */
export async function fetchRetrying(
  url: string,
  init?: RequestInit,
  onState?: (s: WaitState) => void,
): Promise<Response> {
  const started = Date.now();
  let waking = false;
  const wakeUp = (): void => {
    if (waking) return;
    waking = true;
    onState?.("waking");
  };
  onState?.("loading");
  const wake = setTimeout(wakeUp, WAKING_AFTER_MS);
  try {
    for (;;) {
      let status = 0;
      try {
        const res = await tryOnce(url, init);
        if (res.status !== 429 && res.status < 500) return res;
        status = res.status;
      } catch {
        status = 0;
      }
      wakeUp();
      if (Date.now() - started + RETRY_MS >= GIVE_UP_MS) throw new LoadGaveUp(status);
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  } finally {
    clearTimeout(wake);
  }
}

/** One fetch that is given up (and counts as a network error) when no answer arrives in TRY_TIMEOUT_MS. */
async function tryOnce(url: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cutoff = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error("no answer"));
    }, TRY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetch(url, { ...init, signal: ctrl.signal }), cutoff]);
  } finally {
    clearTimeout(timer);
  }
}
