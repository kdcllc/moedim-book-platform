import { bookUrls, fetchRetrying, isBookId, LoadGaveUp, namesBook, readBookParam, type WaitState } from "./books";
import { BOOK_PREVIEW_PARAM, bookPreviewBase, DEFAULT_BOOK_ID } from "./create/api-types";
import { parseReadSettings, type ReadAloudSettings } from "./readAloud";
import type { Book, GlossaryEntry, Page } from "./types";

const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The `order` value of "?order=levi-2026", or null when it is missing or not a valid order id. */
export function orderIdFrom(search: string): string | null {
  const v = new URLSearchParams(search).get("order");
  return v !== null && ORDER_ID.test(v) ? v : null;
}

// The share token pattern, kept here so the reader bundle never pulls in wizard code.
const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

/** The `share` value of "?share=<token>", or null when it is missing or not a valid share token. */
export function shareTokenFrom(search: string): string | null {
  const v = new URLSearchParams(search).get("share");
  return v !== null && SHARE_TOKEN.test(v) ? v : null;
}

/** The book of a draft preview ("/?preview=<id>", admins only), or null when it is missing or not a valid book id. */
export function previewIdFrom(search: string): string | null {
  const v = new URLSearchParams(search).get(BOOK_PREVIEW_PARAM);
  return isBookId(v) ? v : null;
}

/** A draft preview's picture: `images/<name>` or `coloring/<name>` through the admin file route; "" (nothing to fetch) for anything else. */
export function previewAssetUrl(file: string, id: string): string {
  const m = /^\/?(images|coloring)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(file);
  return m ? `/api/admin/projects/${id}/files/${m[1]}/${m[2]}` : "";
}

/**
 * What the address asks the reader to open, and how that book is treated. A preview wins over "share", "order" and
 * "book"; "share" wins over "order"; "book" is ignored when "share" or "order" is present. A preview, a shared and a
 * family book are private: not indexed, never saved offline, no search tags.
 */
export function readerPlan(search: string, bareBook: string = DEFAULT_BOOK_ID) {
  const previewId = previewIdFrom(search);
  const params = new URLSearchParams(search);
  const shareToken = previewId ? null : shareTokenFrom(search);
  const orderId = previewId || shareToken ? null : orderIdFrom(search);
  const hasSource = !previewId && (params.has("share") || params.has("order"));
  /** null: the "book" id is not valid. */
  const bookId: string | null =
    previewId || hasSource ? DEFAULT_BOOK_ID : namesBook(search) ? readBookParam(search) : bareBook;
  const isPrivate = Boolean(previewId || shareToken || orderId);
  return {
    previewId,
    shareToken,
    orderId,
    hasSource,
    bookId,
    isPrivate,
    /** A "?share=" value that is not a valid token is still a share attempt. */
    badShare: !previewId && !shareToken && params.has("share"),
    noindex: hasSource || previewId !== null,
    /** The reading-position key part (see `pageKey`); the share token itself is never used as a storage key. */
    positionKey: previewId
      ? `preview-${previewId}`
      : shareToken
        ? `share-${shareToken.slice(0, 12)}`
        : (orderId ?? catalogKey(bookId ?? DEFAULT_BOOK_ID)),
    offline: !isPrivate,
    searchTags: !isPrivate && bookId !== null,
    makeLink: !isPrivate,
  };
}

/** A draft that has no pages yet: there is nothing to show in the reader. */
export function emptyDraft(previewId: string | null, pages: readonly unknown[]): boolean {
  return previewId !== null && pages.length === 0;
}

/** The preview book refused the visitor: not signed in (401), or not an admin (404). */
export function previewRefused(previewId: string | null, status: number): boolean {
  return previewId !== null && (status === 401 || status === 404);
}

/** True in builds that include the family-book wizard (dev server, or VITE_CREATE=1). */
export const CREATE_AVAILABLE: boolean = import.meta.env.DEV || import.meta.env.VITE_CREATE === "1";

/**
 * True when the address opens the home page (waiting list, then the books) instead of the reader: only in builds with
 * the wizard, with none of the reader's query links and no "#p=" page in the hash.
 */
export function isHome(search: string, hash: string, createAvailable: boolean = CREATE_AVAILABLE): boolean {
  if (!createAvailable) return false;
  const query = new URLSearchParams(search);
  if (["book", "order", "share", "preview"].some((key) => query.has(key))) return false;
  return !new URLSearchParams(hash.replace(/^#/, "")).has("p");
}

/** A shared book's file: always through the API, in every build. */
export function shareBookUrl(token: string): string {
  return `/api/share/${token}/book/book.json`;
}

/** A picture the family book takes from its base book (`images/<name>`, `coloring/<name>`): the base book's pool, through the API. */
function basePictureUrl(path: string, baseBook: string): string | null {
  return /^(images|coloring)\//.test(path) ? bookAssetUrl(path, bookUrls(baseBook).base) : null;
}

/** A shared book's asset: `orders/<id>/<rest>` goes to `/api/share/<token>/book/<rest>`; base pictures to `/api/books/<baseBook>/`. */
export function shareAssetUrl(file: string, token: string, baseBook: string = DEFAULT_BOOK_ID): string {
  const path = file.replace(/^\//, "");
  const m = /^orders\/[^/]+\/(.+)$/.exec(path);
  return m ? `/api/share/${token}/book/${m[1]}` : (basePictureUrl(path, baseBook) ?? "/" + path);
}

/** True on the dev-site production build only: order books are read through the API's book route. */
export const ORDERS_VIA_API: boolean = import.meta.env.VITE_CREATE === "1" && !import.meta.env.DEV;

/** The order book's file: through the API route when `viaApi`, else the static `/orders/<id>/book.json`. */
export function orderBookUrl(orderId: string, viaApi: boolean): string {
  return viaApi ? `/api/orders/${orderId}/book/book.json` : `/orders/${orderId}/book.json`;
}

/** A book file's URL; `orders/<id>/<rest>` goes through the API route when `viaApi`; base pictures come from `/api/books/<baseBook>/`. */
export function orderAssetUrl(
  file: string,
  orderId: string | null,
  viaApi: boolean,
  baseBook: string = DEFAULT_BOOK_ID,
): string {
  const path = file.replace(/^\//, "");
  if (viaApi && orderId) {
    const prefix = `orders/${orderId}/`;
    if (path.startsWith(prefix)) return `/api/orders/${orderId}/book/${path.slice(prefix.length)}`;
  }
  return basePictureUrl(path, baseBook) ?? "/" + path;
}

/** The order opened by `loadBook`, so `assetUrl` can route its files. */
let openOrder: string | null = null;
/** The share token opened by `loadBook`, if any. */
let openShare: string | null = null;
/** The draft preview opened by `loadBook`, if any. */
let openPreview: string | null = null;
/** URL prefix of the stored book opened by `loadBook` (`/api/books/<id>/`). */
let openBase = bookUrls(DEFAULT_BOOK_ID).base;
/** The book whose pictures an open order or share book takes (its `personalization.baseBook`, else Hanukkah). */
let openBaseBook: string = DEFAULT_BOOK_ID;

/** Where the book file lives: the foundation book (from the API like every book), or the family order's book. */
export function bookUrlFor(orderId: string | null): string {
  return orderId ? orderBookUrl(orderId, ORDERS_VIA_API) : bookUrls(DEFAULT_BOOK_ID).bookJson;
}

/** A failed book request; `status` tells 401 (sign in) and 404 (missing) apart. */
export class BookLoadError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "BookLoadError";
    this.status = status;
  }
}

export interface LoadedBook {
  book: Book;
  pages: Page[];
  glossary: Map<string, GlossaryEntry>;
  /** Every file the book needs, for "save for offline". */
  files: string[];
}

/** A stored book's file: book-relative names are resolved against the book's base ("/api/books/<id>/"). */
export function bookAssetUrl(file: string, base: string): string {
  return base + file.replace(/^\//, "");
}

export const assetUrl = (file: string): string =>
  openPreview
    ? previewAssetUrl(file, openPreview)
    : openShare
      ? shareAssetUrl(file, openShare, openBaseBook)
      : openOrder
        ? orderAssetUrl(file, openOrder, ORDERS_VIA_API, openBaseBook)
        : bookAssetUrl(file, openBase);

/** The address of every picture and coloring page of `book`, for the book that is open. */
export function pictureUrls(book: Book): string[] {
  const urls = new Set<string>();
  for (const p of book.pages) {
    // A draft page may have no picture yet (`image.file` "").
    if (p.image.file) urls.add(assetUrl(p.image.file));
    if (p.coloring) urls.add(assetUrl(p.coloring.file));
  }
  return [...urls];
}

/** Loads a stored book (`bookId`, used only without order and share; Hanukkah by default), a family order's book, or (when `shareToken` is given, which wins) a shared book; `previewId` (a draft) wins over all of them. A slow or failing API is waited for (`onState`). */
export async function loadBook(
  orderId: string | null = null,
  shareToken: string | null = null,
  bookId: string = DEFAULT_BOOK_ID,
  onState?: (s: WaitState) => void,
  previewId: string | null = null,
): Promise<LoadedBook> {
  openPreview = previewId;
  if (previewId) {
    shareToken = null;
    orderId = null;
  }
  openShare = shareToken;
  openOrder = shareToken ? null : orderId;
  if (shareToken) orderId = null;
  const stored = !shareToken && !orderId ? bookUrls(bookId) : null;
  openBase = stored ? stored.base : bookUrls(DEFAULT_BOOK_ID).base;
  openBaseBook = stored ? bookId : DEFAULT_BOOK_ID;
  const url = previewId
    ? `${bookPreviewBase(previewId)}book.json`
    : shareToken
      ? shareBookUrl(shareToken)
      : stored
        ? stored.bookJson
        : bookUrlFor(orderId);
  // The token is never put into an error message.
  const failure = (status: number): BookLoadError =>
    new BookLoadError(
      shareToken
        ? `shared book: ${status}`
        : orderId
          ? `family book ${orderId}: ${url}: ${status}`
          : `${url}: ${status}`,
      status,
    );
  let res: Response;
  try {
    // A stored book is read with the default cache mode: the service worker opens a saved copy at once. Family books are private and always fresh.
    res = await fetchRetrying(url, stored && !previewId ? undefined : { cache: "no-cache" }, onState);
  } catch (err) {
    throw err instanceof LoadGaveUp ? failure(err.status) : err;
  }
  if (!res.ok) throw failure(res.status);
  let book: Book;
  try {
    book = (await res.json()) as Book;
  } catch (err) {
    // A preview that answers with something else than a book is not a refusal (only a real 401 or 404 is).
    if (previewId) throw new Error(`${url} is not valid JSON`, { cause: err });
    if (shareToken) throw new Error("shared book: book.json is not valid JSON");
    if (stored) throw new BookLoadError(`${url} is not valid JSON`, 404);
    throw new Error(`family book ${orderId}: ${url} is not valid JSON`, { cause: err });
  }
  if (stored && !(book && typeof book === "object" && Array.isArray(book.pages)))
    throw previewId ? new Error(`${url} is not a book`) : new BookLoadError(`${url} is not a book`, 404);
  const pages = [...book.pages].sort((a, b) => a.number - b.number);
  if (!stored) {
    const base = book.personalization?.baseBook;
    openBaseBook = isBookId(base) ? base : DEFAULT_BOOK_ID;
  }

  const glossary = new Map<string, GlossaryEntry>();
  for (const g of book.glossary ?? []) glossary.set(g.term.toLowerCase(), g);

  return { book, pages, glossary, files: [url, ...pictureUrls(book)] };
}

// ---------- small, safe storage (localStorage can be missing or blocked) ----------
const KEY_PAGE = "maccabees.page";
const KEY_READ = "maccabees.readAloud";
const KEY_SAVED = "maccabees.offlineSaved";

/** The reading position is kept per order; the foundation book keeps the old key. */
export const pageKey = (orderId: string | null): string => (orderId ? `${KEY_PAGE}.${orderId}` : KEY_PAGE);

/** Storage key part for a catalog book (null for the foundation book). A dot cannot occur in an order id, so the keys never collide. */
export const catalogKey = (bookId: string): string | null => (bookId === DEFAULT_BOOK_ID ? null : `book.${bookId}`);

/** The saved-for-offline marker: the foundation book keeps the old key. */
const savedKey = (bookId: string): string => (bookId === DEFAULT_BOOK_ID ? KEY_SAVED : `${KEY_SAVED}.${bookId}`);

export const store = {
  getPage(orderId: string | null = null): number | null {
    try {
      const v = parseInt(localStorage.getItem(pageKey(orderId)) ?? "", 10);
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  },
  setPage(n: number, orderId: string | null = null): void {
    try {
      localStorage.setItem(pageKey(orderId), String(n));
    } catch {
      /* ignore */
    }
  },
  getReadSettings(): ReadAloudSettings {
    try {
      return parseReadSettings(localStorage.getItem(KEY_READ));
    } catch {
      return parseReadSettings(null);
    }
  },
  setReadSettings(s: ReadAloudSettings): void {
    try {
      localStorage.setItem(KEY_READ, JSON.stringify(s));
    } catch {
      /* ignore */
    }
  },
  /** The version that was saved for offline reading, or null when the book was never saved. */
  getSavedVersion(bookId: string = DEFAULT_BOOK_ID): string | null {
    try {
      return localStorage.getItem(savedKey(bookId)) || null;
    } catch {
      return null;
    }
  },
  setSavedVersion(v: string, bookId: string = DEFAULT_BOOK_ID): void {
    try {
      localStorage.setItem(savedKey(bookId), v);
    } catch {
      /* ignore */
    }
  },
};

/** True when the book was saved offline for an older version and should be saved again. */
export function needsResave(saved: string | null, current: string): boolean {
  return saved !== null && saved !== current;
}

/** Reads "#p=12" from the address bar. */
export function readHash(): number | null {
  const p = parseInt(new URLSearchParams(location.hash.replace(/^#/, "")).get("p") ?? "", 10);
  return Number.isFinite(p) ? p : null;
}

/** True for "#p=dedication" (only meaningful in a book that has a dedication page). */
export function hashIsDedication(): boolean {
  return new URLSearchParams(location.hash.replace(/^#/, "")).get("p") === "dedication";
}

/** Keeps the address's query ("?order=...") because only the hash is replaced. */
export function writeHash(page: number | "dedication"): void {
  history.replaceState(null, "", `#p=${page}`);
}
