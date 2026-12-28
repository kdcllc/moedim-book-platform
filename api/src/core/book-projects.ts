// The /api/admin/projects routes: a book project's details, manuscript, brief, outline, pages, approvals, setup,
// scenes, pictures, runs, estimates and draft files. The admin check happens before any of this runs (handler.ts).
// publish, restore, check and from-published belong to book-publish.ts. Contract: docs/family-book/book-engine.md.
import type {
  BookBriefView,
  BookCastMemberView,
  BookFamilyProfile,
  BookGlossaryItem,
  BookOutlineItem,
  BookPageView,
  BookPageWords,
  BookProjectSummary,
  BookProjectView,
  BookRunView,
  BookStage,
} from "../../../src/create/api-types.js";
import { DEFAULT_BOOK_ID, ManuscriptError, manuscriptToPages } from "../pipeline.js";
import {
  type BookPageDraft,
  type BookProjectRecord,
  type BookRunRequest,
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  type RunRecord,
} from "../ports.js";
import {
  auditBook,
  carryPictureHash,
  changeProject,
  checkNamed,
  estimateStage,
  hashOf,
  isLocked,
  loadProject,
  MAX_ADMIN_CAP_USD,
  modelOf,
  type ProjectContext,
  projectSpent,
  requireLock,
  settleRun,
  startRun,
  stepOf,
} from "./book-project-run.js";
import { handleBookPublish, previewBook } from "./book-publish.js";
import {
  BOOK_ID,
  CATALOG_AGES_MAX,
  CATALOG_SUBTITLE_MAX,
  CATALOG_TITLE_MAX,
  familyReadiness,
  riskyFamilyField,
} from "./catalog.js";
import { emptyResponse, fileResponse, HttpError, isObject, jsonResponse } from "./http.js";

// Duplicates of the limits in src/create/api-types.ts (the API cannot import runtime values from src/create).
// api/test/book-projects.test.ts checks they match.
export const BOOK_LIMITS = {
  minPages: 4,
  maxPages: 40,
  paragraphs: 20,
  paragraph: 2000,
  pageTitle: 120,
  reference: 80,
  references: 12,
  question: 300,
  questions: 6,
  briefField: 1000,
  summary: 600,
  prompt: 4000,
  alt: 400,
  cast: 12,
  castDescription: 1000,
  glossary: 60,
  note: 500,
  rule: 1000,
  rules: 20,
  term: 80,
  definition: 600,
  manuscriptBytes: 5 * 1024 * 1024,
  manuscriptUnpacked: 50 * 1024 * 1024,
  familySetting: 300,
  familyClothing: 500,
  familyHeroes: 12,
  familyNotes: 10,
  familyNote: 300,
  familyMouseName: 40,
  familyMouseLook: 300,
};
const CAST_ID = /^[a-z][a-z0-9-]{0,23}$/;
const PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
const SHEET_NAME = /^[a-z][a-z0-9-]{0,23}-[0-9a-f]{8}\.png$/;
const STAGES: readonly BookStage[] = ["outline", "drafts", "setup", "sheets", "pictures", "coloring", "questions"];
const MANUSCRIPT_EXT: Record<string, string> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.oasis.opendocument.text": "odt",
};
const IMAGE_TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png" };
const BIG_JSON_BYTES = 2 * 1024 * 1024;
const LISTED_AT_ONCE = 8;
const L = BOOK_LIMITS;

// ------------------------------------------------------------------ input checks

function bad(message: string): never {
  throw new HttpError(400, message);
}
function notFound(message: string): never {
  throw new HttpError(404, message);
}

function hasControl(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10) || c === 127) return true;
  }
  return false;
}

function str(v: unknown, name: string, min: number, max: number): string {
  if (typeof v !== "string") return bad(`${name} must be text`);
  const s = v.trim();
  if (hasControl(s)) return bad(`${name} has characters that are not allowed`);
  if (s.length < min || s.length > max)
    return bad(min > 0 ? `${name} must be ${min} to ${max} characters` : `${name} must be at most ${max} characters`);
  return s;
}

function items<T>(v: unknown, name: string, max: number, each: (x: unknown, i: number) => T): T[] {
  if (!Array.isArray(v)) return bad(`${name} must be a list`);
  if (v.length > max) return bad(`${name} may have at most ${max} entries`);
  return v.map(each);
}

const strings = (v: unknown, name: string, max: number, itemMax: number): string[] =>
  items(v, name, max, (x) => str(x, `each entry of ${name}`, 1, itemMax));

function object(v: unknown): Record<string, unknown> {
  return isObject(v) ? v : bad("the body must be a JSON object");
}

function expectedOf(body: Record<string, unknown>): string | undefined {
  const v = body.expectedUpdatedAt;
  if (v === undefined) return undefined;
  return typeof v === "string" ? v : bad("expectedUpdatedAt must be text");
}

function whole(v: unknown, min: number, max: number, message: string): number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : bad(message);
}

/**
 * A page's words. A page needs a paragraph or a question, except the cover (`allowEmpty`). The title may be empty:
 * an upload leaves a page with no heading, and a questions page, and both must stay savable and approvable.
 */
function pageWords(v: unknown, allowEmpty: boolean): BookPageWords {
  const o = object(v);
  const text = items(o.text ?? [], "text", L.paragraphs, (x) => str(x, "each paragraph", 1, L.paragraph));
  const questions = o.questions === undefined ? [] : strings(o.questions, "questions", L.questions, L.question);
  if (text.length === 0 && questions.length === 0 && !allowEmpty)
    bad("a page needs at least one paragraph of text or a question");
  return {
    title: str(o.title, "title", 0, L.pageTitle),
    text,
    references: o.references === undefined ? [] : strings(o.references, "references", L.references, L.reference),
    ...(questions.length ? { questions } : {}),
  };
}

const wordsKey = (w: BookPageWords): string => JSON.stringify([w.title, w.text, w.references, w.questions ?? []]);
const wordsOfPage = (p: BookPageDraft): BookPageWords => ({
  title: p.title,
  text: p.text,
  references: p.references,
  ...(p.questions ? { questions: p.questions } : {}),
});

/**
 * Sets new words; the page's approval is cleared when they differ. When the text is the same (only questions, or
 * fields outside the hash, changed), its scene and picture stay current (rule 13); nothing else changes.
 */
function setWords(p: BookPageDraft, w: BookPageWords): void {
  if (wordsKey(wordsOfPage(p)) === wordsKey(w)) return;
  const oldHash = hashOf(p);
  const sameText = JSON.stringify(p.text) === JSON.stringify(w.text);
  p.title = w.title;
  p.text = w.text;
  p.references = w.references;
  if (w.questions) p.questions = w.questions;
  else delete p.questions;
  p.approved = false;
  p.approvedHash = null;
  p.source = "admin";
  if (sameText) carryPictureHash(p, oldHash);
}

const newPage = (number: number, w: BookPageWords): BookPageDraft => ({
  number,
  ...w,
  source: "admin",
  approved: false,
  approvedHash: null,
  scene: null,
  image: null,
  coloring: null,
});

// ------------------------------------------------------------------ views

const filesUrl = (id: string, kind: string, name: string): string => `/api/admin/projects/${id}/files/${kind}/${name}`;

function runView(run: RunRecord): BookRunView {
  return {
    state: run.state,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    spentUsd: run.spentUsd,
    error: run.error,
    ...(run.current ? { current: run.current } : {}),
    refused: run.refused ?? [],
  };
}

function pageView(id: string, p: BookPageDraft): BookPageView {
  const hash = hashOf(p);
  const img = p.image;
  const col = p.coloring;
  return {
    number: p.number,
    title: p.title,
    text: p.text,
    references: p.references,
    ...(p.questions ? { questions: p.questions } : {}),
    source: p.source,
    approved: p.approved && p.approvedHash === hash,
    textHash: hash,
    scene: p.scene,
    image: img
      ? {
          file: img.file,
          url: filesUrl(id, "images", img.file),
          accepted: img.accepted,
          previous: img.previous,
          stale: img.forText !== hash,
        }
      : null,
    coloring: col
      ? {
          file: col.file,
          url: filesUrl(id, "coloring", col.file),
          previous: col.previous,
          stale: col.forImage !== img?.file,
        }
      : null,
  };
}

function castView(id: string, c: BookProjectRecord["cast"][number]): BookCastMemberView {
  return {
    id: c.id,
    description: c.description,
    main: c.main,
    sheetUrl: c.sheet ? filesUrl(id, "sheets", c.sheet) : null,
    sheetApproved: c.sheetApproved,
    previousSheet: c.previousSheet,
  };
}

function projectView(rec: BookProjectRecord, spentUsd: number): BookProjectView {
  return {
    id: rec.id,
    title: rec.title,
    ...(rec.subtitle ? { subtitle: rec.subtitle } : {}),
    ...(rec.ages ? { ages: rec.ages } : {}),
    language: rec.language,
    step: stepOf(rec),
    brief: rec.brief,
    outline: rec.outline,
    pages: rec.pages.map((p) => pageView(rec.id, p)),
    glossary: rec.glossary,
    style: rec.style,
    cast: rec.cast.map((c) => castView(rec.id, c)),
    family: rec.family ?? null,
    familyReadiness: familyReadiness(
      rec.family,
      rec.pages.map((p) => ({ number: p.number, cast: p.scene?.cast ?? [] })),
    ),
    checks: { lampstand: rec.checks?.lampstand === true },
    locked: isLocked(rec),
    capUsd: rec.capUsd,
    spentUsd,
    run: runView(rec.run),
    published: rec.published,
    versions: rec.versions,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

async function viewOf(ctx: ProjectContext, rec: BookProjectRecord, status = 200): Promise<CoreResponse> {
  return jsonResponse(status, projectView(rec, await projectSpent(ctx.stores, rec.id)));
}

// ------------------------------------------------------------------ routes

interface Call {
  ctx: ProjectContext;
  req: CoreRequest;
  id: string;
  /** The `:n`, `:c` and `*` parts of the route, in order. */
  args: string[];
}

const pageNumber = (v: string): number => (/^\d{1,4}$/.test(v) ? Number(v) : bad("bad page number"));
const castId = (v: string): string => (CAST_ID.test(v) ? v : bad("bad character id"));
const findPage = (rec: BookProjectRecord, n: number): BookPageDraft =>
  rec.pages.find((p) => p.number === n) ?? notFound("unknown page");
const findCast = (rec: BookProjectRecord, id: string): BookProjectRecord["cast"][number] =>
  rec.cast.find((c) => c.id === id) ?? notFound("unknown character");

/** A write: reads the body, changes the record, audits (the action and the book id only) and answers with the view. */
async function write(
  { ctx, req, id }: Call,
  action: string,
  parse: (o: Record<string, unknown>) => (rec: BookProjectRecord) => void,
  maxBytes?: number,
): Promise<CoreResponse> {
  const body = object(ctx.jsonBody(req, maxBytes));
  const apply = parse(body);
  const rec = await changeProject(ctx, id, expectedOf(body), apply);
  await auditBook(ctx, action, id);
  return viewOf(ctx, rec);
}

const emptyRun = (): RunRecord => ({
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
});

async function createProject(ctx: ProjectContext, req: CoreRequest): Promise<CoreResponse> {
  const o = object(ctx.jsonBody(req));
  const id = typeof o.id === "string" && BOOK_ID.test(o.id) ? o.id : bad("the id is not valid");
  const title = str(o.title, "title", 1, CATALOG_TITLE_MAX);
  const subtitle = o.subtitle === undefined ? "" : str(o.subtitle, "subtitle", 0, CATALOG_SUBTITLE_MAX);
  const ages = o.ages === undefined ? "" : str(o.ages, "ages", 0, CATALOG_AGES_MAX);
  if (id === DEFAULT_BOOK_ID || (await ctx.stores.books.get(id)) || (await ctx.stores.catalog.get(id)))
    throw new HttpError(409, "a book with this id already exists");
  const at = ctx.iso();
  const rec: BookProjectRecord = {
    id,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(ages ? { ages } : {}),
    language: "en",
    createdAt: at,
    createdBy: ctx.actorHash ?? "",
    updatedAt: at,
    step: "manuscript",
    brief: null,
    outline: null,
    pages: [],
    glossary: [],
    style: null,
    cast: [],
    family: null,
    capUsd: (await ctx.settingsNow()).orderCapUsd,
    run: emptyRun(),
    published: null,
    versions: [],
  };
  try {
    await ctx.stores.books.create(rec);
  } catch (e) {
    if (e instanceof ConflictError) throw new HttpError(409, "a book with this id already exists");
    throw e;
  }
  await auditBook(ctx, "book.create", id);
  return viewOf(ctx, rec, 201);
}

async function listProjects(ctx: ProjectContext): Promise<CoreResponse> {
  const all = await ctx.stores.books.list();
  all.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1));
  const out: BookProjectSummary[] = [];
  for (let i = 0; i < all.length; i += LISTED_AT_ONCE) {
    const rows = all.slice(i, i + LISTED_AT_ONCE).map(async (r): Promise<BookProjectSummary> => {
      const rec = await settleRun(ctx, r);
      return {
        id: rec.id,
        title: rec.title,
        step: stepOf(rec),
        pages: rec.pages.length,
        publishedVersion: rec.published?.version ?? null,
        spentUsd: await projectSpent(ctx.stores, rec.id),
        capUsd: rec.capUsd,
        run: runView(rec.run),
        updatedAt: rec.updatedAt,
      };
    });
    out.push(...(await Promise.all(rows)));
  }
  return jsonResponse(200, out);
}

async function getProject({ ctx, id }: Call): Promise<CoreResponse> {
  return viewOf(ctx, await settleRun(ctx, await loadProject(ctx, id)));
}

const putDetails = (call: Call) =>
  write(call, "book.update", (o) => {
    const title = o.title === undefined ? undefined : str(o.title, "title", 1, CATALOG_TITLE_MAX);
    const subtitle = o.subtitle === undefined ? undefined : str(o.subtitle, "subtitle", 0, CATALOG_SUBTITLE_MAX);
    const ages = o.ages === undefined ? undefined : str(o.ages, "ages", 0, CATALOG_AGES_MAX);
    const cap = o.capUsd;
    if (cap !== undefined && !(typeof cap === "number" && Number.isFinite(cap) && cap > 0 && cap <= MAX_ADMIN_CAP_USD))
      bad(`capUsd must be a number above 0 and at most ${MAX_ADMIN_CAP_USD}`);
    return (rec) => {
      if (title !== undefined) rec.title = title;
      if (subtitle !== undefined) {
        if (subtitle) rec.subtitle = subtitle;
        else delete rec.subtitle;
      }
      if (ages !== undefined) {
        if (ages) rec.ages = ages;
        else delete rec.ages;
      }
      if (typeof cap === "number") rec.capUsd = cap;
    };
  });

async function deleteProject({ ctx, id }: Call): Promise<CoreResponse> {
  const rec = await settleRun(ctx, await loadProject(ctx, id));
  if (rec.run.state === "running") throw new HttpError(409, "a run is going; wait for it to finish");
  // Only the draft goes: pool pictures and published versions stay, and so do the cost entries.
  for (const f of await ctx.stores.files.list("books", id, "draft/"))
    await ctx.stores.files.delete("books", id, f.path);
  await ctx.stores.books.delete(id);
  await auditBook(ctx, "book.delete", id);
  return emptyResponse(204);
}

async function putManuscript({ ctx, req, id }: Call): Promise<CoreResponse> {
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  const ext = MANUSCRIPT_EXT[type];
  if (!ext) throw new HttpError(400, "upload a .docx or .odt file");
  const bytes = req.body;
  if (!bytes || bytes.length === 0) throw new HttpError(400, "the file is empty");
  // The size limit is checked before anything is parsed or unpacked.
  if (bytes.length > L.manuscriptBytes) throw new HttpError(413, "the file is too big (5 MB at most)");
  let parsed: ReturnType<typeof manuscriptToPages>;
  try {
    parsed = manuscriptToPages(bytes, ext, { maxBytes: L.manuscriptBytes, maxUnpacked: L.manuscriptUnpacked });
  } catch (e) {
    if (e instanceof ManuscriptError) throw new HttpError(e.status, e.message);
    throw new HttpError(400, "the file could not be read; check that it is a .docx or .odt document");
  }
  const fresh: BookPageDraft[] = parsed.pages.map((p) => ({
    ...newPage(p.number, {
      title: p.title,
      text: p.text,
      references: p.references,
      ...(p.questions?.length ? { questions: p.questions } : {}),
    }),
    source: "upload",
  }));
  // The body is the file, so the stale-write guard comes as a query parameter.
  const expected = req.query.expectedUpdatedAt;
  const rec = await changeProject(ctx, id, expected === undefined || expected === "" ? undefined : expected, (b) => {
    if (b.run.state === "running") throw new HttpError(409, "a run is going; wait for it to finish");
    if (b.pages.some((p) => p.number !== 0 && (p.image || p.coloring)))
      throw new HttpError(409, "this book already has pictures; remove them before uploading a new manuscript");
    b.pages = [...b.pages.filter((p) => p.number === 0), ...fresh];
  });
  await ctx.stores.files.put("books", id, `draft/manuscript.${ext}`, bytes, type);
  await ctx.stores.files.delete("books", id, `draft/manuscript.${ext === "docx" ? "odt" : "docx"}`);
  await auditBook(ctx, "book.manuscript", id);
  return viewOf(ctx, rec);
}

const putBrief = (call: Call) =>
  write(call, "book.brief", (o) => {
    const brief: BookBriefView = {
      topic: str(o.topic, "topic", 1, L.briefField),
      passages: str(o.passages ?? "", "passages", 0, L.briefField),
      ages: str(o.ages ?? "", "ages", 0, L.briefField),
      pageCount: whole(
        o.pageCount,
        L.minPages,
        L.maxPages,
        `pageCount must be a whole number from ${L.minPages} to ${L.maxPages}`,
      ),
      keyMessage: str(o.keyMessage ?? "", "keyMessage", 0, L.briefField),
      notes: str(o.notes ?? "", "notes", 0, L.briefField),
    };
    return (rec) => {
      rec.brief = brief;
    };
  });

const putOutline = (call: Call) =>
  write(call, "book.outline", (o) => {
    const seen = new Set<number>();
    const outline = items(o.outline, "outline", L.maxPages, (x): BookOutlineItem => {
      const e = object(x);
      const number = whole(e.number, 1, 999, "each outline entry needs a page number from 1");
      if (seen.has(number)) bad(`page ${number} is in the outline twice`);
      seen.add(number);
      return {
        number,
        title: str(e.title, "title", 1, L.pageTitle),
        summary: str(e.summary, "summary", 1, L.summary),
        references: e.references === undefined ? [] : strings(e.references, "references", L.references, L.reference),
      };
    });
    if (outline.length < L.minPages) bad(`an outline needs at least ${L.minPages} pages`);
    return (rec) => {
      rec.outline = outline;
    };
  });

const putPages = (call: Call) =>
  write(
    call,
    "book.pages",
    (o) => {
      const named = new Set<number>();
      const entries = items(o.pages, "pages", L.maxPages + 1, (x) => {
        const e = object(x);
        const number =
          e.number === undefined ? undefined : whole(e.number, 0, 999, "a page number must be a whole number from 0");
        if (number !== undefined) {
          if (named.has(number)) bad(`page ${number} is listed twice`);
          named.add(number);
        }
        return { number, words: pageWords(e, number === 0) };
      });
      return (rec) => {
        const have = new Map(rec.pages.map((p) => [p.number, p]));
        for (const n of named) if (!have.has(n)) notFound(`page ${n} is not in this book`);
        const taken = new Set([...have.keys(), ...named]);
        let next = 1;
        rec.pages = entries.map((e) => {
          const page = e.number === undefined ? undefined : have.get(e.number);
          if (page) {
            setWords(page, e.words);
            return page;
          }
          while (taken.has(next)) next++;
          taken.add(next);
          return newPage(next, e.words);
        });
      };
    },
    BIG_JSON_BYTES,
  );

const putPageWords = (call: Call) =>
  write(call, "book.page", (o) => {
    const n = pageNumber(call.args[0]);
    const words = pageWords(o, n === 0);
    return (rec) => setWords(findPage(rec, n), words);
  });

const putPageApproval = (call: Call) =>
  write(call, "book.approval", (o) => {
    const n = pageNumber(call.args[0]);
    if (typeof o.approved !== "boolean") bad("approved must be true or false");
    const approved = o.approved;
    const hash = str(o.textHash, "textHash", 1, 64);
    return (rec) => {
      const page = findPage(rec, n);
      if (hash !== hashOf(page)) throw new HttpError(409, "the words of this page changed; reload the book");
      // The cover may stay wordless; any other page needs words or a question before it is approved.
      if (approved && n !== 0 && page.text.length === 0 && !page.questions?.length)
        throw new HttpError(409, "a page with no words and no questions cannot be approved");
      page.approved = approved;
      page.approvedHash = approved ? hash : null;
    };
  });

/** The family profile of a setup body; null clears it. Every limit is checked, and a risky word names its field. */
function parseFamily(v: unknown, castIds: Set<string>): BookFamilyProfile | null {
  if (v === null) return null;
  const f = object(v);
  const m = object(f.mouse);
  const profile: BookFamilyProfile = {
    setting: str(f.setting, "family.setting", 1, L.familySetting),
    clothing: str(f.clothing, "family.clothing", 1, L.familyClothing),
    heroes: [...new Set(strings(f.heroes ?? [], "family.heroes", L.familyHeroes, 24))],
    notes: strings(f.notes ?? [], "family.notes", L.familyNotes, L.familyNote),
    mouse: {
      name: str(m.name, "family.mouse.name", 1, L.familyMouseName),
      look: str(m.look, "family.mouse.look", 1, L.familyMouseLook),
    },
  };
  for (const h of profile.heroes) if (!castIds.has(h)) bad(`family.heroes: "${h}" is not a character of this book`);
  const risky = riskyFamilyField(profile);
  if (risky) bad(`${risky} holds a word the image service refuses; reword it`);
  return profile;
}

/** The book's extra picture checks of a setup body: exactly `{ lampstand: boolean }`. */
function parseChecks(v: unknown): { lampstand: boolean } {
  const c = isObject(v) ? v : bad("checks must be an object");
  if (typeof c.lampstand !== "boolean" || Object.keys(c).length !== 1)
    bad("checks must hold only lampstand, true or false");
  return { lampstand: c.lampstand };
}

const putSetup = (call: Call) =>
  write(call, "book.setup", (o) => {
    const s = object(o.style);
    const style = {
      imageStyle: str(s.imageStyle, "imageStyle", 1, L.briefField),
      coloringStyle: str(s.coloringStyle, "coloringStyle", 1, L.briefField),
      promptRules: strings(s.promptRules ?? [], "promptRules", L.rules, L.rule),
    };
    const ids = new Set<string>();
    const cast = items(o.cast, "cast", L.cast, (x) => {
      const c = object(x);
      const id = typeof c.id === "string" && CAST_ID.test(c.id) ? c.id : bad("a character id is not valid");
      if (ids.has(id)) bad(`character "${id}" is listed twice`);
      ids.add(id);
      if (typeof c.main !== "boolean") bad("main must be true or false");
      return { id, description: str(c.description, "description", 1, L.castDescription), main: c.main };
    });
    const glossary = items(o.glossary ?? [], "glossary", L.glossary, (x): BookGlossaryItem => {
      const g = object(x);
      return {
        term: str(g.term, "term", 1, L.term),
        definition: str(g.definition, "definition", 1, L.definition),
      };
    });
    const family = o.family === undefined ? undefined : parseFamily(o.family, ids);
    const checks = o.checks === undefined ? undefined : parseChecks(o.checks);
    return (rec) => {
      requireLock(rec);
      rec.style = style;
      rec.glossary = glossary;
      if (checks) rec.checks = checks;
      if (family !== undefined) rec.family = family;
      // A character that goes is no longer a hero of the family profile.
      else if (rec.family) rec.family = { ...rec.family, heroes: rec.family.heroes.filter((h) => ids.has(h)) };
      const old = new Map(rec.cast.map((c) => [c.id, c]));
      rec.cast = cast.map((c) => ({ sheet: null, sheetApproved: false, previousSheet: null, ...old.get(c.id), ...c }));
      for (const p of rec.pages) if (p.scene) p.scene.cast = p.scene.cast.filter((x) => ids.has(x));
    };
  });

const putScene = (call: Call) =>
  write(call, "book.scene", (o) => {
    const n = pageNumber(call.args[0]);
    const prompt = str(o.prompt, "prompt", 1, L.prompt);
    const alt = str(o.alt, "alt", 1, L.alt);
    const cast = [...new Set(strings(o.cast ?? [], "cast", L.cast, 24))];
    return (rec) => {
      requireLock(rec);
      const page = findPage(rec, n);
      for (const c of cast)
        if (!rec.cast.some((x) => x.id === c)) throw new HttpError(400, `"${c}" is not a character of this book`);
      page.scene = { prompt, alt, cast, forText: hashOf(page) };
    };
  });

const putCastApproval = (call: Call) =>
  write(call, "book.cast", (o) => {
    const id = castId(call.args[0]);
    if (typeof o.approved !== "boolean") bad("approved must be true or false");
    const approved = o.approved;
    return (rec) => {
      requireLock(rec);
      const c = findCast(rec, id);
      if (approved && !c.sheet) throw new HttpError(409, "draw the sheet first");
      c.sheetApproved = approved;
    };
  });

const putSheet = (call: Call) =>
  write(call, "book.sheet", (o) => {
    const id = castId(call.args[0]);
    if (o.usePrevious !== true) bad("usePrevious must be true");
    return (rec) => {
      requireLock(rec);
      const c = findCast(rec, id);
      if (!c.previousSheet) throw new HttpError(409, "there is no earlier sheet to go back to");
      [c.sheet, c.previousSheet] = [c.previousSheet, c.sheet];
      c.sheetApproved = false;
    };
  });

const putPicture = (call: Call) =>
  write(call, "book.picture", (o) => {
    const n = pageNumber(call.args[0]);
    const target = o.target;
    if (target !== "image" && target !== "coloring") bad('target must be "image" or "coloring"');
    const { accepted, usePrevious } = o;
    if (accepted !== undefined && typeof accepted !== "boolean") bad("accepted must be true or false");
    if (usePrevious !== undefined && usePrevious !== true) bad("usePrevious must be true");
    if (accepted === undefined && usePrevious === undefined) bad("send accepted or usePrevious");
    if (target === "coloring" && accepted !== undefined) bad("a coloring page is replaced, not accepted");
    return (rec) => {
      requireLock(rec);
      const page = findPage(rec, n);
      const img = page.image;
      if (target === "coloring") {
        const col = page.coloring;
        if (!img?.accepted) throw new HttpError(409, "accept the picture first");
        if (!col?.previous) throw new HttpError(409, "there is no earlier coloring page to go back to");
        [col.file, col.previous] = [col.previous, col.file];
        return;
      }
      if (usePrevious) {
        if (!img?.previous) throw new HttpError(409, "there is no earlier picture to go back to");
        [img.file, img.previous] = [img.previous, img.file];
        img.accepted = false;
      }
      if (typeof accepted === "boolean") {
        if (!img) throw new HttpError(409, "this page has no picture yet");
        img.accepted = accepted;
      }
    };
  });

function runRequest(o: Record<string, unknown>): BookRunRequest {
  const stage = STAGES.find((s) => s === o.stage) ?? bad(`stage must be one of ${STAGES.join(", ")}`);
  const req: BookRunRequest = { stage };
  if (o.pages !== undefined) {
    const pages = items(o.pages, "pages", L.maxPages + 1, (n) => whole(n, 0, 999, "pages must be page numbers"));
    req.pages = [...new Set(pages)];
  }
  if (o.cast !== undefined) {
    const cast = items(o.cast, "cast", L.cast, (c) =>
      typeof c === "string" && CAST_ID.test(c) ? c : bad("cast must be character ids"),
    );
    req.cast = [...new Set(cast)];
  }
  if (o.redo !== undefined) {
    if (typeof o.redo !== "boolean") bad("redo must be true or false");
    req.redo = o.redo;
  }
  if (o.note !== undefined && o.note !== "") req.note = str(o.note, "note", 1, L.note);
  return req;
}

async function postRun({ ctx, req, id }: Call): Promise<CoreResponse> {
  const body = object(ctx.jsonBody(req));
  const request = runRequest(body);
  const rec = await startRun(ctx, id, request, expectedOf(body));
  await auditBook(ctx, "book.run", id);
  return viewOf(ctx, rec, 202);
}

/** The query of an estimate in the shape of a run body: pages=1,2 cast=a,b redo=true. */
function estimateBody(q: Record<string, string>): Record<string, unknown> {
  const list = (v: string | undefined) => (v === undefined || v === "" ? undefined : v.split(","));
  const pages = list(q.pages)?.map((n) => (/^\d{1,3}$/.test(n) ? Number(n) : Number.NaN));
  const redo = q.redo === undefined ? undefined : q.redo === "true" ? true : q.redo === "false" ? false : "bad";
  return { stage: q.stage, pages, cast: list(q.cast), redo };
}

async function getEstimate({ ctx, req, id }: Call): Promise<CoreResponse> {
  const request = runRequest(estimateBody(req.query));
  const rec = await loadProject(ctx, id);
  checkNamed(rec, request);
  const { usd, items: count } = estimateStage(rec, request, modelOf(ctx.env));
  return jsonResponse(200, { usd, items: count });
}

/** Draft pictures and sheets only, by exact pattern: images/<name>, coloring/<name>, sheets/<cast>-<hash8>.png. */
async function getFile({ ctx, id, args }: Call): Promise<CoreResponse> {
  const [kind, name] = args;
  const ok =
    kind === "sheets" ? SHEET_NAME.test(name) : (kind === "images" || kind === "coloring") && PICTURE_NAME.test(name);
  if (!ok) throw new HttpError(404, "not found");
  await loadProject(ctx, id);
  // A page made from the published book (from-published) has its picture only in the pool until it is redrawn.
  const got =
    (await ctx.stores.files.get("books", id, `draft/${kind}/${name}`)) ??
    (kind === "sheets" ? null : await ctx.stores.files.get("books", id, `pool/${kind}/${name}`));
  if (!got) throw new HttpError(404, "not found");
  return fileResponse(got.bytes, IMAGE_TYPES[name.slice(name.lastIndexOf(".") + 1)] ?? "application/octet-stream");
}

/** The draft as a reader book (contract: book-engine.md, HTTP); pictures load through the draft file route. */
async function getPreview({ ctx, id }: Call): Promise<CoreResponse> {
  const res = jsonResponse(200, await previewBook(ctx.stores.files, await loadProject(ctx, id)));
  return { ...res, headers: { ...res.headers, "cache-control": "private, no-store", "x-robots-tag": "noindex" } };
}

type Handler = (call: Call) => Promise<CoreResponse>;
type Action = "from-published" | "check" | "publish" | "restore";
const publishing =
  (action: Action): Handler =>
  async ({ ctx, req, id }) => {
    // book-publish.ts takes the admin context; every project route runs under it (see handleAdmin).
    const r = await handleBookPublish(ctx as Parameters<typeof handleBookPublish>[0], req, id, action);
    // A new project comes back as the whole view, so the page needs no second request.
    if (action === "from-published" && r.status === 201) return viewOf(ctx, await loadProject(ctx, id), 201);
    return r;
  };

/** `:id` is the book id, `:n` a page number, `:c` a character id, `*` any one part (checked by the handler). */
const ROUTES: Array<[string, string, Handler]> = [
  ["GET", ":id", getProject],
  ["PUT", ":id", putDetails],
  ["DELETE", ":id", deleteProject],
  ["POST", ":id/from-published", publishing("from-published")],
  ["PUT", ":id/manuscript", putManuscript],
  ["PUT", ":id/brief", putBrief],
  ["PUT", ":id/outline", putOutline],
  ["PUT", ":id/pages", putPages],
  ["PUT", ":id/pages/:n", putPageWords],
  ["PUT", ":id/pages/:n/approval", putPageApproval],
  ["PUT", ":id/setup", putSetup],
  ["PUT", ":id/pages/:n/scene", putScene],
  ["PUT", ":id/cast/:c/approval", putCastApproval],
  ["PUT", ":id/pages/:n/picture", putPicture],
  ["PUT", ":id/cast/:c/sheet", putSheet],
  ["POST", ":id/run", postRun],
  ["GET", ":id/estimate", getEstimate],
  ["GET", ":id/files/*/*", getFile],
  ["GET", ":id/preview/book.json", getPreview],
  ["GET", ":id/check", publishing("check")],
  ["POST", ":id/publish", publishing("publish")],
  ["POST", ":id/restore", publishing("restore")],
];

function matchRoute(pattern: string, parts: string[]): string[] | null {
  const want = pattern.split("/");
  if (want.length !== parts.length) return null;
  const out: string[] = [];
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(":") || want[i] === "*") out.push(parts[i]);
    else if (want[i] !== parts[i]) return null;
  }
  return out;
}

/** `rest` is the path after "projects", without a leading slash ("" = the collection). */
export async function handleAdminProjects(ctx: ProjectContext, req: CoreRequest, rest: string): Promise<CoreResponse> {
  const method = req.method.toUpperCase();
  const parts = rest === "" ? [] : rest.split("/");
  if (parts.some((p) => p === "")) throw new HttpError(404, "not found");
  if (parts.length === 0) {
    if (method === "GET") return listProjects(ctx);
    if (method === "POST") return createProject(ctx, req);
    throw new HttpError(404, "not found");
  }
  for (const [m, pattern, handler] of ROUTES) {
    if (m !== method) continue;
    const args = matchRoute(pattern, parts);
    if (!args) continue;
    const [id, ...more] = args;
    if (!BOOK_ID.test(id)) throw new HttpError(400, "bad book id");
    return handler({ ctx, req, id, args: more });
  }
  throw new HttpError(404, "not found");
}
