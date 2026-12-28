// Family book wizard: the local API (routes of docs/family-book/ux-api.md) as a Connect-style handler.
// Dev only: mounted by scripts/create-api/vite-plugin.mjs on the Vite dev server. Plain Node, no dependencies
// beyond scripts/family/*. The handler never reads .env: real runs are done by `node scripts/family/book.mjs`,
// which loads its own settings; the handler only sees the `env` it is given.
//
// Folders (repoRoot = the repository, or a temp folder in tests):
//   family-test/<id>/            family.json, photos/<personId>/<n>.jpg|png, .wizard.json (the marker)
//   orders-work/<id>/            the pipeline's work files (state.json, descriptions.json, sheets/, ...)
//   public/orders/<id>/          the order book and its reader copies
//   family-test/.waitlist/       the waiting list: w-<hash>.json rows and v-<list>-<variant>-<day>.json counters
// An order the wizard did not create has no marker and is invisible here.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { BOOK_ID, DEFAULT_BOOK_ID, localBookFile } from "../book-paths.mjs";
import { redactKeys } from "../family/lib.mjs";
import { orderPaths, personalizedPages, readerFileName, validateFamily } from "../family/order.mjs";
import { PROGRESS_FILE, readRunCurrent } from "../family/progress-file.mjs";

export const MAX_SHEET_REDOS = 3;
export const MAX_PAGE_REDOS = 2;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_CAP_USD = 500;
const DEFAULT_CAP_USD = 20;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PERSON_ID = /^[a-z][a-z0-9-]{0,23}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
const KINDS = ["photos", "sheets", "images", "coloring", "masters"];
const UNTILS = ["descriptions", "sheets", "book"];
const STEPS = [
  "start",
  "family",
  "photos",
  "describe",
  "characters",
  "dedication",
  "summary",
  "progress",
  "review",
  "delivery",
];
const MARKER = ".wizard.json";
const SUPPORT_THREAD_ID = /^[a-z0-9]{20,40}$/;
const SUPPORT_SUBJECT_MAX = 120;
const SUPPORT_BODY_MAX = 4000;
const SUPPORT_MAX_ENTRIES = 200;
const SUPPORT_HOURLY_LIMIT = 10;
const SUPPORT_JSON_BYTES = 16 * 1024;
const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const BOOK_SEGMENT = /^[A-Za-z0-9._-]+$/;
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };
const BOOK_TYPES = { ...TYPES, json: "application/json", webp: "image/webp" };
const WAITLIST_JSON_BYTES = 16 * 1024;
const WAITLIST_RATE_DEFAULT = 10; // join and answers together, per remote address per hour
const WAITLIST_VISIT_RATE = 30;
const WAITLIST_TOKEN_MS = 24 * 60 * 60 * 1000;
const WAITLIST_TOKEN = /^(w-[0-9a-f]{64})\.([A-Za-z0-9_-]{32})$/;
const WAITLIST_ID = /^(w-[0-9a-f]{64}|v-[a-z0-9-]+-[a-z]-\d{4}-\d{2}-\d{2})$/;
const WAITLIST_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Commented duplicate of the waiting-list constants in src/create/api-types.ts (this plain .mjs cannot import the
// TypeScript file). tests/unit/create-api-waitlist.test.ts asserts they are equal.
export const WAITLIST_LISTS = ["family-books-2027"];
export const WAITLIST_DEFAULT_LIST = "family-books-2027";
export const WAITLIST_VARIANTS = ["a", "b"];
export const WAITLIST_DEFAULT_VARIANT = "a";
export const WAITLIST_CHOICES = {
  situation: ["Parent", "Grandparent", "Teacher (congregation or school)", "Buying a gift", "Other"],
  outcome: [
    "Children who know the feasts and Bible stories",
    "Children who see themselves in the story",
    "Reading time together across generations",
    "A keepsake gift",
    "Other",
  ],
  obstacle: [
    "Hard to find Messianic Jewish children's books",
    "Books that don't fit our faith",
    "Too expensive",
    "No time to read or teach",
    "Other",
  ],
  budget: ["Under $15", "$15–29", "$30–49", "$50 or more"],
  format: ["Read on a screen", "Printed book", "Both"],
  language: ["English", "Hebrew", "Russian", "Spanish", "Other"],
  ages: ["Under 3", "3–5", "6–8", "9–12", "13 or older"],
  stories: [
    "Creation",
    "Noah",
    "Abraham and Sarah",
    "Joseph",
    "Moses and the Exodus (Passover)",
    "Ruth",
    "David",
    "Esther (Purim)",
    "Daniel",
    "The Maccabees (Hanukkah)",
    "The life of Yeshua",
    "The feasts (Sukkot, Shavuot, …)",
    "Other",
  ],
};
export const WAITLIST_LIMITS = {
  email: 254,
  other: 100,
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  anything_else: 1000,
};
const WAITLIST_MULTI = ["language", "ages", "stories"];

const ESTIMATE =
  /Estimated cost from scratch: \$([0-9]+(?:\.[0-9]+)?) \(worst case with redraws \$([0-9]+(?:\.[0-9]+)?)\); cap \$([0-9]+(?:\.[0-9]+)?)/;

class HttpError extends Error {
  constructor(status, message, problems) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** True when the path is strictly inside base (both resolved). */
export function inside(base, target) {
  const b = resolve(base);
  const t = resolve(target);
  return t.startsWith(b.endsWith(sep) ? b : b + sep);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The list and variant of a waiting-list call; unknown values fall back to the defaults. */
const waitlistSource = (body) => ({
  list: WAITLIST_LISTS.includes(body?.list) ? body.list : WAITLIST_DEFAULT_LIST,
  variant: WAITLIST_VARIANTS.includes(body?.variant) ? body.variant : WAITLIST_DEFAULT_VARIANT,
});

/** The stored form of the answers, and what is wrong with them (the contract's validation). */
function checkAnswers(input) {
  const problems = [];
  const answers = {};
  if (!isObject(input)) return { answers, problems: ["answers must be an object"] };
  const known = new Set(["anything_else"]);
  for (const [field, choices] of Object.entries(WAITLIST_CHOICES)) {
    known.add(field);
    const value = input[field];
    let chosen;
    if (WAITLIST_MULTI.includes(field)) {
      const ok =
        Array.isArray(value) &&
        value.length > 0 &&
        new Set(value).size === value.length &&
        value.every((v) => choices.includes(v));
      if (!ok) problems.push(`${field} must be a list of its choices, without repeats`);
      chosen = ok ? value : [];
    } else {
      if (!choices.includes(value)) problems.push(`${field} must be one of its choices`);
      chosen = [value];
    }
    answers[field] = value;
    if (!choices.includes("Other")) continue;
    const otherField = `${field}_other`;
    known.add(otherField);
    const other = input[otherField];
    if (other === undefined) continue;
    const text = typeof other === "string" ? other.trim() : "";
    if (!chosen.includes("Other")) problems.push(`${otherField} is only allowed with "Other"`);
    else if (text.length < 1 || text.length > WAITLIST_LIMITS.other)
      problems.push(`${otherField} must be 1 to ${WAITLIST_LIMITS.other} characters`);
    else answers[otherField] = text;
  }
  const more = input.anything_else;
  if (more !== undefined) {
    if (typeof more !== "string" || more.length > WAITLIST_LIMITS.anything_else)
      problems.push(`anything_else must be text of at most ${WAITLIST_LIMITS.anything_else} characters`);
    else if (more.trim()) answers.anything_else = more.trim();
  }
  if (Object.keys(input).some((k) => !known.has(k))) problems.push("answers has an unknown field");
  return { answers, problems };
}

/** The path, after checking it stays inside base. Throws a 404 otherwise. */
export function safeJoin(base, ...parts) {
  const target = resolve(join(base, ...parts));
  if (!inside(base, target)) throw new HttpError(404, "not found");
  return target;
}

/** Parses the dry run's cost line; null when it is not there. */
export function parseEstimate(text) {
  const m = ESTIMATE.exec(String(text ?? ""));
  if (!m) return null;
  const [expectedUsd, worstUsd, capUsd] = [m[1], m[2], m[3]].map(Number);
  if (![expectedUsd, worstUsd, capUsd].every(Number.isFinite)) return null;
  return { expectedUsd, worstUsd, capUsd };
}

/** True when the request comes from a local page: Host is localhost, 127.0.0.1 or [::1], and any Origin is http:// that host. */
export function isLocalRequest(req) {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && String(origin).toLowerCase() !== `http://${host}`) return false;
  return true;
}

function setCommon(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  setCommon(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(text));
  res.end(text);
}

function sendError(res, status, error, problems) {
  sendJson(res, status, problems ? { error, problems } : { error });
}

function sendNoContent(res) {
  setCommon(res);
  res.statusCode = 204;
  res.end();
}

/** Serves one regular file (never a symlink) with its content type; no-store. Returns false when it is not a file. */
export function serveFile(res, file, contentType, extraHeaders = {}) {
  let st;
  try {
    st = lstatSync(file);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  const data = readFileSync(file);
  setCommon(res);
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", data.length);
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(data);
  return true;
}

/** The content type for a file name made of letters, digits and . _ - (images only). */
export function imageType(name) {
  return TYPES[String(name).split(".").pop().toLowerCase()] ?? null;
}

async function readBody(req, limit) {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw new HttpError(413, "the upload is too big");
  }
  const chunks = [];
  let total = 0;
  let over = false;
  await new Promise((done, fail) => {
    req.on("data", (chunk) => {
      if (over) return;
      total += chunk.length;
      if (total > limit) {
        over = true;
        chunks.length = 0;
        // answered at once; the handler destroys the stream after the answer (no draining of the rest)
        fail(Object.assign(new HttpError(413, "the upload is too big"), { destroy: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", done);
    req.on("error", fail);
    req.on("aborted", () => fail(new HttpError(400, "the upload was cut off")));
  });
  if (over) throw new HttpError(413, "the upload is too big");
  return Buffer.concat(chunks);
}

async function readJsonBody(req, limit = MAX_JSON_BYTES, tooBig = "the upload is too big") {
  const type = String(req.headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json") {
    req.resume();
    throw new HttpError(415, "send the body as application/json");
  }
  let raw;
  try {
    raw = await readBody(req, limit);
  } catch (e) {
    if (e instanceof HttpError && e.status === 413) e.message = tooBig;
    throw e;
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new HttpError(400, "the body is not valid JSON");
  }
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

function photoKind(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "png";
  return null;
}

/**
 * The handler. runner: { start, estimate, isRunning, logTail } (runner.mjs or fake-runner.mjs).
 * Calls next() for paths that are not under /api/.
 */
export function createApiHandler({ repoRoot, runner, now = Date.now, env = process.env }) {
  const root = resolve(repoRoot);
  const famRoot = join(root, "family-test");
  const workRoot = join(root, "orders-work");
  const pubRoot = join(root, "public", "orders");
  const famDir = (id) => join(famRoot, id);
  const markerFile = (id) => join(famDir(id), MARKER);
  const urlOf = (id, tail) => `/api/orders/${id}/${tail}`;
  const secrets = () => [env.ANTHROPIC_FOUNDRY_API_KEY, env.AZURE_IMAGE_API_KEY];

  // One lock per order for the routes that start, estimate or delete: a loser waits its turn and then sees the new state.
  const locks = new Map();
  const withLock = (id, fn) => {
    const prev = locks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    locks.set(id, tail);
    tail.then(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    return next;
  };

  const readMarker = (id) => {
    const m = readJsonFile(markerFile(id), null);
    return isObject(m) ? m : null;
  };
  const writeMarker = (id, m) => writeJsonFile(markerFile(id), m);

  const envCap = () => {
    const n = Number(env.FAMILY_ORDER_CAP);
    return env.FAMILY_ORDER_CAP !== undefined && env.FAMILY_ORDER_CAP !== "" && Number.isFinite(n) && n > 0
      ? n
      : DEFAULT_CAP_USD;
  };

  // ------------------------------------------------------------ views

  function runView(id, marker) {
    const paths = orderPaths(root, id);
    const state = readJsonFile(paths.stateFile, null);
    const running = runner.isRunning(id);
    const status = running ? "running" : String(state?.status ?? "");
    let kind = "idle";
    if (running) kind = "running";
    else if (status === "done") kind = "done";
    else if (status.startsWith("stopped")) kind = "stopped";
    else if (status === "failed" || status === "validation failed" || status === "pdf failed") kind = "failed";
    const lines = (runner.logTail(id, 20) ?? []).map((l) => redactKeys(l, secrets()));
    const startedAt = typeof marker.lastRun?.at === "string" ? marker.lastRun.at : null;
    // Stored steps are not used: they carry over from earlier runs and say "done" during a redo.
    const current =
      kind === "running" ? readRunCurrent(readJsonFile(join(paths.workDir, PROGRESS_FILE), null), {}, startedAt) : null;
    return {
      state: kind,
      status,
      steps: isObject(state?.steps) ? state.steps : {},
      logTail: lines,
      until: marker.lastRun?.until ?? null,
      startedAt,
      current,
      redoPages:
        Array.isArray(marker.lastRun?.redo?.pages) && marker.lastRun.redo.pages.length
          ? marker.lastRun.redo.pages.filter((n) => Number.isInteger(n))
          : null,
    };
  }

  // The number of pages that get a family picture, from the foundation book (re-read when the file changes).
  const foundationCaches = new Map();
  function pagesTotal(baseBook = DEFAULT_BOOK_ID) {
    const file = localBookFile(root, baseBook);
    const foundationCache = foundationCaches.get(baseBook) ?? { mtimeMs: -1, total: null };
    let st;
    try {
      st = statSync(file);
    } catch {
      return null;
    }
    if (st.mtimeMs !== foundationCache.mtimeMs) {
      const book = readJsonFile(file, null);
      let total = null;
      try {
        total = isObject(book) ? personalizedPages(book).length : null;
      } catch {
        total = null;
      }
      foundationCaches.set(baseBook, { mtimeMs: st.mtimeMs, total });
      return total;
    }
    return foundationCache.total;
  }

  function photosOf(id, people) {
    const out = {};
    const photoRoot = join(famDir(id), "photos");
    for (const p of people) {
      if (typeof p?.id !== "string" || !PERSON_ID.test(p.id)) continue;
      const list = [];
      const dir = join(photoRoot, p.id);
      if (existsSync(dir)) {
        for (const f of readdirSync(dir).sort()) {
          const m = /^([1-3])\.(jpg|png)$/.exec(f);
          if (!m) continue;
          let st;
          try {
            st = statSync(join(dir, f));
          } catch {
            continue;
          }
          list.push({
            n: Number(m[1]),
            url: urlOf(id, `files/photos/${p.id}-${m[1]}.${m[2]}?v=${Math.round(st.mtimeMs)}`),
            bytes: st.size,
          });
        }
      }
      out[p.id] = list;
    }
    return out;
  }

  function shareView(marker) {
    const s = marker?.share;
    return isObject(s) && typeof s.token === "string" && SHARE_TOKEN.test(s.token) && typeof s.createdAt === "string"
      ? { url: `/?share=${s.token}`, createdAt: s.createdAt }
      : null;
  }

  const baseBookOf = (marker) =>
    typeof marker?.baseBook === "string" && BOOK_ID.test(marker.baseBook) ? marker.baseBook : DEFAULT_BOOK_ID;

  // Every stored catalog record: catalog/*.json under STORE_FS_ROOT (the API's fs store layout); null when the store
  // cannot be read. A corrupt file fails the whole read, as the hosted fs adapter's list() does.
  function storedCatalog() {
    try {
      const dir = resolve(env.STORE_FS_ROOT || ".api-data", "catalog");
      return readdirSync(dir)
        .filter((n) => n.endsWith(".json") && BOOK_ID.test(n.slice(0, -5)))
        .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")))
        .filter((e) => isObject(e) && typeof e.id === "string" && BOOK_ID.test(e.id))
        .map(({ etag, ...entry }) => entry); // the same shape as the hosted view(): no etag
    } catch {
      return null;
    }
  }

  // The published catalog. No book is built in: with an empty or unreadable store the library lists nothing
  // ("No books yet.").
  function catalogList() {
    const all = storedCatalog();
    if (!all || all.length === 0) return { books: [], source: "built-in" };
    const books = all.filter((e) => e.status === "published");
    books.sort(
      (a, b) =>
        (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0),
    );
    return { books, source: "database" };
  }

  // Local dev only: Hanukkah (the test copy, or a pulled book) can be personalized unless the store has its own record
  // of it, whatever its status; that record wins.
  function canPersonalize(baseBook) {
    const stored = storedCatalog() ?? [];
    const own = stored.find((e) => e.id === baseBook);
    if (own) return own.status === "published" && own.personalizable === true;
    return baseBook === DEFAULT_BOOK_ID;
  }

  function buildView(id) {
    const marker = readMarker(id);
    const paths = orderPaths(root, id);
    const fam = readJsonFile(join(famDir(id), "family.json"), null);
    const people = Array.isArray(fam?.people) ? fam.people : [];

    let checks = null;
    const rawChecks = readJsonFile(join(paths.workDir, "photo-checks.json"), null);
    if (isObject(rawChecks)) {
      checks = {};
      for (const [pid, list] of Object.entries(rawChecks)) {
        if (!Array.isArray(list)) continue;
        checks[pid] = list.flatMap((e) => {
          const m = /^([1-3])\.(jpg|png)$/.exec(basename(String(e?.file ?? "")));
          return m
            ? [
                {
                  n: Number(m[1]),
                  usable: e.usable === true,
                  problems: Array.isArray(e.problems) ? e.problems.map(String) : [],
                },
              ]
            : [];
        });
      }
    }

    let descriptions = null;
    const rawDesc = readJsonFile(paths.descriptionsFile, null);
    if (isObject(rawDesc)) {
      descriptions = {};
      for (const [pid, d] of Object.entries(rawDesc)) {
        if (isObject(d) && typeof d.description === "string")
          descriptions[pid] = { description: d.description, edited: d.edited === true };
      }
    }

    let sheets = null;
    for (const p of people) {
      if (typeof p?.id !== "string" || !PERSON_ID.test(p.id)) continue;
      for (const ext of ["png", "jpg"]) {
        const file = join(paths.sheetsDir, `${p.id}.${ext}`);
        if (!existsSync(file)) continue;
        const meta = readJsonFile(join(paths.sheetsDir, `${p.id}.json`), {});
        sheets ??= {};
        sheets[p.id] = {
          url: urlOf(id, `files/sheets/${p.id}.${ext}?v=${Math.round(statSync(file).mtimeMs)}`),
          mode:
            meta.mode === "reference" ? "reference" : meta.mode === "described" ? "described" : (p.mode ?? "described"),
          redos: Number(marker.sheetRedos?.[p.id]) || 0,
        };
        break;
      }
    }

    let pages = null;
    const rawPages = readJsonFile(join(paths.workDir, "pages.json"), null);
    if (isObject(rawPages?.pages)) {
      pages = Object.keys(rawPages.pages)
        .filter((k) => /^\d+$/.test(k))
        .map(Number)
        .sort((a, b) => a - b)
        .map((number) => {
          const rec = rawPages.pages[String(number)] ?? {};
          const file = typeof rec.file === "string" && FILE_NAME.test(rec.file) ? rec.file : null;
          let imageUrl = null;
          let drawnAt = null;
          if (file) {
            // The reader copy (at most 400 KB) has its own name (a .png master gets a .jpg copy); else the master.
            // A master newer than its reader copy (a page just drawn again, before the reader-copies stage) wins,
            // served from the masters folder only (kind "masters"), so the new picture shows at once.
            let readerName = null;
            try {
              readerName = readerFileName("image", file);
            } catch {
              /* no extension: no reader copy */
            }
            const mtime = (path) => {
              try {
                return statSync(path).mtimeMs;
              } catch {
                return null;
              }
            };
            const reader = [readerName, file]
              .filter(Boolean)
              .map((n) => [n, mtime(join(paths.imagesDir, n))])
              .find(([, t]) => t !== null);
            const masterTime = mtime(join(paths.masterImagesDir, file));
            let hit = null;
            if (reader && (masterTime === null || masterTime <= reader[1])) hit = ["images", reader[0], reader[1]];
            else if (masterTime !== null) hit = [reader ? "masters" : "images", file, masterTime];
            if (hit) {
              imageUrl = urlOf(id, `files/${hit[0]}/${hit[1]}?v=${Math.round(hit[2])}`);
              drawnAt = new Date(hit[2]).toISOString();
            }
          }
          return {
            number,
            imageUrl,
            drawnAt,
            needsHuman: rec.needsHuman === true,
            problems: Array.isArray(rec.problems) ? rec.problems.map(String) : [],
            redos: Number(marker.pageRedos?.[String(number)]) || 0,
          };
        });
    }

    const ledger = readJsonFile(join(paths.workDir, "ledger.json"), {});
    return {
      orderId: id,
      step: STEPS.includes(marker.step) ? marker.step : "start",
      family: {
        people,
        titleLine: typeof fam?.titleLine === "string" ? fam.titleLine : null,
        dedication: typeof fam?.dedication === "string" ? fam.dedication : null,
      },
      photos: photosOf(id, people),
      checks,
      descriptions,
      sheets,
      pages,
      pagesTotal: pagesTotal(baseBookOf(marker)),
      run: runView(id, marker),
      cost: {
        spentUsd: Number(ledger.spentUsd) || 0,
        capUsd: Number(marker.capUsd) > 0 ? Number(marker.capUsd) : envCap(),
      },
      readerUrl: existsSync(paths.bookFile) ? `/?order=${id}` : null,
      pdfUrl: existsSync(paths.pdfFile) ? urlOf(id, "pdf") : null,
      share: shareView(marker),
      baseBook: baseBookOf(marker),
    };
  }

  // ------------------------------------------------------------ helpers

  const requireFamily = (id) => {
    const fam = readJsonFile(join(famDir(id), "family.json"), null);
    if (!isObject(fam) || !Array.isArray(fam.people) || fam.people.length === 0)
      throw new HttpError(400, "save the family first");
    return fam;
  };

  const requirePerson = (id, personId) => {
    if (!PERSON_ID.test(personId)) throw new HttpError(400, "bad person id");
    const fam = readJsonFile(join(famDir(id), "family.json"), null);
    if (!Array.isArray(fam?.people) || !fam.people.some((p) => p?.id === personId))
      throw new HttpError(404, "unknown person");
    return fam;
  };

  const notRunning = (id) => {
    if (runner.isRunning(id)) throw new HttpError(409, "a run is in progress; wait for it to finish");
  };

  function removeEntriesFor(id, personId, files, dropDescription) {
    const paths = orderPaths(root, id);
    const checksFile = join(paths.workDir, "photo-checks.json");
    const checks = readJsonFile(checksFile, null);
    if (isObject(checks) && Array.isArray(checks[personId])) {
      const gone = new Set(files.map((f) => resolve(f)));
      checks[personId] = checks[personId].filter((e) => !gone.has(resolve(String(e?.file ?? ""))));
      writeJsonFile(checksFile, checks);
    }
    if (dropDescription) {
      const desc = readJsonFile(paths.descriptionsFile, null);
      if (isObject(desc) && isObject(desc[personId]) && desc[personId].edited !== true) {
        delete desc[personId];
        writeJsonFile(paths.descriptionsFile, desc);
      }
    }
  }

  async function learnEstimate(id, marker) {
    const text = await runner.estimate(id, { capUsd: marker.capUsd });
    const est = parseEstimate(text);
    if (!est) throw new HttpError(502, "could not read the estimate");
    if (!(Number(marker.capUsd) > 0)) {
      marker.capUsd = est.capUsd;
      writeMarker(id, marker);
    }
    return est;
  }

  // ------------------------------------------------------------ routes

  async function createOrder(req, res) {
    const body = await readJsonBody(req);
    if (!isObject(body) || body.consent !== true || body.adult !== true)
      throw new HttpError(400, "consent and adult must both be true");
    const hasTerms = body.termsVersion !== undefined;
    if (
      hasTerms &&
      (typeof body.termsVersion !== "string" || body.termsVersion.trim() === "" || body.termsVersion.length > 40)
    )
      throw new HttpError(400, "termsVersion must be a non-empty string of at most 40 characters");
    const explicit = body.baseBook !== undefined && body.baseBook !== null;
    const baseBook = explicit ? body.baseBook : DEFAULT_BOOK_ID;
    if (!canPersonalize(baseBook)) throw new HttpError(400, "this book cannot be personalized");
    mkdirSync(famRoot, { recursive: true });
    for (let tries = 0; tries < 20; tries++) {
      const id = `fam-${randomBytes(4).toString("hex")}`;
      if ([famDir(id), join(workRoot, id), join(pubRoot, id)].some(existsSync)) continue;
      try {
        mkdirSync(famDir(id));
      } catch {
        continue;
      }
      writeMarker(id, {
        version: 1,
        createdAt: new Date(now()).toISOString(),
        step: "start",
        ...(hasTerms ? { termsVersion: body.termsVersion } : {}),
        ...(explicit ? { baseBook } : {}), // only a chosen book is recorded; the rest keep today's shape
        sheetRedos: {},
        pageRedos: {},
      });
      return sendJson(res, 201, buildView(id));
    }
    throw new HttpError(500, "could not make an order id");
  }

  function putFamily(res, id, body) {
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    notRunning(id);
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    const fam = { consent: true, orderId: id, people: body.people };
    const chosen = readMarker(id)?.baseBook;
    if (typeof chosen === "string") fam.baseBook = baseBookOf({ baseBook: chosen }); // only when the client sent one
    for (const key of ["titleLine", "dedication"]) {
      if (body[key] !== undefined && body[key] !== null && body[key] !== "") fam[key] = body[key];
    }
    const check = validateFamily(fam);
    if (!check.ok) throw new HttpError(400, "the family is not valid", check.problems);
    const keep = new Set(fam.people.map((p) => p.id));
    const photoRoot = join(famDir(id), "photos");
    if (existsSync(photoRoot)) {
      for (const name of readdirSync(photoRoot)) {
        if (keep.has(name) || !PERSON_ID.test(name)) continue;
        const dir = resolve(photoRoot, name);
        if (dirname(dir) === resolve(photoRoot) && inside(photoRoot, dir))
          rmSync(dir, { recursive: true, force: true });
      }
    }
    writeJsonFile(join(famDir(id), "family.json"), fam);
    sendJson(res, 200, buildView(id));
  }

  function putStep(res, id, body) {
    if (!isObject(body) || !STEPS.includes(body.step)) throw new HttpError(400, "unknown step");
    const marker = readMarker(id);
    if (!marker) throw new HttpError(404, "unknown order");
    marker.step = body.step;
    writeMarker(id, marker);
    setCommon(res);
    res.statusCode = 204;
    res.end();
  }

  async function readPhoto(req, id, personId, nText) {
    if (!/^[1-3]$/.test(nText)) throw new HttpError(400, "n must be 1, 2 or 3");
    requirePerson(id, personId);
    const type = String(req.headers["content-type"] ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (type !== "image/jpeg" && type !== "image/png") {
      req.resume();
      throw new HttpError(415, "send a JPEG or PNG photo");
    }
    const data = await readBody(req, MAX_PHOTO_BYTES);
    if (data.length === 0) throw new HttpError(400, "the photo is empty");
    const kind = photoKind(data);
    if (!kind || TYPES[kind] !== type) throw new HttpError(415, "the file is not the JPEG or PNG it says it is");
    return { data, kind };
  }

  function putPhoto(res, id, personId, nText, { data, kind }) {
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    requirePerson(id, personId);
    notRunning(id);
    const dir = safeJoin(join(famDir(id), "photos"), personId);
    mkdirSync(dir, { recursive: true });
    const target = safeJoin(dir, `${nText}.${kind}`);
    const other = safeJoin(dir, `${nText}.${kind === "jpg" ? "png" : "jpg"}`);
    rmSync(other, { force: true });
    writeFileSync(target, data);
    removeEntriesFor(id, personId, [target, other], true);
    sendJson(res, 200, buildView(id));
  }

  function deletePhoto(res, id, personId, nText) {
    if (!/^[1-3]$/.test(nText)) throw new HttpError(400, "n must be 1, 2 or 3");
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    requirePerson(id, personId);
    notRunning(id);
    const dir = safeJoin(join(famDir(id), "photos"), personId);
    const files = ["jpg", "png"].map((ext) => safeJoin(dir, `${nText}.${ext}`));
    for (const f of files) rmSync(f, { force: true });
    removeEntriesFor(id, personId, files, true);
    sendJson(res, 200, buildView(id));
  }

  async function getEstimate(res, id) {
    const marker = readMarker(id);
    if (!marker) throw new HttpError(404, "unknown order");
    sendJson(res, 200, await learnEstimate(id, marker));
  }

  async function postRun(res, id, body) {
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    if (!UNTILS.includes(body.until)) throw new HttpError(400, `until must be one of ${UNTILS.join(", ")}`);
    let requestedCap;
    if (body.capUsd !== undefined) {
      if (
        typeof body.capUsd !== "number" ||
        !Number.isFinite(body.capUsd) ||
        body.capUsd <= 0 ||
        body.capUsd > MAX_CAP_USD
      ) {
        throw new HttpError(400, `capUsd must be a number above 0 and at most ${MAX_CAP_USD}`);
      }
      requestedCap = body.capUsd;
    }
    const fam = requireFamily(id);
    const redo = body.redo ?? {};
    if (!isObject(redo)) throw new HttpError(400, "redo must be an object");
    const sheets = redo.sheets === undefined ? [] : redo.sheets;
    const pages = redo.pages === undefined ? [] : redo.pages;
    if (!Array.isArray(sheets) || !sheets.every((s) => typeof s === "string"))
      throw new HttpError(400, "redo.sheets must be a list of person ids");
    if (!Array.isArray(pages) || !pages.every((n) => Number.isInteger(n) && n >= 0))
      throw new HttpError(400, "redo.pages must be a list of page numbers");
    const known = new Set(fam.people.map((p) => p.id));
    for (const s of sheets)
      if (!PERSON_ID.test(s) || !known.has(s))
        throw new HttpError(400, `redo.sheets: "${String(s).slice(0, 30)}" is not a person in this family`);
    const rawPages = readJsonFile(join(orderPaths(root, id).workDir, "pages.json"), null);
    const pageKeys = new Set(Object.keys(isObject(rawPages?.pages) ? rawPages.pages : {}));
    for (const n of pages)
      if (!pageKeys.has(String(n)))
        throw new HttpError(400, `redo.pages: page ${n} is not a personalized page of this order`);
    const sheetList = [...new Set(sheets)];
    const pageList = [...new Set(pages)].sort((a, b) => a - b);
    notRunning(id);

    const marker = readMarker(id);
    if (!marker) throw new HttpError(404, "unknown order");
    marker.sheetRedos = isObject(marker.sheetRedos) ? marker.sheetRedos : {};
    marker.pageRedos = isObject(marker.pageRedos) ? marker.pageRedos : {};
    for (const s of sheetList) {
      if ((Number(marker.sheetRedos[s]) || 0) + 1 > MAX_SHEET_REDOS)
        throw new HttpError(422, `the sheet of "${s}" was already drawn again ${MAX_SHEET_REDOS} times`);
    }
    for (const n of pageList) {
      if ((Number(marker.pageRedos[String(n)]) || 0) + 1 > MAX_PAGE_REDOS)
        throw new HttpError(422, `page ${n} was already drawn again ${MAX_PAGE_REDOS} times`);
    }

    // The cap: a requested one wins and is stored; else the stored one; else the dry run tells it (book.mjs reads .env itself).
    if (requestedCap !== undefined) marker.capUsd = requestedCap;
    else if (!(Number(marker.capUsd) > 0)) await learnEstimate(id, marker);
    const capUsd = Number(marker.capUsd);

    const paths = orderPaths(root, id);
    const hasNewRedo = sheetList.length > 0 || pageList.length > 0;
    let runPages = pageList;
    if (!hasNewRedo) {
      // A continuation re-sends the stored page redo only while the pipeline's state still holds that redo.
      const state = readJsonFile(paths.stateFile, null);
      const stored = marker.lastRun?.redo?.pages;
      if (state?.redo && state.status !== "done" && Array.isArray(stored) && stored.length) runPages = stored;
    }

    for (const s of sheetList) marker.sheetRedos[s] = (Number(marker.sheetRedos[s]) || 0) + 1;
    for (const n of pageList) marker.pageRedos[String(n)] = (Number(marker.pageRedos[String(n)]) || 0) + 1;
    marker.lastRun = {
      until: body.until,
      redo: runPages.length ? { pages: runPages } : {},
      capUsd,
      at: new Date(now()).toISOString(),
    };
    writeMarker(id, marker);

    // A sheet is drawn again by deleting its picture (the .json stays); the pipeline draws the missing one.
    for (const s of sheetList) {
      for (const ext of ["png", "jpg"]) rmSync(safeJoin(paths.sheetsDir, `${s}.${ext}`), { force: true });
    }

    try {
      await runner.start(id, { until: body.until, redo: runPages.length ? { pages: runPages } : undefined, capUsd });
    } catch (e) {
      if (e?.code === "RUNNING") throw new HttpError(409, "a run is in progress; wait for it to finish");
      throw e;
    }
    sendJson(res, 202, runView(id, readMarker(id)));
  }

  function putDescription(res, id, personId, body) {
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    requirePerson(id, personId);
    notRunning(id);
    const text = isObject(body) && typeof body.description === "string" ? body.description.trim() : "";
    if (text.length < 1 || text.length > 600) throw new HttpError(400, "the description must be 1 to 600 characters");
    const paths = orderPaths(root, id);
    const all = readJsonFile(paths.descriptionsFile, {});
    const next = isObject(all) ? all : {};
    next[personId] = { description: text, edited: true };
    writeJsonFile(paths.descriptionsFile, next);
    sendJson(res, 200, buildView(id));
  }

  function getFile(res, id, kind, name) {
    if (!KINDS.includes(kind) || !FILE_NAME.test(name) || name.includes("..")) throw new HttpError(404, "not found");
    const paths = orderPaths(root, id);
    const type = imageType(name);
    if (!type) throw new HttpError(404, "not found");
    let candidates;
    if (kind === "photos") {
      const m = /^(.+)-([1-3])\.(jpg|png)$/.exec(name);
      if (!m || !PERSON_ID.test(m[1])) throw new HttpError(404, "not found");
      candidates = [safeJoin(join(famDir(id), "photos"), m[1], `${m[2]}.${m[3]}`)];
    } else if (kind === "sheets") {
      const m = /^([a-z][a-z0-9-]{0,23})\.(png|jpg)$/.exec(name);
      if (!m) throw new HttpError(404, "not found");
      candidates = [safeJoin(paths.sheetsDir, name)];
    } else if (kind === "masters") {
      candidates = [safeJoin(paths.masterImagesDir, name)];
    } else {
      const reader = kind === "images" ? paths.imagesDir : paths.coloringDir;
      const master = kind === "images" ? paths.masterImagesDir : paths.masterColoringDir;
      candidates = [safeJoin(reader, name), safeJoin(master, name)];
    }
    for (const file of candidates) if (serveFile(res, file, type)) return;
    throw new HttpError(404, "not found");
  }

  function getPdf(res, id) {
    const paths = orderPaths(root, id);
    if (
      !serveFile(res, paths.pdfFile, "application/pdf", {
        "Content-Disposition": `attachment; filename="${baseBookOf(readMarker(id))}-book-${id}.pdf"`,
      })
    ) {
      throw new HttpError(404, "the PDF is not ready yet");
    }
  }

  function deleteOrder(res, id) {
    if (!existsSync(markerFile(id))) throw new HttpError(403, "this order was not made in the wizard");
    notRunning(id);
    for (const [parent, name] of [
      [famRoot, id],
      [workRoot, id],
      [pubRoot, id],
    ]) {
      const target = resolve(parent, name);
      if (dirname(target) !== resolve(parent) || basename(target) !== id || !inside(parent, target)) continue;
      rmSync(target, { recursive: true, force: true });
    }
    setCommon(res);
    res.statusCode = 204;
    res.end();
  }

  // ------------------------------------------------------------ share links

  function postShare(res, id) {
    const marker = readMarker(id);
    if (!marker) throw new HttpError(404, "unknown order");
    if (runner.isRunning(id) || !existsSync(orderPaths(root, id).bookFile))
      throw new HttpError(409, "the book is not finished yet");
    marker.share = { token: randomBytes(24).toString("base64url"), createdAt: new Date(now()).toISOString() };
    writeMarker(id, marker);
    sendJson(res, 200, shareView(marker));
  }

  function deleteShare(res, id) {
    const marker = readMarker(id);
    if (!marker) throw new HttpError(404, "unknown order");
    if (marker.share !== undefined) {
      delete marker.share;
      writeMarker(id, marker);
    }
    setCommon(res);
    res.statusCode = 204;
    res.end();
  }

  /** The order id whose marker holds this token, or null. */
  function orderOfToken(token) {
    if (!SHARE_TOKEN.test(token) || !existsSync(famRoot)) return null;
    for (const name of readdirSync(famRoot)) {
      if (!ORDER_ID.test(name)) continue;
      const t = readMarker(name)?.share?.token;
      if (typeof t === "string" && t === token) return name;
    }
    return null;
  }

  function getShareBook(res, token, parts) {
    const id = orderOfToken(token);
    if (!id) throw new HttpError(404, "not found");
    if (parts.length < 1) throw new HttpError(404, "not found");
    if (parts.length > 4 || parts.some((p) => !BOOK_SEGMENT.test(p) || p === "." || p === ".."))
      throw new HttpError(400, "bad path");
    const name = parts[parts.length - 1];
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    const type = Object.hasOwn(BOOK_TYPES, ext) ? BOOK_TYPES[ext] : undefined;
    if (!type) throw new HttpError(404, "not found");
    const file = safeJoin(join(pubRoot, id), ...parts);
    const headers = {
      "Cache-Control": "private, no-cache",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    };
    if (!serveFile(res, file, type, headers)) throw new HttpError(404, "not found");
  }

  // ------------------------------------------------------------ support messaging

  // One fixed dev user owns every thread. Threads live in family-test/.support/<tid>.json (git-ignored; the dot keeps
  // the folder out of the order list). The single "__support" lock serialises every write, so the rolling-hour count is safe.
  // The test-only reply route exists only when env.FAMILY_UX_FAKE === "1".
  const supportDir = join(famRoot, ".support");
  const supportFile = (tid) => join(supportDir, `${tid}.json`);
  const readThread = (tid) => {
    if (!SUPPORT_THREAD_ID.test(tid)) throw new HttpError(404, "not found");
    const t = readJsonFile(supportFile(tid), null);
    if (!isObject(t) || !Array.isArray(t.messages)) throw new HttpError(404, "not found");
    return t;
  };
  const allThreads = () =>
    !existsSync(supportDir)
      ? []
      : readdirSync(supportDir)
          .filter((f) => f.endsWith(".json") && SUPPORT_THREAD_ID.test(f.slice(0, -5)))
          .flatMap((f) => {
            const t = readJsonFile(join(supportDir, f), null);
            return isObject(t) && Array.isArray(t.messages) ? [t] : [];
          });
  const supportSummary = (t) => ({
    id: t.id,
    subject: t.subject,
    orderId: t.orderId ?? null,
    status: t.status === "closed" ? "closed" : "open",
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    unread: t.unread === true,
  });
  const supportView = (t) => ({
    ...supportSummary(t),
    messages: t.messages.map((m) => ({
      id: m.id,
      at: m.at,
      from: m.from === "support" ? "support" : "customer",
      body: m.body,
    })),
  });
  const newId = () => randomBytes(15).toString("hex"); // 30 lower-case hex characters
  const supportNotice = (text) => console.log(`support notice: ${text}`); // no address, no message text

  function cleanText(value, label, max) {
    if (typeof value !== "string") throw new HttpError(400, `${label} must be text`);
    const v = value.replace(/\r\n/g, "\n").trim();
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v))
      throw new HttpError(400, `${label} has characters that are not allowed`);
    if (v.length < 1 || v.length > max) throw new HttpError(400, `${label} must be 1 to ${max} characters`);
    return v;
  }

  /** 429 when the user already wrote 10 customer messages in the last hour. */
  function checkRate() {
    const since = now() - 60 * 60 * 1000;
    let n = 0;
    for (const t of allThreads())
      for (const m of t.messages) if (m.from === "customer" && Date.parse(m.at) > since) n++;
    if (n >= SUPPORT_HOURLY_LIMIT) throw new HttpError(429, "too many messages; try again later");
  }

  const stamp = () => new Date(now()).toISOString();

  function postSupportThread(res, body) {
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    const subject = cleanText(body.subject, "subject", SUPPORT_SUBJECT_MAX);
    const text = cleanText(body.body, "body", SUPPORT_BODY_MAX);
    let orderId = null;
    if (body.orderId !== undefined && body.orderId !== null) {
      if (typeof body.orderId !== "string") throw new HttpError(400, "orderId must be text");
      if (!ORDER_ID.test(body.orderId) || !readMarker(body.orderId)) throw new HttpError(404, "unknown order");
      orderId = body.orderId;
    }
    checkRate();
    const at = stamp();
    const t = {
      id: newId(),
      subject,
      orderId,
      status: "open",
      createdAt: at,
      updatedAt: at,
      unread: false,
      messages: [{ id: newId(), at, from: "customer", body: text }],
    };
    writeJsonFile(supportFile(t.id), t);
    supportNotice(`new message on thread ${t.id}`);
    sendJson(res, 201, supportView(t));
  }

  function postSupportMessage(res, tid, body) {
    const t = readThread(tid);
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    const text = cleanText(body.body, "body", SUPPORT_BODY_MAX);
    if (t.messages.length >= SUPPORT_MAX_ENTRIES)
      throw new HttpError(409, "this conversation is full; start a new one");
    checkRate();
    const at = stamp();
    t.messages.push({ id: newId(), at, from: "customer", body: text });
    t.status = "open";
    t.updatedAt = at;
    writeJsonFile(supportFile(tid), t);
    supportNotice(`new message on thread ${tid}`);
    sendJson(res, 201, supportView(t));
  }

  function setSupportStatus(res, tid, status) {
    const t = readThread(tid);
    if (t.status !== status) {
      t.status = status;
      t.updatedAt = stamp();
      writeJsonFile(supportFile(tid), t);
    }
    sendJson(res, 200, supportView(t));
  }

  function getSupportThread(res, tid) {
    const t = readThread(tid);
    if (t.unread === true) {
      t.unread = false;
      writeJsonFile(supportFile(tid), t);
    }
    sendJson(res, 200, supportView(t)); // the state after marking it read
  }

  function fakeSupportReply(res, tid, body) {
    const t = readThread(tid);
    const text = cleanText(body?.body, "body", SUPPORT_BODY_MAX);
    if (t.messages.length >= SUPPORT_MAX_ENTRIES)
      throw new HttpError(409, "this conversation is full; start a new one");
    const at = stamp();
    t.messages.push({ id: newId(), at, from: "support", body: text });
    t.updatedAt = at; // an admin reply keeps a closed thread closed
    t.unread = true;
    writeJsonFile(supportFile(tid), t);
    supportNotice(`reply on thread ${tid}`);
    sendJson(res, 201, supportView(t));
  }

  async function supportRoute(req, res, seg, method) {
    const lock = (fn) => withLock("__support", fn);
    // The thread is looked up before the body is read, so an unknown thread is 404 whatever the body is (415/413/400 come after).
    const bodyOf = async (tid) => {
      if (tid !== undefined) {
        try {
          readThread(tid);
        } catch (e) {
          req.resume();
          throw e;
        }
      }
      return readJsonBody(req, SUPPORT_JSON_BYTES, "the body is too big");
    };
    if (seg.length === 2) {
      if (method === "GET")
        return sendJson(
          res,
          200,
          allThreads()
            .sort(
              (a, b) =>
                String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id)),
            )
            .map(supportSummary),
        );
      if (method === "POST") {
        const body = await bodyOf();
        return lock(async () => postSupportThread(res, body));
      }
      throw new HttpError(404, "not found");
    }
    const tid = seg[2];
    if (!SUPPORT_THREAD_ID.test(tid)) throw new HttpError(404, "not found");
    if (seg.length === 3 && method === "GET") return lock(async () => getSupportThread(res, tid));
    if (seg.length === 4 && method === "POST") {
      if (seg[3] === "messages") {
        const body = await bodyOf(tid);
        return lock(async () => postSupportMessage(res, tid, body));
      }
      if (seg[3] === "close") return lock(async () => setSupportStatus(res, tid, "closed"));
      if (seg[3] === "reopen") return lock(async () => setSupportStatus(res, tid, "open"));
      if (seg[3] === "__fake-reply" && env.FAMILY_UX_FAKE === "1") {
        const body = await bodyOf(tid);
        return lock(async () => fakeSupportReply(res, tid, body));
      }
    }
    throw new HttpError(404, "not found");
  }

  // ------------------------------------------------------------ waiting list (anonymous)

  // Only the three public routes; the admin routes are hosted only. Nothing stored is ever sent back.
  const waitlistDir = join(famRoot, ".waitlist");
  const waitlistFile = (id) => {
    if (!WAITLIST_ID.test(id)) throw new HttpError(404, "not found");
    return safeJoin(waitlistDir, `${id}.json`);
  };
  const waitlistHits = new Map(); // "<kind> <address>" -> times of the calls in the last hour; memory only

  /** Counts this call; false when the address already made `limit` calls in the last hour. */
  function takeWaitlistRate(req, kind, limit) {
    const key = `${kind} ${req.socket?.remoteAddress ?? ""}`;
    const at = now();
    const since = at - 60 * 60 * 1000;
    // Forget the addresses with no call in the window, so the map does not grow for good.
    for (const [k, times] of waitlistHits) if (!(times.at(-1) > since)) waitlistHits.delete(k);
    const hits = (waitlistHits.get(key) ?? []).filter((t) => t > since);
    const ok = hits.length < limit;
    if (ok) hits.push(at);
    waitlistHits.set(key, hits);
    return ok;
  }

  const waitlistLimit = () => {
    const n = Number(env.WAITLIST_RATE_LIMIT);
    return Number.isInteger(n) && n > 0 ? n : WAITLIST_RATE_DEFAULT;
  };

  function waitlistJoin(res, body) {
    const secret = randomBytes(24).toString("base64url");
    // Honeypot: the same answer shape, with a row id that matches nothing.
    const trap = body?.website;
    if (trap !== undefined && trap !== null && trap !== "")
      return sendJson(res, 200, { token: `w-${randomBytes(32).toString("hex")}.${secret}` });
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const problems = [];
    if (email.length > WAITLIST_LIMITS.email || !WAITLIST_EMAIL.test(email))
      problems.push("email must be a valid address");
    if (body?.adult !== true) problems.push("adult must be true");
    if (problems.length) throw new HttpError(400, "the sign-up is not valid", problems);
    const id = `w-${sha256(email)}`;
    const file = waitlistFile(id);
    const old = readJsonFile(file, null);
    const { list, variant } = waitlistSource(body);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    const fresh = { id, email, stage: "email", submitted_at: stamp() };
    writeJsonFile(file, {
      ...(isObject(old) ? old : fresh),
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      list_id: list,
      variant,
      tokenHash: sha256(secret),
      tokenExpiresAt: new Date(now() + WAITLIST_TOKEN_MS).toISOString(),
    });
    sendJson(res, 200, { token: `${id}.${secret}` });
  }

  function waitlistAnswers(res, body) {
    // The token is checked before the answers: a bad one is 404 whatever else the body holds.
    const m = WAITLIST_TOKEN.exec(typeof body?.token === "string" ? body.token : "");
    const file = m ? waitlistFile(m[1]) : null;
    const row = file ? readJsonFile(file, null) : null;
    const live =
      typeof row?.tokenHash === "string" &&
      row.tokenHash.length === 64 &&
      timingSafeEqual(Buffer.from(sha256(m[2])), Buffer.from(row.tokenHash)) &&
      Date.parse(row.tokenExpiresAt) > now();
    if (!live) throw new HttpError(404, "not found");
    const { answers, problems } = checkAnswers(body.answers);
    if (Object.keys(body).some((k) => k !== "token" && k !== "answers")) problems.push("the body has an unknown field");
    if (problems.length) throw new HttpError(400, "the answers are not valid", problems);
    writeJsonFile(file, {
      id: row.id,
      email: row.email,
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      list_id: row.list_id,
      variant: row.variant,
      stage: "complete",
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      submitted_at: stamp(),
      ...answers,
    });
    sendNoContent(res);
  }

  function waitlistVisit(res, body) {
    const { list, variant } = waitlistSource(body);
    const date = stamp().slice(0, 10);
    const id = `v-${list}-${variant}-${date}`;
    const file = waitlistFile(id);
    const count = Number(readJsonFile(file, null)?.count) || 0;
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    writeJsonFile(file, { id, list_id: list, variant, date, count: count + 1 });
    sendNoContent(res);
  }

  async function waitlistRoute(req, res, seg, method) {
    res.setHeader("X-Robots-Tag", "noindex");
    const name = seg.length === 1 ? "join" : seg.length === 2 ? seg[1] : "";
    if (method !== "POST" || !["join", "answers", "visit"].includes(name) || seg[1] === "join")
      throw new HttpError(404, "not found");
    const read = () => readJsonBody(req, WAITLIST_JSON_BYTES, "the body is too big");
    const lock = (fn) => withLock("__waitlist", fn);
    if (name === "visit") {
      // Always 204: over the limit, or with a body that cannot be read, nothing is counted.
      if (!takeWaitlistRate(req, "visit", WAITLIST_VISIT_RATE)) {
        req.resume();
        return sendNoContent(res);
      }
      let body;
      try {
        body = await read();
      } catch {
        return sendNoContent(res);
      }
      return lock(async () => waitlistVisit(res, body));
    }
    // Order: 413/415, then the rate limit, then honeypot and validation (so bad JSON waits for the limit too).
    let body;
    let badJson;
    try {
      body = await read();
    } catch (e) {
      if (e.status !== 400) throw e;
      badJson = e;
    }
    if (!takeWaitlistRate(req, "submit", waitlistLimit())) throw new HttpError(429, "too many tries; try again later");
    if (badJson) throw badJson;
    return lock(async () => (name === "join" ? waitlistJoin(res, body) : waitlistAnswers(res, body)));
  }

  // ------------------------------------------------------------ dispatch

  async function route(req, res, pathname) {
    const method = String(req.method ?? "GET").toUpperCase();
    let seg;
    try {
      seg = pathname.slice("/api/".length).split("/").map(decodeURIComponent);
    } catch {
      throw pathname.startsWith("/api/share/") ? new HttpError(404, "not found") : new HttpError(400, "bad path");
    }
    if (seg.at(-1) === "") seg.pop();
    if (seg[0] === "catalog" && seg.length === 1 && method === "GET") return sendJson(res, 200, catalogList());
    if (seg[0] === "share" && seg[2] === "book" && method === "GET") return getShareBook(res, seg[1], seg.slice(3));
    if (seg[0] === "waitlist") return waitlistRoute(req, res, seg, method);
    if (seg[0] === "support" && seg[1] === "threads") return supportRoute(req, res, seg, method);
    if (seg[0] !== "orders") throw new HttpError(404, "not found");
    if (seg.length === 1) {
      if (method === "POST") return createOrder(req, res);
      throw new HttpError(404, "not found");
    }
    const id = seg[1];
    if (!ORDER_ID.test(id)) throw new HttpError(400, "bad order id");
    const rest = seg.slice(2);
    if (rest.length === 0 && method === "DELETE") return withLock(id, async () => deleteOrder(res, id));
    if (!readMarker(id)) throw new HttpError(404, "unknown order");
    const key = rest[0];
    if (rest.length === 0 && method === "GET") return sendJson(res, 200, buildView(id));
    if (key === "family" && rest.length === 1 && method === "PUT") {
      const body = await readJsonBody(req);
      return withLock(id, () => putFamily(res, id, body));
    }
    if (key === "step" && rest.length === 1 && method === "PUT") {
      const body = await readJsonBody(req);
      return withLock(id, () => putStep(res, id, body));
    }
    if (key === "photos" && rest.length === 3 && method === "PUT") {
      const photo = await readPhoto(req, id, rest[1], rest[2]);
      return withLock(id, () => putPhoto(res, id, rest[1], rest[2], photo));
    }
    if (key === "photos" && rest.length === 3 && method === "DELETE")
      return withLock(id, async () => deletePhoto(res, id, rest[1], rest[2]));
    if (key === "estimate" && rest.length === 1 && method === "GET") return withLock(id, () => getEstimate(res, id));
    if (key === "run" && rest.length === 1 && method === "POST") {
      const body = await readJsonBody(req);
      return withLock(id, () => postRun(res, id, body));
    }
    if (key === "descriptions" && rest.length === 2 && method === "PUT") {
      const body = await readJsonBody(req);
      return withLock(id, () => putDescription(res, id, rest[1], body));
    }
    if (key === "files" && rest.length === 3 && method === "GET") return getFile(res, id, rest[1], rest[2]);
    if (key === "pdf" && rest.length === 1 && method === "GET") return getPdf(res, id);
    if (key === "share" && rest.length === 1 && method === "POST") return withLock(id, async () => postShare(res, id));
    if (key === "share" && rest.length === 1 && method === "DELETE")
      return withLock(id, async () => deleteShare(res, id));
    throw new HttpError(404, "not found");
  }

  return function apiHandler(req, res, next) {
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      return next?.();
    }
    if (!pathname.startsWith("/api/")) return next?.();
    // This runs before Vite's own host check and CORS, so the handler checks the host and origin itself.
    if (!isLocalRequest(req)) {
      req.resume?.();
      return sendError(res, 403, "this API answers only to localhost");
    }
    route(req, res, pathname).catch((e) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (e instanceof HttpError) {
        if (e.destroy) {
          res.setHeader("Connection", "close");
          req.pause();
          res.once("finish", () => setTimeout(() => req.destroy(), 100));
        } // destroyed after the answer has left
        return sendError(res, e.status, e.message, e.problems);
      }
      sendError(res, 500, "internal error");
    });
  };
}
