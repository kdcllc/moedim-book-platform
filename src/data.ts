import { bookUrls } from "./books";
import { DEFAULT_BOOK_ID } from "./create/api-types";
import { parseReadSettings, type ReadAloudSettings } from "./readAloud";
import type { Book, GlossaryEntry, Page } from "./types";

export const BOOK_URL = "/book/book.json";

const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The `order` value of "?order=levi-2026", or null when it is missing or not a valid order id. */
export function orderIdFrom(search: string): string | null {
  const v = new URLSearchParams(search).get("order");
  return v !== null && ORDER_ID.test(v) ? v : null;
}

// Same pattern as SHARE_TOKEN in src/create/api-types.ts, duplicated so the reader bundle never pulls in wizard code.
const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

/** The `share` value of "?share=<token>", or null when it is missing or not a valid share token. */
export function shareTokenFrom(search: string): string | null {
  const v = new URLSearchParams(search).get("share");
  return v !== null && SHARE_TOKEN.test(v) ? v : null;
}

/** True in builds that include the family-book wizard (dev server, or VITE_CREATE=1). */
export const CREATE_AVAILABLE: boolean = import.meta.env.DEV || import.meta.env.VITE_CREATE === "1";

/** A shared book's file: always through the API, in every build. */
export function shareBookUrl(token: string): string {
  return `/api/share/${token}/book/book.json`;
}

/** A shared book's asset: `orders/<id>/<rest>` goes to `/api/share/<token>/book/<rest>`. */
export function shareAssetUrl(file: string, token: string): string {
  const path = file.replace(/^\//, "");
  const m = /^orders\/[^/]+\/(.+)$/.exec(path);
  return m ? `/api/share/${token}/book/${m[1]}` : "/" + path;
}

/** True on the dev-site production build only: order books are read through the API's book route. */
export const ORDERS_VIA_API: boolean = import.meta.env.VITE_CREATE === "1" && !import.meta.env.DEV;

/** The order book's file: through the API route when `viaApi`, else the static `/orders/<id>/book.json`. */
export function orderBookUrl(orderId: string, viaApi: boolean): string {
  return viaApi ? `/api/orders/${orderId}/book/book.json` : `/orders/${orderId}/book.json`;
}

/** A book file's URL; `orders/<id>/<rest>` goes through the API route when `viaApi`. */
export function orderAssetUrl(file: string, orderId: string | null, viaApi: boolean): string {
  const path = file.replace(/^\//, "");
  if (viaApi && orderId) {
    const prefix = `orders/${orderId}/`;
    if (path.startsWith(prefix)) return `/api/orders/${orderId}/book/${path.slice(prefix.length)}`;
  }
  return "/" + path;
}

/** The order opened by `loadBook`, so `assetUrl` can route its files. */
let openOrder: string | null = null;
/** The share token opened by `loadBook`, if any. */
let openShare: string | null = null;
/** URL prefix of the catalog book opened by `loadBook` ("/" for the foundation book and order books). */
let openBase = "/";

/** Where the book file lives: the foundation book, or the family order's book. */
export function bookUrlFor(orderId: string | null): string {
  return orderId ? orderBookUrl(orderId, ORDERS_VIA_API) : BOOK_URL;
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

/** A catalog book's file: book-relative names are resolved against the book's base ("/books/<id>/"). */
export function bookAssetUrl(file: string, base: string): string {
  return base + file.replace(/^\//, "");
}

export const assetUrl = (file: string): string =>
  openShare
    ? shareAssetUrl(file, openShare)
    : openBase !== "/"
      ? bookAssetUrl(file, openBase)
      : orderAssetUrl(file, openOrder, ORDERS_VIA_API);

/** Loads the foundation book, a family order's book, a catalog book (`bookId`, used only without order and share), or (when `shareToken` is given, which wins) a shared book. */
export async function loadBook(
  orderId: string | null = null,
  shareToken: string | null = null,
  bookId: string = DEFAULT_BOOK_ID,
): Promise<LoadedBook> {
  openShare = shareToken;
  openOrder = shareToken ? null : orderId;
  if (shareToken) orderId = null;
  const catalog = !shareToken && !orderId && bookId !== DEFAULT_BOOK_ID ? bookUrls(bookId) : null;
  openBase = catalog ? catalog.base : "/";
  const url = shareToken ? shareBookUrl(shareToken) : catalog ? catalog.bookJson : bookUrlFor(orderId);
  const res = await fetch(url, { cache: "no-cache" });
  // The token is never put into an error message.
  if (!res.ok)
    throw new BookLoadError(
      shareToken
        ? `shared book: ${res.status}`
        : orderId
          ? `family book ${orderId}: ${url}: ${res.status}`
          : `${url}: ${res.status}`,
      res.status,
    );
  let book: Book;
  try {
    book = (await res.json()) as Book;
  } catch (err) {
    if (shareToken) throw new Error("shared book: book.json is not valid JSON");
    if (catalog) throw new BookLoadError(`${url} is not valid JSON`, 404);
    if (!orderId) throw err;
    throw new Error(`family book ${orderId}: ${url} is not valid JSON`);
  }
  if (catalog && !(book && typeof book === "object" && Array.isArray(book.pages)))
    throw new BookLoadError(`${url} is not a book`, 404);
  const pages = [...book.pages].sort((a, b) => a.number - b.number);

  const glossary = new Map<string, GlossaryEntry>();
  for (const g of book.glossary ?? []) glossary.set(g.term.toLowerCase(), g);

  const files = new Set<string>([url]);
  for (const p of pages) {
    files.add(assetUrl(p.image.file));
    if (p.coloring) files.add(assetUrl(p.coloring.file));
  }
  return { book, pages, glossary, files: [...files] };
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
