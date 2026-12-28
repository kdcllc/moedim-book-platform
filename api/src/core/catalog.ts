// The book catalog rules: the public list, the admin list and writes, and the check an
// order's base book passes. SDK-free; the store is a port. Contract: docs/family-book/ux-api.md, "Catalog".
import type {
  AdminCatalogInput,
  AdminCatalogListView,
  BookFamilyReadiness,
  CatalogEntryView,
  CatalogListView,
} from "../../../src/create/api-types.js";
import { DEFAULT_BOOK_ID } from "../pipeline.js";
import { type CatalogRecord, ConflictError, type CoreRequest, type CoreResponse, type Stores } from "../ports.js";
import { emptyResponse, HttpError, isObject, jsonResponse } from "./http.js";

// Duplicates of BOOK_ID, DEFAULT_BOOK_JSON, BOOKS_URL_PREFIX and the CATALOG_* limits in src/create/api-types.ts: the
// API cannot import runtime values from src/create. api/test/catalog.test.ts checks they match.
export const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DEFAULT_BOOK_JSON = "/book/book.json";
export const BOOKS_URL_PREFIX = "/books/";
export const CATALOG_STATUSES = ["draft", "published", "hidden"];
export const CATALOG_TITLE_MAX = 120;
export const CATALOG_SUBTITLE_MAX = 200;
export const CATALOG_AGES_MAX = 40;
export const CATALOG_MAX_ENTRIES = 200;
export const CATALOG_SORT_MAX = 9999;
export const CATALOG_VERSION = /^\d+\.\d+\.\d+$/;
export const CATALOG_LANGUAGE = /^[a-z]{2}(-[A-Z]{2})?$/;
const COVER_MAX = 300;
/** Duplicate of RISKY_WORDS in scripts/book-utils.mjs (words image models refuse); api/test/book-projects.test.ts checks they match. */
export const RISKY_WORDS = [/\bkill/i, /\bblood/i, /\bdead\b/i, /\battack/i, /\bstab/i, /\btortur/i];
/** Duplicate of BOOK_FAMILY_CAST_IDS in src/create/api-types.ts: the cast ids that make a page a family page. */
export const FAMILY_CAST_IDS = ["family", "modern"];

const riskyText = (v: unknown): boolean => typeof v === "string" && RISKY_WORDS.some((r) => r.test(v));

/** The first field of a family profile that holds a risky word, as "family.<field>"; null when none does. */
export function riskyFamilyField(profile: unknown): string | null {
  if (!isObject(profile)) return null;
  for (const k of ["setting", "clothing"]) if (riskyText(profile[k])) return `family.${k}`;
  if (Array.isArray(profile.notes)) {
    const at = profile.notes.findIndex(riskyText);
    if (at >= 0) return `family.notes[${at}]`;
  }
  if (isObject(profile.mouse))
    for (const k of ["name", "look"]) if (riskyText(profile.mouse[k])) return `family.mouse.${k}`;
  return null;
}

/** Ready for families (design, "Family profile"): a profile, and a page whose cast has `family` or `modern`. */
export function familyReadiness(
  profile: unknown,
  pages: Array<{ number: number; cast: string[] }>,
): BookFamilyReadiness {
  const shown = pages.filter((p) => p.cast.some((c) => FAMILY_CAST_IDS.includes(c))).map((p) => p.number);
  const missing: string[] = [];
  if (!isObject(profile)) missing.push("the book has no family profile");
  if (shown.length === 0)
    missing.push('no page shows a family: put the character "family" or "modern" in the scene of a page');
  return { ready: missing.length === 0, pages: shown, reason: missing.length ? missing.join("; ") : null };
}

const bookUrlOf = (id: string): string =>
  id === DEFAULT_BOOK_ID ? DEFAULT_BOOK_JSON : `${BOOKS_URL_PREFIX}${id}/book.json`;
const storedUrlOf = (id: string): string => `/api/books/${id}/book.json`;

function view(r: CatalogRecord): CatalogEntryView {
  const { etag, ...rest } = r;
  void etag;
  return rest;
}

function byOrder(a: CatalogEntryView, b: CatalogEntryView): number {
  return a.sortOrder - b.sortOrder || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);
}

export interface CatalogDeps {
  stores: Stores;
  iso: () => string;
  /** Logs an error without catalog data. */
  reportError: (e: unknown) => void;
}

function hasControl(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

function text(v: unknown, name: string, max: number, problems: string[], optional: boolean): string | undefined {
  if (v === undefined || v === null) {
    if (!optional) problems.push(`${name} is required`);
    return undefined;
  }
  if (typeof v !== "string" || hasControl(v)) {
    problems.push(`${name} must be text`);
    return undefined;
  }
  const t = v.trim();
  if (t === "" && !optional) problems.push(`${name} is required`);
  else if (t.length > max) problems.push(`${name} must be at most ${max} characters`);
  return t === "" ? undefined : t;
}

/** Validates an admin PUT body against the contract limits. Throws HttpError 400 with the problems. */
function validateCatalogInput(id: string, body: unknown): AdminCatalogInput {
  if (!BOOK_ID.test(id)) throw new HttpError(400, "bad book id");
  if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
  const problems: string[] = [];
  const title = text(body.title, "title", CATALOG_TITLE_MAX, problems, false);
  const subtitle = text(body.subtitle, "subtitle", CATALOG_SUBTITLE_MAX, problems, true);
  const ages = text(body.ages, "ages", CATALOG_AGES_MAX, problems, true);
  const coverImage = text(body.coverImage, "coverImage", COVER_MAX, problems, true);
  if (typeof body.language !== "string" || !CATALOG_LANGUAGE.test(body.language))
    problems.push("language is not valid");
  if (typeof body.version !== "string" || !CATALOG_VERSION.test(body.version)) problems.push("version must be x.y.z");
  if (typeof body.status !== "string" || !CATALOG_STATUSES.includes(body.status))
    problems.push("status must be draft, published or hidden");
  const so = body.sortOrder;
  if (typeof so !== "number" || !Number.isInteger(so) || so < 0 || so > CATALOG_SORT_MAX)
    problems.push(`sortOrder must be a whole number from 0 to ${CATALOG_SORT_MAX}`);
  if (typeof body.personalizable !== "boolean") problems.push("personalizable must be true or false");
  const b = body.bundle;
  if (!isObject(b)) problems.push("bundle is required");
  else {
    if (b.kind !== "static" && b.kind !== "stored") problems.push("bundle.kind must be static or stored");
    else if (b.bookUrl !== (b.kind === "stored" ? storedUrlOf(id) : bookUrlOf(id)))
      problems.push(`bundle.bookUrl must be ${b.kind === "stored" ? storedUrlOf(id) : bookUrlOf(id)}`);
  }
  if (body.expectedUpdatedAt !== undefined && typeof body.expectedUpdatedAt !== "string")
    problems.push("expectedUpdatedAt must be text");
  if (problems.length) throw new HttpError(400, "the book is not valid", problems);
  const out: AdminCatalogInput = {
    title: title ?? "",
    language: body.language,
    status: body.status,
    sortOrder: so,
    version: body.version,
    personalizable: body.personalizable,
    bundle: { kind: b.kind, bookUrl: b.bookUrl },
  };
  if (subtitle !== undefined) out.subtitle = subtitle;
  if (ages !== undefined) out.ages = ages;
  if (coverImage !== undefined) out.coverImage = coverImage;
  if (body.expectedUpdatedAt !== undefined) out.expectedUpdatedAt = body.expectedUpdatedAt;
  return out;
}

export function createCatalog(deps: CatalogDeps) {
  const { stores } = deps;

  /** Every stored entry, or null when the store has none, has no container or fails (logged without data). */
  async function stored(): Promise<CatalogRecord[] | null> {
    try {
      const list = await stores.catalog.list();
      return list && list.length > 0 ? list : null;
    } catch (e) {
      const safe = new Error("catalog read failed");
      if (e instanceof Error) safe.name = e.name;
      deps.reportError(safe);
      return null;
    }
  }

  /** The stored entries only: an empty or failing catalog lists no books (source "built-in" marks that there is no database list). */
  async function entries(): Promise<{ books: CatalogEntryView[]; source: "database" | "built-in" }> {
    const list = await stored();
    return { books: (list ?? []).map(view).sort(byOrder), source: list ? "database" : "built-in" };
  }

  async function publicList(): Promise<CatalogListView> {
    const { books, source } = await entries();
    return { books: books.filter((b) => b.status === "published"), source };
  }

  async function adminList(): Promise<AdminCatalogListView> {
    return entries();
  }

  /** True when `id` is a published, personalizable entry of the public list . */
  async function canPersonalize(id: string): Promise<boolean> {
    if (!BOOK_ID.test(id)) return false;
    const { books } = await publicList();
    return books.some((b) => b.id === id && b.status === "published" && b.personalizable);
  }

  /** A stored version that is not ready for families cannot be ticked personalizable (400 with the reason). */
  async function checkFamilies(id: string, input: AdminCatalogInput): Promise<void> {
    const got = await stores.files.get("books", id, `v/${input.version}/book.json`);
    if (!got) return;
    let book: unknown = null;
    try {
      book = JSON.parse(new TextDecoder().decode(got.bytes));
    } catch {
      return;
    }
    if (!isObject(book)) return;
    const pages = (Array.isArray(book.pages) ? book.pages : []).filter(isObject).map((p) => ({
      number: typeof p.number === "number" ? p.number : -1,
      cast: isObject(p.image) && Array.isArray(p.image.cast) ? p.image.cast.filter((c) => typeof c === "string") : [],
    }));
    const risky = riskyFamilyField(book.family);
    if (risky) throw new HttpError(400, `${risky} holds a word the image service refuses; reword it`);
    // Legacy rule (book-engine.md): a stored Hanukkah version with no `family` counts as having a profile.
    const legacy = id === DEFAULT_BOOK_ID && !isObject(book.family);
    const ready = familyReadiness(legacy ? {} : book.family, pages);
    if (!ready.ready) throw new HttpError(400, `this book is not ready for families: ${ready.reason}`);
  }

  async function put(id: string, body: unknown, actorHash: string): Promise<CoreResponse> {
    const input = validateCatalogInput(id, body);
    const cur = await stores.catalog.get(id);
    const list = await stored();
    if (!cur && list && list.length >= CATALOG_MAX_ENTRIES)
      throw new HttpError(409, `the catalog can hold at most ${CATALOG_MAX_ENTRIES} books`);
    const known = cur;
    if (input.personalizable && input.bundle.kind === "stored") await checkFamilies(id, input);
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== known?.updatedAt)
      throw new HttpError(409, "the book changed since you opened it; reload and try again");
    const { expectedUpdatedAt, ...fields } = input;
    void expectedUpdatedAt;
    const rec: CatalogRecord = { ...fields, id, updatedAt: deps.iso() };
    try {
      // A new entry is created, so a concurrent create of the same id is a conflict, not a silent overwrite.
      const saved = cur ? await stores.catalog.put(rec, cur.etag) : await stores.catalog.create(rec);
      await stores.audit.add({
        at: rec.updatedAt,
        action: "catalog.put",
        orderId: null,
        userHash: actorHash,
        bookId: id,
      });
      return jsonResponse(200, view(saved));
    } catch (e) {
      if (e instanceof ConflictError) throw new HttpError(409, "the catalog changed at the same time; try again");
      throw e;
    }
  }

  async function remove(id: string, actorHash: string): Promise<CoreResponse> {
    if (!BOOK_ID.test(id)) throw new HttpError(400, "bad book id");
    if (id === DEFAULT_BOOK_ID) throw new HttpError(409, "this book cannot be removed (the deploy check reads it)");
    await stores.catalog.delete(id);
    await stores.audit.add({
      at: deps.iso(),
      action: "catalog.delete",
      orderId: null,
      userHash: actorHash,
      bookId: id,
    });
    return emptyResponse(204);
  }

  /** The admin routes below /api/admin/catalog. `rest` is the path after "catalog". */
  async function handleAdmin(req: CoreRequest, rest: string[], actorHash: string, body: (r: CoreRequest) => unknown) {
    const method = req.method.toUpperCase();
    if (rest.length === 0 && method === "GET") return jsonResponse(200, await adminList());
    if (rest.length === 1 && method === "PUT") {
      if (!BOOK_ID.test(rest[0])) throw new HttpError(400, "bad book id");
      return put(rest[0], body(req), actorHash);
    }
    if (rest.length === 1 && method === "DELETE") return remove(rest[0], actorHash);
    throw new HttpError(404, "not found");
  }

  return { publicList, adminList, canPersonalize, handleAdmin };
}

export type Catalog = ReturnType<typeof createCatalog>;
