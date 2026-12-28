// The publish side of a book project: from-published, check, publish and restore (design rules 6, 7 and 8).
// Write order of a publish: pool files, then v/<version>/book.json, then the catalog entry (the pointer), then the
// project record. A failure before the pointer leaves readers on the old version, and a repeat is safe.
import type {
  BookCheckView,
  BookFamilyProfile,
  BookProjectSummary,
  BookPublishView,
  CatalogEntryView,
} from "../../../src/create/api-types.js";
import { textHash, validateBook } from "../pipeline.js";
import {
  type BookPageDraft,
  type BookProjectRecord,
  type CatalogRecord,
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  type FileStore,
} from "../ports.js";
import type { ProjectContext } from "./book-project-run.js";
import { currentVersion } from "./book-serve.js";
import { errorResponse, HttpError, isObject, jsonResponse } from "./http.js";

type BookPublishAction = "from-published" | "check" | "publish" | "restore";

const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const PICTURE = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
const DEFAULT_PUBLISHER = { name: "moedim.dev", url: "https://moedim.dev" };
const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png" };
const METHODS: Record<BookPublishAction, string> = {
  "from-published": "POST",
  check: "GET",
  publish: "POST",
  restore: "POST",
};

type Book = Record<string, unknown>;

const enc = new TextEncoder();
const dec = new TextDecoder();
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const masterOf = (name: string): string => name.replace(/\.[^.]+$/, ".png");
const typeOf = (name: string): string => TYPES[name.slice(name.lastIndexOf(".") + 1)] ?? "application/octet-stream";

const versionParts = (v: string): number[] => v.split(".").map(Number);
function newer(a: string, b: string): boolean {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
const bumped = (v: string, kind: "patch" | "minor"): string => {
  const [a, b, c] = versionParts(v);
  return kind === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
};

/** The id of whoever acts, for the audit. The admin context may carry it as `actorHash`. */
const actorOf = (ctx: ProjectContext): string | null => ctx.actorHash || null;

async function audit(ctx: ProjectContext, action: string, bookId: string): Promise<void> {
  await ctx.stores.audit.add({ at: ctx.iso(), action, orderId: null, userHash: actorOf(ctx), bookId });
}

function bodyOf(ctx: ProjectContext, req: CoreRequest): Record<string, unknown> {
  if (!req.body || req.body.length === 0) return {};
  const b = ctx.jsonBody(req);
  if (!isObject(b)) throw new HttpError(400, "the body must be a JSON object");
  return b;
}

async function loadProject(ctx: ProjectContext, id: string): Promise<BookProjectRecord> {
  const p = await ctx.stores.books.get(id);
  if (!p) throw new HttpError(404, "no such book project");
  return p;
}

function checkExpected(p: BookProjectRecord, body: Record<string, unknown>): void {
  const e = body.expectedUpdatedAt;
  if (e !== undefined && typeof e !== "string") throw new HttpError(400, "expectedUpdatedAt must be text");
  if (e !== undefined && e !== p.updatedAt)
    throw new HttpError(409, "the book changed since you opened it; reload and try again");
}

async function readBook(
  files: FileStore,
  id: string,
  version: string,
): Promise<{ bytes: Uint8Array; book: Book } | null> {
  const got = await files.get("books", id, `v/${version}/book.json`);
  if (!got) return null;
  try {
    const book: unknown = JSON.parse(dec.decode(got.bytes));
    return isObject(book) ? { bytes: got.bytes, book } : null;
  } catch {
    return null;
  }
}

/** Names under a folder of the books area, as a set of bare file names. */
async function namesIn(files: FileStore, id: string, prefix: string): Promise<Set<string>> {
  return new Set((await files.list("books", id, prefix)).map((f) => nameOf(f.path)));
}

interface Present {
  draftImages: Set<string>;
  draftColoring: Set<string>;
  poolImages: Set<string>;
  poolColoring: Set<string>;
}
async function presentIn(files: FileStore, id: string): Promise<Present> {
  const [draftImages, draftColoring, poolImages, poolColoring] = await Promise.all([
    namesIn(files, id, "draft/images/"),
    namesIn(files, id, "draft/coloring/"),
    namesIn(files, id, "pool/images/"),
    namesIn(files, id, "pool/coloring/"),
  ]);
  return { draftImages, draftColoring, poolImages, poolColoring };
}

const isCover = (p: BookProjectRecord, page: BookPageDraft): boolean => page === p.pages[0] || page.number === 0;

/** The book.json of a project at `version`; extra fields (publisher, links, sources) come from the previous version. */
function buildBook(p: BookProjectRecord, version: string, previous: Book | null): Book {
  const base: Book = { ...(previous ?? {}) };
  for (const k of [
    "personalization",
    "pages",
    "subtitle",
    "ages",
    "cast",
    "glossary",
    "promptRules",
    "family",
    "checks",
  ])
    delete base[k];
  const cast: Record<string, string> = {};
  for (const c of p.cast) cast[c.id] = c.description;
  const book: Book = {
    ...base,
    title: p.title,
    ...(p.subtitle ? { subtitle: p.subtitle } : {}),
    ...(p.ages ? { ages: p.ages } : {}),
    version,
    publisher: base.publisher ?? DEFAULT_PUBLISHER,
    language: p.language,
    ...(p.style ? { imageStyle: p.style.imageStyle, coloringStyle: p.style.coloringStyle } : {}),
    ...(p.style?.promptRules.length ? { promptRules: p.style.promptRules } : {}),
    cast,
    ...(p.family ? { family: p.family } : {}),
    ...(p.checks?.lampstand ? { checks: { lampstand: true } } : {}),
    glossary: p.glossary,
    pages: p.pages.map((page) => ({
      number: page.number,
      title: page.title,
      text: page.text,
      ...(page.questions ? { questions: page.questions } : {}),
      references: page.references,
      image: {
        file: `images/${page.image?.file ?? ""}`,
        alt: page.scene?.alt ?? "",
        cast: page.scene?.cast ?? [],
        prompt: page.scene?.prompt ?? "",
        forText: page.image?.forText ?? "",
      },
      ...(page.coloring && !isCover(p, page) ? { coloring: { file: `coloring/${page.coloring.file}` } } : {}),
    })),
  };
  return book;
}

/**
 * The draft as a reader book, built as publish builds it. The version is the live one or "draft"; a page with no
 * picture has `image.file` "" and no coloring page.
 */
export async function previewBook(files: FileStore, p: BookProjectRecord): Promise<Book> {
  const previous = p.published ? await readBook(files, p.id, p.published.version) : null;
  const book = buildBook(p, p.published?.version ?? "draft", previous?.book ?? null);
  const pages = (book.pages as Array<{ image: { file: string }; coloring?: unknown }>).map((page, i) => {
    if (p.pages[i].image?.file) return page;
    const { coloring: _, ...rest } = page;
    return { ...rest, image: { ...page.image, file: "" } };
  });
  return { ...book, pages };
}

/** Everything that stops a publish, in plain words (rule 6). */
async function problemsOf(ctx: ProjectContext, p: BookProjectRecord): Promise<string[]> {
  const problems: string[] = [];
  if (p.pages.length === 0) problems.push("the book has no pages");
  const present = await presentIn(ctx.stores.files, p.id);
  const has = new Set<string>();
  let structural = p.pages.length === 0;
  for (const page of p.pages) {
    const n = page.number;
    const hash = textHash(page);
    if (!page.approved || page.approvedHash !== hash) problems.push(`page ${n}: the words are not approved`);
    const img = page.image;
    if (!page.scene) {
      problems.push(`page ${n}: no picture scene`);
      structural = true;
    }
    if (!img) {
      problems.push(`page ${n}: no picture`);
      structural = true;
    } else {
      if (!PICTURE.test(img.file)) {
        problems.push(`page ${n}: the picture name is not valid`);
        structural = true;
      } else if (present.draftImages.has(img.file) || present.poolImages.has(img.file)) has.add(`images/${img.file}`);
      else problems.push(`page ${n}: the picture file is missing`);
      if (!img.accepted) problems.push(`page ${n}: the picture is not accepted`);
      if (img.forText !== hash) problems.push(`page ${n}: the picture was made for older words`);
    }
    if (!isCover(p, page)) {
      const col = page.coloring;
      if (!col) problems.push(`page ${n}: no coloring page`);
      else {
        if (!PICTURE.test(col.file)) {
          problems.push(`page ${n}: the coloring page name is not valid`);
          structural = true;
        } else if (present.draftColoring.has(col.file) || present.poolColoring.has(col.file))
          has.add(`coloring/${col.file}`);
        else problems.push(`page ${n}: the coloring page file is missing`);
        if (img && col.forImage !== img.file) problems.push(`page ${n}: the coloring page is for an older picture`);
      }
    }
  }
  if (!structural) {
    const previous = p.published ? await readBook(ctx.stores.files, p.id, p.published.version) : null;
    const book = buildBook(p, p.published?.version ?? "1.0.0", previous?.book ?? null);
    const r = validateBook(book, { has: (f: string) => has.has(f) }, { catalogId: p.id }) as { problems: string[] };
    for (const m of r.problems) problems.push(m);
  }
  return problems;
}

/** A project's first picture as the catalog's cover. */
const coverOf = (id: string, file: string | undefined): string | undefined =>
  file ? `/api/books/${id}/images/${file}` : undefined;

function summaryOf(p: BookProjectRecord, spentUsd: number): BookProjectSummary {
  return {
    id: p.id,
    title: p.title,
    step: p.step,
    pages: p.pages.length,
    publishedVersion: p.published?.version ?? null,
    spentUsd,
    capUsd: p.capUsd,
    run: {
      state: p.run.state,
      status: p.run.status,
      startedAt: p.run.startedAt,
      finishedAt: p.run.finishedAt,
      spentUsd: p.run.spentUsd,
      error: p.run.error,
      refused: p.run.refused ?? [],
    },
    updatedAt: p.updatedAt,
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const stripped = (v: unknown, folder: string): string | null => {
  const s = str(v);
  return s.startsWith(`${folder}/`) && PICTURE.test(s.slice(folder.length + 1)) ? s.slice(folder.length + 1) : null;
};

/** The family profile of a stored book.json, read leniently (it was checked when the version was made); null when absent or malformed. */
function familyOf(v: unknown): BookFamilyProfile | null {
  if (!isObject(v) || !isObject(v.mouse)) return null;
  return {
    setting: str(v.setting),
    clothing: str(v.clothing),
    heroes: strs(v.heroes),
    notes: strs(v.notes),
    mouse: { name: str(v.mouse.name), look: str(v.mouse.look) },
  };
}

/** Rule 8: a project from the book's current stored version, every page approved and current. */
async function fromPublished(ctx: ProjectContext, id: string): Promise<CoreResponse> {
  const { stores } = ctx;
  if (await stores.books.get(id)) throw new HttpError(409, "this book already has a project");
  const entry = await stores.catalog.get(id);
  if (!entry) throw new HttpError(404, "no such book");
  const live = await currentVersion(stores, entry);
  const found = live ? await readBook(stores.files, id, live) : null;
  if (!live || !found) throw new HttpError(404, "the current version of this book is not stored");
  const { book } = found;
  const pages: BookPageDraft[] = [];
  for (const raw of Array.isArray(book.pages) ? book.pages : []) {
    if (!isObject(raw)) continue;
    const hash = textHash({
      text: strs(raw.text),
      questions: raw.questions === undefined ? undefined : strs(raw.questions),
    });
    const img = isObject(raw.image) ? raw.image : {};
    const imageFile = stripped(img.file, "images");
    if (!imageFile)
      throw new HttpError(409, `page ${String(raw.number)}: the picture name is not one the engine can use`);
    const colFile = isObject(raw.coloring) ? stripped(raw.coloring.file, "coloring") : null;
    pages.push({
      number: Number(raw.number),
      title: str(raw.title),
      text: strs(raw.text),
      references: strs(raw.references),
      ...(raw.questions === undefined ? {} : { questions: strs(raw.questions) }),
      source: "import",
      approved: true,
      approvedHash: hash,
      scene: { prompt: str(img.prompt), alt: str(img.alt), cast: strs(img.cast), forText: hash },
      image: { file: imageFile, accepted: true, previous: null, forText: hash },
      coloring: colFile ? { file: colFile, previous: null, forImage: imageFile } : null,
    });
  }
  const settings = await ctx.settingsNow();
  const now = ctx.iso();
  const bookCast = isObject(book.cast) ? book.cast : {};
  const profile = familyOf(book.family);
  const project: BookProjectRecord = {
    id,
    title: entry.title,
    ...(entry.subtitle ? { subtitle: entry.subtitle } : {}),
    ...(entry.ages ? { ages: entry.ages } : {}),
    language: "en",
    createdAt: now,
    createdBy: actorOf(ctx) ?? "",
    updatedAt: now,
    step: "publish",
    brief: null,
    outline: null,
    pages,
    glossary: Array.isArray(book.glossary)
      ? book.glossary.filter(isObject).map((g) => ({ term: str(g.term), definition: str(g.definition) }))
      : [],
    style: {
      imageStyle: str(book.imageStyle),
      coloringStyle: str(book.coloringStyle),
      promptRules: strs(book.promptRules),
    },
    cast: Object.entries(bookCast).map(([cid, d]) => ({
      id: cid,
      description: str(d),
      main: false,
      sheet: null,
      sheetApproved: false,
      previousSheet: null,
    })),
    ...(profile ? { family: profile } : {}),
    checks: { lampstand: isObject(book.checks) && book.checks.lampstand === true },
    capUsd: settings.orderCapUsd,
    run: {
      state: "idle",
      status: null,
      until: null,
      startedAt: null,
      finishedAt: null,
      redoPages: null,
      capUsd: null,
      spentUsd: 0,
      error: null,
      instanceId: null,
    },
    published: { version: live, at: entry.updatedAt },
    versions: [{ version: live, at: entry.updatedAt, by: "import" }],
  };
  let saved: BookProjectRecord;
  try {
    saved = await stores.books.create(project);
  } catch (e) {
    if (e instanceof ConflictError) throw new HttpError(409, "this book already has a project");
    throw e;
  }
  await audit(ctx, "book.from-published", id);
  return jsonResponse(201, summaryOf(saved, await stores.costs.sumByOrders([`book-${id}`])));
}

async function check(ctx: ProjectContext, id: string): Promise<CoreResponse> {
  const problems = await problemsOf(ctx, await loadProject(ctx, id));
  const view: BookCheckView = { ok: problems.length === 0, problems };
  return jsonResponse(200, view);
}

/** The version this publish writes: the next after the last published one, skipping a taken version with other bytes. */
async function pickVersion(
  ctx: ProjectContext,
  p: BookProjectRecord,
  bump: "patch" | "minor",
  previous: Book | null,
): Promise<{ version: string; bytes: Uint8Array; exists: boolean }> {
  let top: string | null = null;
  for (const v of [p.published?.version, ...p.versions.map((x) => x.version)])
    if (v && VERSION.test(v) && (top === null || newer(v, top))) top = v;
  let version = top === null ? "1.0.0" : bumped(top, bump);
  for (let guard = 0; guard < 1000; guard++) {
    const bytes = enc.encode(`${JSON.stringify(buildBook(p, version, previous), null, 2)}\n`);
    const there = await ctx.stores.files.get("books", p.id, `v/${version}/book.json`);
    if (!there) return { version, bytes, exists: false };
    if (same(there.bytes, bytes)) return { version, bytes, exists: true };
    version = bumped(version, "patch");
  }
  throw new HttpError(409, "no free version number");
}

/** Copies one file into the pool unless it is there; a different file under the same name is never overwritten. */
async function toPool(
  files: FileStore,
  id: string,
  from: string,
  to: string,
  name: string,
  must: boolean,
): Promise<void> {
  const src = await files.get("books", id, from);
  const dst = await files.get("books", id, to);
  if (dst) {
    if (src && !same(src.bytes, dst.bytes))
      throw new HttpError(409, `a different file named ${name} is already published`);
    return;
  }
  if (!src) {
    if (must) throw new HttpError(409, `the file ${name} is missing`);
    return;
  }
  await files.put("books", id, to, src.bytes, typeOf(name));
}

async function publish(ctx: ProjectContext, req: CoreRequest, id: string): Promise<CoreResponse> {
  const { stores } = ctx;
  const body = bodyOf(ctx, req);
  const bump = body.bump === undefined ? "patch" : body.bump;
  if (bump !== "patch" && bump !== "minor") throw new HttpError(400, "bump must be patch or minor");
  const project = await loadProject(ctx, id);
  checkExpected(project, body);
  if (project.run.state === "running") throw new HttpError(409, "a run is going; wait for it to finish");
  const problems = await problemsOf(ctx, project);
  if (problems.length) throw new HttpError(409, "the book is not ready to publish", problems);

  // Claim the record: a second publish holding the old etag fails here with one 409.
  let claimed: BookProjectRecord;
  try {
    claimed = await stores.books.put(project);
  } catch (e) {
    if (e instanceof ConflictError) throw new HttpError(409, "the book changed or is being published; try again");
    throw e;
  }

  const previous = claimed.published
    ? ((await readBook(stores.files, id, claimed.published.version))?.book ?? null)
    : null;
  const picked = await pickVersion(ctx, claimed, bump, previous);

  // 1. Pool files (reader copies and masters), never overwriting.
  for (const page of claimed.pages) {
    if (page.image) {
      const f = page.image.file;
      await toPool(stores.files, id, `draft/images/${f}`, `pool/images/${f}`, f, true);
      await toPool(
        stores.files,
        id,
        `draft/art/images/${masterOf(f)}`,
        `pool/art/images/${masterOf(f)}`,
        masterOf(f),
        false,
      );
    }
    if (page.coloring && !isCover(claimed, page)) {
      const f = page.coloring.file;
      await toPool(stores.files, id, `draft/coloring/${f}`, `pool/coloring/${f}`, f, true);
      await toPool(
        stores.files,
        id,
        `draft/art/coloring/${masterOf(f)}`,
        `pool/art/coloring/${masterOf(f)}`,
        masterOf(f),
        false,
      );
    }
  }
  // 2. The version file, only when it is not there already.
  if (!picked.exists)
    await stores.files.put("books", id, `v/${picked.version}/book.json`, picked.bytes, "application/json");

  // 3. The pointer, last.
  const now = ctx.iso();
  const cover = coverOf(id, claimed.pages[0]?.image?.file);
  const cur = await stores.catalog.get(id);
  const rec: CatalogRecord = {
    id,
    title: claimed.title,
    ...(claimed.subtitle ? { subtitle: claimed.subtitle } : {}),
    ...(claimed.ages ? { ages: claimed.ages } : {}),
    language: cur?.language ?? claimed.language,
    ...(cover ? { coverImage: cover } : {}),
    status: cur?.status ?? "published",
    sortOrder: cur?.sortOrder ?? 0,
    version: picked.version,
    personalizable: cur?.personalizable ?? false,
    bundle: { kind: "stored", bookUrl: `/api/books/${id}/book.json` },
    updatedAt: now,
  };
  try {
    if (cur) await stores.catalog.put(rec, cur.etag);
    else await stores.catalog.create(rec);
  } catch (e) {
    if (e instanceof ConflictError) throw new HttpError(409, "the catalog changed at the same time; try again");
    throw e;
  }

  // 4. The project record.
  const versions = claimed.versions.some((v) => v.version === picked.version)
    ? claimed.versions
    : [...claimed.versions, { version: picked.version, at: now, by: actorOf(ctx) ?? "" }];
  try {
    await stores.books.put({
      ...claimed,
      step: "publish",
      published: { version: picked.version, at: now },
      versions,
    });
  } catch (e) {
    if (e instanceof ConflictError)
      throw new HttpError(409, "the book changed at the same time; the version is live, check it");
    throw e;
  }
  await audit(ctx, "book.publish", id);
  const view: BookPublishView = { version: picked.version };
  return jsonResponse(200, view);
}

async function restore(ctx: ProjectContext, req: CoreRequest, id: string): Promise<CoreResponse> {
  const { stores } = ctx;
  const body = bodyOf(ctx, req);
  const version = body.version;
  if (typeof version !== "string" || !VERSION.test(version)) throw new HttpError(400, "version must be x.y.z");
  const project = await stores.books.get(id);
  if (project) checkExpected(project, body);
  const cur: CatalogRecord | null = await stores.catalog.get(id);
  if (!cur) throw new HttpError(404, "no such book");
  const found = await readBook(stores.files, id, version);
  if (!found) throw new HttpError(404, "no such version");
  const first = Array.isArray(found.book.pages) ? found.book.pages[0] : null;
  const file = isObject(first) && isObject(first.image) ? stripped(first.image.file, "images") : null;
  const rec: CatalogRecord = {
    ...cur,
    version,
    bundle: { kind: "stored", bookUrl: `/api/books/${id}/book.json` },
    updatedAt: ctx.iso(),
  };
  const cover = coverOf(id, file ?? undefined);
  if (cover) rec.coverImage = cover;
  else delete (rec as Partial<CatalogEntryView>).coverImage;
  try {
    await stores.catalog.put(rec, cur.etag);
  } catch (e) {
    if (e instanceof ConflictError) throw new HttpError(409, "the catalog changed at the same time; try again");
    throw e;
  }
  if (project) {
    // The record must name the version the catalog now serves: retry on the newest record after a conflict.
    for (let attempt = 0; ; attempt++) {
      const latest = attempt === 0 ? project : await stores.books.get(id);
      if (!latest) break;
      try {
        await stores.books.put({ ...latest, published: { version, at: rec.updatedAt } });
        break;
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        if (attempt >= 2) throw new HttpError(409, "the book changed at the same time; the version is live, try again");
      }
    }
  }
  await audit(ctx, "book.restore", id);
  const view: BookPublishView = { version };
  return jsonResponse(200, view);
}

/** The four publish routes of /api/admin/projects/{id}/..., called after the admin check. Answers errors as responses. */
export async function handleBookPublish(
  ctx: ProjectContext,
  req: CoreRequest,
  id: string,
  action: BookPublishAction,
): Promise<CoreResponse> {
  try {
    if (!BOOK_ID.test(id) || req.method.toUpperCase() !== METHODS[action]) throw new HttpError(404, "not found");
    if (action === "from-published") return await fromPublished(ctx, id);
    if (action === "check") return await check(ctx, id);
    if (action === "publish") return await publish(ctx, req, id);
    return await restore(ctx, req, id);
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message, e.problems);
    throw e;
  }
}
