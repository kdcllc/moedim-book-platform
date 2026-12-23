// The public book routes below /api/books: anonymous, GET only, answered before the sign-in check.
// Only exact paths reach the store, and only under pool/images, pool/coloring and v/. Contract: docs/family-book/book-engine.md.
import { createHash } from "node:crypto";
import type { CatalogRecord, CoreRequest, CoreResponse, Stores } from "../ports.js";
import { errorResponse } from "./http.js";

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const PICTURE = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png" };
const IMMUTABLE = "public, max-age=31536000, immutable";

const miss = () => errorResponse(404, "not found");
const versionParts = (v: string) => v.split(".").map(Number);

function newest(versions: string[]): string | null {
  let best: string | null = null;
  for (const v of versions) {
    if (!VERSION.test(v)) continue;
    if (best === null) best = v;
    else {
      const a = versionParts(v);
      const b = versionParts(best);
      for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
          if (a[i] > b[i]) best = v;
          break;
        }
      }
    }
  }
  return best;
}

/** The stored version a catalog entry points at: its own `version`, or (a static record without that file) the newest stored one. */
export async function currentVersion(stores: Stores, entry: CatalogRecord): Promise<string | null> {
  if (VERSION.test(entry.version) && (await stores.files.get("books", entry.id, `v/${entry.version}/book.json`)))
    return entry.version;
  if (entry.bundle.kind !== "static") return VERSION.test(entry.version) ? entry.version : null;
  const listed = await stores.files.list("books", entry.id, "v/");
  return newest(listed.map((f) => f.path.split("/")[1] ?? ""));
}

/** Answers a request below /api/books/, or a plain 404. Never throws for a bad path. */
export async function serveBook(stores: Stores, req: CoreRequest): Promise<CoreResponse> {
  if (req.method.toUpperCase() !== "GET") return miss();
  // The raw path is matched as is: an encoded slash or dot never decodes into a path.
  const seg = req.path.slice("/api/books/".length).split("/");
  const id = seg[0];
  if (!ID.test(id)) return miss();
  const entry: CatalogRecord | null = await stores.catalog.get(id);
  if (!entry || entry.status === "draft") return miss();
  const read = async (p: string) => (await stores.files.get("books", id, p))?.bytes ?? null;

  if (seg.length === 2 && seg[1] === "book.json") {
    if (entry.status !== "published") return miss();
    const version = await currentVersion(stores, entry);
    const bytes = version && VERSION.test(version) ? await read(`v/${version}/book.json`) : null;
    if (!bytes) return miss();
    const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
    const base = { "x-content-type-options": "nosniff", "cache-control": "no-cache", etag };
    if (req.headers["if-none-match"] === etag) return { status: 304, headers: base, body: null };
    return { status: 200, headers: { ...base, "content-type": "application/json; charset=utf-8" }, body: bytes };
  }
  if (seg.length === 4 && seg[1] === "v" && VERSION.test(seg[2]) && seg[3] === "book.json") {
    const bytes = await read(`v/${seg[2]}/book.json`);
    if (!bytes) return miss();
    return {
      status: 200,
      headers: {
        "x-content-type-options": "nosniff",
        "cache-control": IMMUTABLE,
        "content-type": "application/json; charset=utf-8",
      },
      body: bytes,
    };
  }
  if (seg.length === 3 && (seg[1] === "images" || seg[1] === "coloring") && PICTURE.test(seg[2])) {
    const bytes = await read(`pool/${seg[1]}/${seg[2]}`);
    if (!bytes) return miss();
    return {
      status: 200,
      headers: {
        "x-content-type-options": "nosniff",
        "cache-control": IMMUTABLE,
        "content-type": TYPES[seg[2].slice(seg[2].lastIndexOf(".") + 1)],
      },
      body: bytes,
    };
  }
  return miss();
}

const decoder = new TextDecoder();

async function readStoredBook(stores: Stores, id: string, version: string): Promise<unknown | null> {
  if (!ID.test(id) || !VERSION.test(version)) return null;
  const hit = await stores.files.get("books", id, `v/${version}/book.json`);
  if (!hit) return null;
  try {
    return JSON.parse(decoder.decode(hit.bytes));
  } catch {
    return null;
  }
}

/**
 * The stored base book of an order (rule 9). A pinned `baseBookVersion` is read as is. Without one the order's own
 * `foundationVersion` is used when that version is stored, else the current version of the catalog entry. Null when
 * no usable book is stored.
 */
export async function loadBaseBook(
  stores: Stores,
  order: { id: string; baseBook?: string; baseBookVersion?: string },
  defaultId: string,
): Promise<{ id: string; version: string; book: unknown } | null> {
  const id = order.baseBook ?? defaultId;
  const read = (v: string) => readStoredBook(stores, id, v);
  if (order.baseBookVersion !== undefined) {
    const book = await read(order.baseBookVersion);
    return book === null ? null : { id, version: order.baseBookVersion, book };
  }
  const own = await stores.files.get("orders", order.id, "book.json");
  if (own) {
    try {
      const pz = (JSON.parse(decoder.decode(own.bytes)) as { personalization?: { foundationVersion?: unknown } })
        .personalization;
      const v = pz?.foundationVersion;
      if (typeof v === "string") {
        const book = await read(v);
        if (book !== null) return { id, version: v, book };
      }
    } catch {
      /* an unreadable order book: use the current version */
    }
  }
  const entry = await stores.catalog.get(id);
  const version = entry ? await currentVersion(stores, entry) : null;
  const book = version ? await read(version) : null;
  return version && book !== null ? { id, version, book } : null;
}
