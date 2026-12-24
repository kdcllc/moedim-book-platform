// The anonymous /api/site routes: the sitemap, one page per published book and the pages' style sheet.
// Each page costs one catalog read and one book read. Contract: docs/family-book/ux-api.md, "Site pages".
import { createHash } from "node:crypto";
import type { CatalogRecord, CoreRequest, CoreResponse, Stores } from "../ports.js";
import { currentVersion } from "./book-serve.js";
import { PAGE_HEADERS, renderBookPage, renderNotFound, renderSitemap, SITE_CSS } from "./site-render.js";

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const CACHE = "public, max-age=300, stale-while-revalidate=3600";
const decoder = new TextDecoder();

/** Duplicate of the cache and header rules of book-serve.ts: a strong ETag over the body, 304 on a match. */
function answer(
  req: CoreRequest,
  status: number,
  type: string,
  body: string,
  headers: Record<string, string> = {},
): CoreResponse {
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
  const base = { "x-content-type-options": "nosniff", "cache-control": CACHE, etag, ...headers };
  if (status === 200 && req.headers["if-none-match"] === etag) return { status: 304, headers: base, body: null };
  const head = req.method.toUpperCase() === "HEAD";
  return { status, headers: { ...base, "content-type": type }, body: head ? null : body };
}

/** The answer to a book named by the x-ms-original-url header: one upstream address stands for every book, so no shared cache may keep it. */
const viaHeader = (req: CoreRequest): boolean => !/^\/api\/site\/books\/[^/]+$/.test(req.path.replace(/\/+$/, ""));
const VARY = { vary: "X-MS-Original-URL" };

const notFound = (req: CoreRequest, byHeader = false): CoreResponse =>
  answer(req, 404, PAGE_HEADERS["content-type"], renderNotFound(), {
    ...PAGE_HEADERS,
    "x-robots-tag": "noindex",
    "cache-control": byHeader ? "private, max-age=60" : "public, max-age=60",
    ...(byHeader ? VARY : {}),
  });

/** The book id a request names: from /api/site/books/<id>, else from the path of the original address (x-ms-original-url, untrusted). */
function bookIdOf(req: CoreRequest): string | null {
  const direct = /^\/api\/site\/books\/([^/]+)$/.exec(req.path.replace(/\/+$/, ""));
  let candidate = direct ? direct[1] : null;
  if (candidate === null) {
    const original = req.headers["x-ms-original-url"];
    if (typeof original !== "string" || original.length > 2000) return null;
    try {
      candidate = /^\/books\/([^/]+)\/?$/.exec(new URL(original, "http://site.invalid").pathname)?.[1] ?? null;
    } catch {
      return null;
    }
  }
  return candidate !== null && ID.test(candidate) ? candidate : null;
}

/** The public address from SITE_URL: its origin when it is an http(s) address, else null (never a guess from the request). */
function siteOf(env: Record<string, string | undefined>): string | null {
  const v = (env.SITE_URL ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

async function readBook(stores: Stores, entry: CatalogRecord): Promise<unknown | null> {
  let hit = VERSION.test(entry.version)
    ? await stores.files.get("books", entry.id, `v/${entry.version}/book.json`)
    : null;
  if (!hit) {
    const v = await currentVersion(stores, entry);
    hit = v && VERSION.test(v) ? await stores.files.get("books", entry.id, `v/${v}/book.json`) : null;
  }
  if (!hit) return null;
  try {
    return JSON.parse(decoder.decode(hit.bytes));
  } catch {
    return null;
  }
}

/** Answers a request below /api/site/. A bad path, an unknown, draft or hidden book and a missing SITE_URL are all a plain 404. */
export async function serveSite(
  stores: Stores,
  req: CoreRequest,
  env: Record<string, string | undefined>,
): Promise<CoreResponse> {
  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return notFound(req);
  const path = req.path.replace(/\/+$/, "");
  if (path === "/api/site/style.css") return answer(req, 200, "text/css; charset=utf-8", SITE_CSS);
  const site = siteOf(env);
  if (!site) return notFound(req);
  if (path === "/api/site/sitemap.xml") {
    const list = ((await stores.catalog.list()) ?? [])
      .filter((b) => b.status === "published" && ID.test(b.id))
      .sort((a, b) => a.sortOrder - b.sortOrder || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
    return answer(req, 200, "application/xml; charset=utf-8", renderSitemap(site, list));
  }
  if (path === "/api/site/books" || path.startsWith("/api/site/books/")) {
    const id = bookIdOf(req);
    const byHeader = viaHeader(req);
    const entry = id ? await stores.catalog.get(id) : null;
    if (entry?.status !== "published") return notFound(req, byHeader);
    const book = await readBook(stores, entry);
    if (book === null) return notFound(req, byHeader);
    const extra = byHeader ? { ...PAGE_HEADERS, ...VARY, "cache-control": "private, max-age=300" } : PAGE_HEADERS;
    return answer(req, 200, PAGE_HEADERS["content-type"], renderBookPage(site, entry, book), extra);
  }
  return notFound(req);
}
