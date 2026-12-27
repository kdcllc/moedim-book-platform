// The hosted API's core: every route of docs/family-book/ux-api.md over the ports, transport-neutral.
// Sign-in comes from readPrincipal (awaited); the /api/auth/* routes run before it. An order of another user answers like an unknown one.
import { createHash, randomBytes } from "node:crypto";
import { type AuthContext, handleAuth, waitlistLimiter } from "../auth/routes.js";
import { siteUrlOf } from "../email/support.js";
import {
  DEFAULT_BOOK_ID,
  estimateRun,
  loadConfig,
  MAX_PAGE_REDOS,
  MAX_PHOTO_BYTES,
  MAX_SHEET_REDOS,
  validateFamily,
} from "../pipeline.js";
import {
  type AccountRecord,
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  type EmailSender,
  NotFoundError,
  type OrderRecord,
  type Principal,
  type RunRequest,
  type Stores,
  type Workflow,
} from "../ports.js";
import { handleAdmin } from "./admin.js";
import type { PrincipalReader } from "./auth.js";
import { currentVersion, loadBaseBook, serveBook } from "./book-serve.js";
import { createCatalog } from "./catalog.js";
import { emptyResponse, errorResponse, fileResponse, HttpError, isObject, jsonResponse } from "./http.js";
import {
  type EffectiveSettings,
  floorCents,
  isAdmin,
  loadSettings,
  personCap,
  personSpent,
  roundCents,
  usd,
} from "./limits.js";
import {
  buildView,
  FILE_NAME,
  listPhotos,
  PERSON_ID,
  PHOTO_FILE,
  pagesTotalOf,
  readerUrlOf,
  readJsonFile,
  runViewOf,
  STEPS,
  writeJsonFile,
} from "./order-view.js";
import { serveSite } from "./site-serve.js";
import { handleSupport, type SupportContext } from "./support.js";
import { handleWaitlist, type WaitlistContext } from "./waitlist.js";

export interface CoreDeps {
  stores: Stores;
  workflow: Workflow;
  readPrincipal: PrincipalReader;
  now?: () => number;
  env?: Record<string, string | undefined>;
  /** Called with the cause of an unexpected error (the answer is a plain 500); the Functions trigger logs it. */
  onError?: (e: unknown) => void;
  /** Sends the support notices (best-effort) and the sign-in codes; absent = no email (sign-in answers 503). The link base is SITE_URL from env. */
  email?: EmailSender;
}

/** Same pattern as SHARE_TOKEN in src/data.ts (the API build cannot import runtime values from src/create). */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_CAP_USD = 500;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KINDS = ["photos", "sheets", "images", "coloring", "masters"];
const UNTILS = ["descriptions", "sheets", "book"];
/** A run whose workflow cannot be found is given this long to appear before it counts as failed. */
const START_GRACE_MS = 120_000;
/** A running record that never got its instanceId (the store failed after the workflow started) counts as failed only after this long. */
const NO_INSTANCE_MS = 10 * 60_000;
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };
const BOOK_TYPES: Record<string, string> = { ...TYPES, json: "application/json", webp: "image/webp" };
const BOOK_SEGMENT = /^[A-Za-z0-9._-]+$/;
/** Kinds of drawn pictures an admin may read on any order (photos of the family stay owner-only). */
const ADMIN_KINDS = ["sheets", "images", "coloring", "masters"];
/** The account's lastSeen/email are refreshed at most this often. */
const SEEN_REFRESH_MS = 5 * 60_000;

const imageType = (name: string): string | null => TYPES[name.split(".").pop()!.toLowerCase()] ?? null;

function photoKind(buf: Uint8Array): "jpg" | "png" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  const png = [0x89, 0x50, 0x4e, 0x47];
  if (buf.length >= 4 && png.every((b, i) => buf[i] === b)) return "png";
  return null;
}

const userHashOf = (userId: string) => createHash("sha256").update(userId).digest("hex");

export function createCoreHandler(deps: CoreDeps): (req: CoreRequest) => Promise<CoreResponse> {
  const { stores, workflow, readPrincipal } = deps;
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const iso = () => new Date(now()).toISOString();
  /** Page totals of pinned versions (a stored version never changes), by `<book>@<version>`. */
  const totals = new Map<string, number | null>();
  /** The order's own stored base book, or a clear 503 (order routes only). */
  async function baseBookOf(order: OrderRecord) {
    const base = await loadBaseBook(stores, order, DEFAULT_BOOK_ID);
    if (!base) throw new HttpError(503, "the base book is not available right now; try again later");
    return base;
  }
  async function pagesTotalFor(order: OrderRecord): Promise<number | null> {
    const key = order.baseBookVersion ? `${order.baseBook ?? DEFAULT_BOOK_ID}@${order.baseBookVersion}` : null;
    if (key && totals.has(key)) return totals.get(key) ?? null;
    let n: number | null = null;
    try {
      const base = await loadBaseBook(stores, order, DEFAULT_BOOK_ID);
      n = base ? pagesTotalOf(base.book) : null;
    } catch (e) {
      reportError(e);
    }
    if (key && n !== null) totals.set(key, n);
    return n;
  }
  const reportError = (e: unknown) => {
    try {
      deps.onError?.(e);
    } catch {
      /* logging must not change the answer */
    }
  };

  const catalog = createCatalog({ stores, iso, reportError });

  // ------------------------------------------------------------ settings, admins and accounts

  /** Database settings, else the env fallback. A failing settings store is reported and the fallback used, so the book keeps working. */
  async function settingsNow(): Promise<EffectiveSettings> {
    try {
      return await loadSettings(stores, env);
    } catch (e) {
      reportError(e);
      return loadSettings({ settings: { get: async () => null, put: async (s) => s } }, env);
    }
  }

  const adminWho = async (who: Principal) => isAdmin(who, await settingsNow(), env);

  /** `viewerId` is who reads it; another person's share link is never shown (none: no link shown). */
  const view = async (o: OrderRecord, viewerId?: string) =>
    buildView({ stores, pagesTotal: await pagesTotalFor(o), cap: (await settingsNow()).orderCapUsd, viewerId }, o);

  /** Creates the caller's account when missing (merging the orders made before accounts existed) and refreshes lastSeen/email. Never throws. */
  async function trackAccount(who: Principal): Promise<void> {
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const at = iso();
          const cur = await stores.accounts.get(who.userId);
          if (!cur) {
            const earlier = await stores.orders.listByOwner(who.userId);
            await stores.accounts.put({
              id: who.userId,
              email: who.email,
              firstSeen: at,
              lastSeen: at,
              orderIds: earlier.map((o) => o.id),
              capOverrideUsd: null,
            });
          } else if (now() - Date.parse(cur.lastSeen) > SEEN_REFRESH_MS || !(Date.parse(cur.lastSeen) <= now())) {
            await stores.accounts.put({ ...cur, lastSeen: at, email: who.email ?? cur.email });
          }
          return;
        } catch (e) {
          if (!(e instanceof ConflictError) || attempt >= 1) throw e;
        }
      }
    } catch (e) {
      reportError(e);
    }
  }

  /** Appends an order id to the caller's account (kept after the order is deleted). Never throws. */
  async function addOrderToAccount(who: Principal, orderId: string): Promise<void> {
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const at = iso();
          const cur = await stores.accounts.get(who.userId);
          if (!cur) {
            const earlier = (await stores.orders.listByOwner(who.userId)).map((o) => o.id);
            await stores.accounts.put({
              id: who.userId,
              email: who.email,
              firstSeen: at,
              lastSeen: at,
              orderIds: [...new Set([...earlier, orderId])],
              capOverrideUsd: null,
            });
          } else if (!cur.orderIds.includes(orderId)) {
            await stores.accounts.put({ ...cur, orderIds: [...cur.orderIds, orderId] });
          }
          return;
        } catch (e) {
          // a record that vanished (NotFoundError) is re-read and created on the retry
          if (!(e instanceof ConflictError || e instanceof NotFoundError) || attempt >= 1) throw e;
        }
      }
    } catch (e) {
      reportError(e);
    }
  }

  /** The caller's account, or (when tracking failed) one built from the orders they own. */
  async function accountOf(who: Principal): Promise<AccountRecord> {
    const a = await stores.accounts.get(who.userId);
    if (a) return a;
    const at = iso();
    const earlier = await stores.orders.listByOwner(who.userId);
    return {
      id: who.userId,
      email: who.email,
      firstSeen: at,
      lastSeen: at,
      orderIds: earlier.map((o) => o.id),
      capOverrideUsd: null,
    };
  }

  /** What the person may still spend (can be negative) given this order's ledger spend. */
  async function allowanceOf(
    who: Principal,
    orderId: string,
    settings: EffectiveSettings,
  ): Promise<{ left: number; ledgerSpent: number }> {
    const ledger = await readJsonFile<any>(stores.files, "work", orderId, "ledger.json", {});
    const ledgerSpent = Number(ledger?.spentUsd) || 0;
    const account = await accountOf(who);
    const spent = await personSpent(stores, account, orderId, ledgerSpent);
    return { left: personCap(account, settings) - spent, ledgerSpent };
  }

  // ------------------------------------------------------------ order access

  /** Settles a run whose workflow has ended: the record gets its final state from the pipeline's state.json. */
  async function refresh(order: OrderRecord): Promise<OrderRecord> {
    const run = order.run;
    if (run.state !== "running") return order;
    const age = now() - (run.startedAt ? Date.parse(run.startedAt) : 0);
    let ended: "done" | "failed" | null = null;
    if (run.instanceId) {
      const s = await workflow.status(run.instanceId);
      if (s === "done" || s === "failed") ended = s;
      else if (s === "unknown" && age > START_GRACE_MS) ended = "failed";
    } else if (age > NO_INSTANCE_MS) {
      ended = "failed";
    }
    if (!ended) return order;
    const state = await readJsonFile<any>(stores.files, "work", order.id, "state.json", null);
    const status = String(state?.status ?? "");
    const ledger = await readJsonFile<any>(stores.files, "work", order.id, "ledger.json", {});
    const next: OrderRecord = {
      ...order,
      updatedAt: iso(),
      run: {
        ...run,
        state:
          ended === "failed" || status === "failed" || status === "validation failed" || status === "pdf failed"
            ? "failed"
            : status.startsWith("stopped")
              ? "stopped"
              : "done",
        status: status || null,
        finishedAt: iso(),
        spentUsd: Number(ledger?.spentUsd) || run.spentUsd,
        error: ended === "failed" ? (run.error ?? "the run failed") : run.error,
      },
    };
    try {
      return await stores.orders.put(next);
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      const again = await stores.orders.get(order.id);
      return again ?? order;
    }
  }

  /** The caller's order, run state refreshed; 404 for an unknown order and for another user's. */
  async function load(id: string, who: Principal): Promise<OrderRecord> {
    const o = await stores.orders.get(id);
    if (!o || o.ownerId !== who.userId) throw new HttpError(404, "unknown order");
    return refresh(o);
  }

  /**
   * An order the caller may read: their own (run state refreshed), or any order for an admin when `adminOk`.
   * Everything else answers like an unknown order.
   */
  async function loadReadable(id: string, who: Principal, adminOk: boolean): Promise<OrderRecord> {
    const o = await stores.orders.get(id);
    if (!o) throw new HttpError(404, "unknown order");
    if (o.ownerId === who.userId) return refresh(o);
    if (adminOk && (await adminWho(who))) return o;
    throw new HttpError(404, "unknown order");
  }

  /** Read-modify-write with `retries` (default 1) retries on a stale etag, then 409. `fn` edits the record and may throw HttpError. */
  async function update(
    id: string,
    who: Principal,
    fn: (o: OrderRecord) => void | Promise<void>,
    retries = 1,
  ): Promise<OrderRecord> {
    for (let attempt = 0; ; attempt++) {
      const o = await load(id, who);
      await fn(o);
      o.updatedAt = iso();
      try {
        return await stores.orders.put(o);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        if (attempt >= retries) throw new HttpError(409, "the order changed at the same time; try again");
      }
    }
  }

  const notRunning = (o: OrderRecord) => {
    if (o.run.state === "running") throw new HttpError(409, "a run is in progress; wait for it to finish");
  };

  const requirePerson = (o: OrderRecord, personId: string) => {
    if (!PERSON_ID.test(personId)) throw new HttpError(400, "bad person id");
    const people = Array.isArray(o.family?.people) ? (o.family!.people as any[]) : [];
    if (!people.some((p) => p?.id === personId)) throw new HttpError(404, "unknown person");
  };

  // ------------------------------------------------------------ request parsing

  const supportCtx: SupportContext = {
    stores,
    env,
    iso,
    now,
    userHash: userHashOf,
    jsonBody,
    email: deps.email,
    reportError,
    settingsNow,
  };

  function jsonBody(req: CoreRequest, maxBytes: number = MAX_JSON_BYTES): unknown {
    const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new HttpError(415, "send the body as application/json");
    if ((req.body?.length ?? 0) > maxBytes) throw new HttpError(413, "the body is too big");
    try {
      return JSON.parse(new TextDecoder().decode(req.body ?? new Uint8Array()));
    } catch {
      throw new HttpError(400, "the body is not valid JSON");
    }
  }

  const waitlistCtx: WaitlistContext = {
    stores,
    now,
    jsonBody,
    limit: waitlistLimiter({ stores, env, now }),
  };

  // ------------------------------------------------------------ side effects on the work area

  /** Drops the photo-check entries of removed photo files and (optionally) a person's non-edited description. */
  async function pruneEntries(
    id: string,
    personId: string,
    photoNames: string[],
    dropDescription: boolean,
    dropAllChecks = false,
  ) {
    const checks = await readJsonFile<any>(stores.files, "work", id, "photo-checks.json", null);
    if (isObject(checks) && Array.isArray(checks[personId])) {
      if (dropAllChecks) delete checks[personId];
      else {
        const suffixes = photoNames.map((n) => `/photos/${personId}/${n}`);
        checks[personId] = checks[personId].filter((e: any) => {
          const f = String(e?.file ?? "").replace(/\\/g, "/");
          return !suffixes.some((s) => f.endsWith(s));
        });
      }
      await writeJsonFile(stores.files, "work", id, "photo-checks.json", checks);
    }
    if (dropDescription) {
      const desc = await readJsonFile<any>(stores.files, "work", id, "descriptions.json", null);
      if (isObject(desc) && isObject(desc[personId]) && desc[personId].edited !== true) {
        delete desc[personId];
        await writeJsonFile(stores.files, "work", id, "descriptions.json", desc);
      }
    }
  }

  const photoNamesOf = (n: string) => [`${n}.jpg`, `${n}.png`];

  // ------------------------------------------------------------ routes

  async function createOrder(req: CoreRequest, who: Principal): Promise<CoreResponse> {
    const body = jsonBody(req);
    if (!isObject(body) || body.consent !== true || body.adult !== true)
      throw new HttpError(400, "consent and adult must both be true");
    const termsVersion = body.termsVersion;
    if (
      termsVersion !== undefined &&
      (typeof termsVersion !== "string" || termsVersion.trim() === "" || termsVersion.length > 40)
    )
      throw new HttpError(400, "termsVersion must be a non-empty string of at most 40 characters");
    const baseBook = body.baseBook === undefined || body.baseBook === null ? DEFAULT_BOOK_ID : body.baseBook;
    if (typeof baseBook !== "string" || !(await catalog.canPersonalize(baseBook)))
      throw new HttpError(400, "this book cannot be personalized");
    const entry = await stores.catalog.get(baseBook);
    const baseBookVersion = entry ? await currentVersion(stores, entry) : null;
    if (!baseBookVersion || !(await loadBaseBook(stores, { id: "", baseBook, baseBookVersion }, DEFAULT_BOOK_ID)))
      throw new HttpError(503, "the base book is not available right now; try again later");
    const at = iso();
    for (let tries = 0; tries < 5; tries++) {
      const id = `fam-${randomBytes(4).toString("hex")}`;
      if (await stores.orders.get(id)) continue;
      const order = await stores.orders.create({
        id,
        ownerId: who.userId,
        createdAt: at,
        updatedAt: at,
        step: "start",
        consent: termsVersion === undefined ? { adult: true, at } : { adult: true, at, termsVersion },
        family: null,
        descriptions: {},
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
        sheetRedos: {},
        pageRedos: {},
        baseBook,
        baseBookVersion,
      });
      await addOrderToAccount(who, id);
      await stores.audit.add({ at, action: "order.create", orderId: id, userHash: userHashOf(who.userId) });
      return jsonResponse(201, await view(order, who.userId));
    }
    throw new HttpError(500, "could not make an order id");
  }

  async function putFamily(req: CoreRequest, id: string, who: Principal): Promise<CoreResponse> {
    const body = jsonBody(req);
    notRunning(await load(id, who));
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    const fam: Record<string, any> = { consent: true, orderId: id, people: body.people };
    for (const key of ["titleLine", "dedication"]) {
      if (body[key] !== undefined && body[key] !== null && body[key] !== "") fam[key] = body[key];
    }
    const check = validateFamily(fam);
    if (!check.ok) throw new HttpError(400, "the family is not valid", check.problems);
    const doc: { people: unknown[]; titleLine?: string; dedication?: string } = { people: fam.people };
    if (fam.titleLine !== undefined) doc.titleLine = fam.titleLine;
    if (fam.dedication !== undefined) doc.dedication = fam.dedication;
    const keep = new Set<string>((fam.people as any[]).map((p) => p.id));
    let before: any[] = [];
    const saved = await update(id, who, (o) => {
      notRunning(o);
      before = Array.isArray(o.family?.people) ? (o.family!.people as any[]) : [];
      o.family = doc;
    });
    // photos, photo checks and generated descriptions of people no longer in the family go
    const removed = new Set<string>();
    for (const p of before) if (typeof p?.id === "string" && !keep.has(p.id)) removed.add(p.id);
    const photos = await listPhotos(stores.files, id);
    for (const pid of photos.keys()) if (!keep.has(pid)) removed.add(pid);
    for (const pid of removed) {
      for (const f of photos.get(pid)?.values() ?? []) await stores.files.delete("photos", id, f.path);
      await pruneEntries(id, pid, [], true, true);
    }
    return jsonResponse(200, await view(saved, who.userId));
  }

  async function putStep(req: CoreRequest, id: string, who: Principal): Promise<CoreResponse> {
    const body = jsonBody(req);
    if (!isObject(body) || !(STEPS as readonly string[]).includes(body.step)) throw new HttpError(400, "unknown step");
    await update(id, who, (o) => {
      o.step = body.step;
    });
    return emptyResponse(204);
  }

  async function putPhoto(
    req: CoreRequest,
    id: string,
    who: Principal,
    personId: string,
    nText: string,
  ): Promise<CoreResponse> {
    if (!/^[1-3]$/.test(nText)) throw new HttpError(400, "n must be 1, 2 or 3");
    requirePerson(await load(id, who), personId);
    const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "image/jpeg" && type !== "image/png") throw new HttpError(415, "send a JPEG or PNG photo");
    const data = req.body ?? new Uint8Array();
    if (data.length > MAX_PHOTO_BYTES) throw new HttpError(413, "the upload is too big");
    if (data.length === 0) throw new HttpError(400, "the photo is empty");
    const kind = photoKind(data);
    if (!kind || TYPES[kind] !== type) throw new HttpError(415, "the file is not the JPEG or PNG it says it is");
    const saved = await update(id, who, (o) => {
      notRunning(o);
      requirePerson(o, personId);
    });
    const other = kind === "jpg" ? "png" : "jpg";
    await stores.files.put("photos", id, `${personId}/${nText}.${kind}`, data, TYPES[kind]);
    await stores.files.delete("photos", id, `${personId}/${nText}.${other}`);
    await pruneEntries(id, personId, photoNamesOf(nText), true);
    return jsonResponse(200, await view(saved, who.userId));
  }

  async function deletePhoto(id: string, who: Principal, personId: string, nText: string): Promise<CoreResponse> {
    if (!/^[1-3]$/.test(nText)) throw new HttpError(400, "n must be 1, 2 or 3");
    requirePerson(await load(id, who), personId);
    const saved = await update(id, who, (o) => {
      notRunning(o);
      requirePerson(o, personId);
    });
    for (const name of photoNamesOf(nText)) await stores.files.delete("photos", id, `${personId}/${name}`);
    await pruneEntries(id, personId, photoNamesOf(nText), true);
    return jsonResponse(200, await view(saved, who.userId));
  }

  async function getEstimate(id: string, who: Principal): Promise<CoreResponse> {
    const order = await load(id, who);
    const people = Array.isArray(order.family?.people) ? (order.family!.people as any[]) : [];
    if (people.length === 0) throw new HttpError(400, "save the family first");
    const byPerson = await listPhotos(stores.files, id);
    const photos: Record<string, unknown[]> = {};
    for (const p of people) photos[p.id] = [...(byPerson.get(p.id)?.values() ?? [])];
    let est: ReturnType<typeof estimateRun>;
    try {
      est = estimateRun({
        family: { people },
        photos,
        foundation: (await baseBookOf(order)).book,
        quality: "high",
        model: loadConfig(env).claude.deployment,
        baseBook: order.baseBook ?? "hanukkah",
      });
    } catch (e) {
      // a book that is not ready for families: say why (a plain 400), never a 500
      if (e instanceof Error && /not ready for families|family profile/.test(e.message))
        throw new HttpError(400, e.message);
      throw e;
    }
    const settings = await settingsNow();
    const { left, ledgerSpent } = await allowanceOf(who, id, settings);
    const orderCap = Math.max(Number(order.run.capUsd) || 0, settings.orderCapUsd);
    const allowanceCap = ledgerSpent + left;
    const capUsd = allowanceCap < orderCap ? floorCents(Math.max(0, allowanceCap)) : orderCap;
    return jsonResponse(200, {
      expectedUsd: est.expected,
      worstUsd: est.worst,
      capUsd,
      allowanceLeftUsd: roundCents(Math.max(0, left)),
    });
  }

  async function postRun(req: CoreRequest, id: string, who: Principal): Promise<CoreResponse> {
    const body = jsonBody(req);
    const order = await load(id, who);
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    if (!UNTILS.includes(body.until)) throw new HttpError(400, `until must be one of ${UNTILS.join(", ")}`);
    let requestedCap: number | undefined;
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
    const people = Array.isArray(order.family?.people) ? (order.family!.people as any[]) : [];
    if (people.length === 0) throw new HttpError(400, "save the family first");
    const redo = body.redo ?? {};
    if (!isObject(redo)) throw new HttpError(400, "redo must be an object");
    const sheets = redo.sheets === undefined ? [] : redo.sheets;
    const pages = redo.pages === undefined ? [] : redo.pages;
    if (!Array.isArray(sheets) || !sheets.every((s) => typeof s === "string"))
      throw new HttpError(400, "redo.sheets must be a list of person ids");
    if (!Array.isArray(pages) || !pages.every((n) => Number.isInteger(n) && n >= 0))
      throw new HttpError(400, "redo.pages must be a list of page numbers");
    const known = new Set(people.map((p) => p?.id));
    for (const s of sheets as string[]) {
      if (!PERSON_ID.test(s) || !known.has(s))
        throw new HttpError(400, `redo.sheets: "${String(s).slice(0, 30)}" is not a person in this family`);
    }
    const rawPages = await readJsonFile<any>(stores.files, "work", id, "pages.json", null);
    const pageKeys = new Set(Object.keys(isObject(rawPages?.pages) ? rawPages.pages : {}));
    for (const n of pages as number[]) {
      if (!pageKeys.has(String(n)))
        throw new HttpError(400, `redo.pages: page ${n} is not a personalized page of this order`);
    }
    const sheetList = [...new Set(sheets as string[])];
    const pageList = [...new Set(pages as number[])].sort((a, b) => a - b);
    const hasNewRedo = sheetList.length > 0 || pageList.length > 0;
    const state = await readJsonFile<any>(stores.files, "work", id, "state.json", null);

    // One running book per person, then the allowance; both answer before this order is marked running.
    notRunning(order);
    for (const other of await stores.orders.listByOwner(who.userId)) {
      if (other.id === id) continue;
      if ((await refresh(other)).run.state === "running") {
        throw new HttpError(409, "You already have a book being made. Wait for it to finish, then try again.");
      }
    }
    const settings = await settingsNow();
    const { left, ledgerSpent } = await allowanceOf(who, id, settings);
    if (left < 0.01) {
      const account = await accountOf(who);
      throw new HttpError(
        402,
        `You have used your free allowance of ${usd(personCap(account, settings))}. Ask the person who sent you the link if you need more.`,
      );
    }

    let runPages: number[] = pageList;
    let capUsd = 0;
    // Marking the order running is the claim on the run: a second request conflicts or sees "running" and answers 409.
    await update(id, who, (o) => {
      notRunning(o);
      for (const s of sheetList) {
        if ((Number(o.sheetRedos[s]) || 0) + 1 > MAX_SHEET_REDOS)
          throw new HttpError(422, `the sheet of "${s}" was already drawn again ${MAX_SHEET_REDOS} times`);
      }
      for (const n of pageList) {
        if ((Number(o.pageRedos[String(n)]) || 0) + 1 > MAX_PAGE_REDOS)
          throw new HttpError(422, `page ${n} was already drawn again ${MAX_PAGE_REDOS} times`);
      }
      runPages = pageList;
      if (!hasNewRedo) {
        // A continuation re-sends the stored page redo only while the pipeline's state still holds that redo.
        const stored = o.run.redoPages;
        if (state?.redo && state.status !== "done" && Array.isArray(stored) && stored.length) runPages = stored;
      }
      capUsd = floorCents(
        Math.min(requestedCap ?? Math.max(Number(o.run.capUsd) || 0, settings.orderCapUsd), ledgerSpent + left),
      );
      for (const s of sheetList) o.sheetRedos[s] = (Number(o.sheetRedos[s]) || 0) + 1;
      for (const n of pageList) o.pageRedos[String(n)] = (Number(o.pageRedos[String(n)]) || 0) + 1;
      o.run = {
        state: "running",
        status: null,
        until: body.until,
        startedAt: iso(),
        finishedAt: null,
        redoPages: runPages.length ? runPages : null,
        capUsd,
        spentUsd: 0,
        error: null,
        instanceId: null,
      };
    });

    // A sheet is drawn again by deleting its picture (the .json stays); the pipeline draws the missing one.
    for (const s of sheetList) {
      for (const ext of ["png", "jpg"]) await stores.files.delete("work", id, `sheets/${s}.${ext}`);
    }

    const request: RunRequest = {
      until: body.until,
      ...(runPages.length ? { redo: { pages: runPages } } : {}),
      capUsd,
    };
    let instanceId: string;
    try {
      ({ instanceId } = await workflow.start(id, request));
    } catch (e) {
      try {
        await update(id, who, (o) => {
          if (o.run.state === "running" && !o.run.instanceId) {
            o.run.state = "failed";
            o.run.finishedAt = iso();
            o.run.error = "the run could not be started";
          }
        });
      } catch {
        /* the original error is the one to report */
      }
      throw e;
    }
    const withId = await update(
      id,
      who,
      (o) => {
        if (o.run.state === "running" && !o.run.instanceId) o.run.instanceId = instanceId;
      },
      5,
    );
    return jsonResponse(202, await runViewOf(stores, withId));
  }

  async function putDescription(req: CoreRequest, id: string, who: Principal, personId: string): Promise<CoreResponse> {
    const body = jsonBody(req);
    requirePerson(await load(id, who), personId);
    const text = isObject(body) && typeof body.description === "string" ? body.description.trim() : "";
    if (text.length < 1 || text.length > 600) throw new HttpError(400, "the description must be 1 to 600 characters");
    const saved = await update(id, who, (o) => {
      notRunning(o);
      requirePerson(o, personId);
    });
    const all = await readJsonFile<any>(stores.files, "work", id, "descriptions.json", {});
    const next: Record<string, unknown> = isObject(all) ? all : {};
    next[personId] = { description: text, edited: true };
    await writeJsonFile(stores.files, "work", id, "descriptions.json", next);
    return jsonResponse(200, await view(saved, who.userId));
  }

  async function getFile(id: string, who: Principal, kind: string, name: string): Promise<CoreResponse> {
    // photos of the family are owner-only; an admin may read the drawn pictures of any order
    await loadReadable(id, who, ADMIN_KINDS.includes(kind));
    if (!KINDS.includes(kind) || !FILE_NAME.test(name) || name.includes("..")) throw new HttpError(404, "not found");
    const type = imageType(name);
    if (!type) throw new HttpError(404, "not found");
    let candidates: Array<["photos" | "work" | "orders", string]>;
    if (kind === "photos") {
      const m = /^(.+)-([1-3])\.(jpg|png)$/.exec(name);
      if (!m || !PERSON_ID.test(m[1])) throw new HttpError(404, "not found");
      candidates = [["photos", `${m[1]}/${m[2]}.${m[3]}`]];
    } else if (kind === "sheets") {
      if (!/^[a-z][a-z0-9-]{0,23}\.(png|jpg)$/.test(name)) throw new HttpError(404, "not found");
      candidates = [["work", `sheets/${name}`]];
    } else if (kind === "masters") {
      candidates = [["work", `images/${name}`]];
    } else {
      candidates = [
        ["orders", `${kind}/${name}`],
        ["work", `${kind}/${name}`],
      ];
    }
    for (const [area, path] of candidates) {
      const hit = await stores.files.get(area, id, path);
      if (hit) return fileResponse(hit.bytes, type);
    }
    throw new HttpError(404, "not found");
  }

  async function getPdf(id: string, who: Principal): Promise<CoreResponse> {
    await loadReadable(id, who, true);
    const hit = await stores.files.get("pdf", id, "book.pdf");
    if (!hit) throw new HttpError(404, "the PDF is not ready yet");
    return fileResponse(hit.bytes, "application/pdf", { "content-disposition": `attachment; filename="${id}.pdf"` });
  }

  /** Removes an order's files and record unless a run is going (the owner's and the admin's delete). */
  async function removeOrder(o: OrderRecord): Promise<void> {
    notRunning(await refresh(o));
    await stores.files.deleteOrder(o.id);
    await stores.orders.delete(o.id);
  }

  async function deleteOrder(id: string, who: Principal): Promise<CoreResponse> {
    const o = await stores.orders.get(id);
    if (!o || o.ownerId !== who.userId) throw new HttpError(403, "this order was not made by you");
    await removeOrder(o);
    await stores.audit.add({ at: iso(), action: "order.delete", orderId: id, userHash: userHashOf(who.userId) });
    return emptyResponse(204);
  }

  async function getOrder(id: string, who: Principal): Promise<CoreResponse> {
    return jsonResponse(200, await view(await loadReadable(id, who, true), who.userId));
  }

  /** Validates the path segments and serves one reader file of an order (stored area "orders"); `check` runs after the path is accepted. */
  async function serveBookFile(
    id: string,
    parts: string[],
    check: () => Promise<unknown>,
    extra: Record<string, string> = {},
  ): Promise<CoreResponse> {
    if (parts.length < 1 || parts.length > 4 || parts.some((p) => !BOOK_SEGMENT.test(p) || p === "." || p === ".."))
      throw new HttpError(400, "bad path");
    await check();
    const name = parts[parts.length - 1];
    const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
    const type = Object.hasOwn(BOOK_TYPES, ext) ? BOOK_TYPES[ext] : undefined;
    if (!type) throw new HttpError(404, "not found");
    const hit = await stores.files.get("orders", id, parts.join("/"));
    if (!hit) throw new HttpError(404, "not found");
    return fileResponse(hit.bytes, type, { "cache-control": "private, no-cache", ...extra });
  }

  /** GET /api/orders/{id}/book/{path...}: the order's reader files (stored area "orders") for the owner and admins. */
  async function getBookFile(id: string, who: Principal, parts: string[]): Promise<CoreResponse> {
    return serveBookFile(id, parts, () => loadReadable(id, who, true));
  }

  /** GET /api/share/{token}/book/{path...}: no sign-in; the token (checked first, one 404 for every miss) names the order. */
  async function getShareFile(seg: string[]): Promise<CoreResponse> {
    const token = seg[1];
    if (!SHARE_TOKEN.test(token)) throw new HttpError(404, "not found");
    const order = await stores.orders.findByShareToken(token);
    if (!order || order.share?.token !== token) throw new HttpError(404, "not found");
    return serveBookFile(order.id, seg.slice(3), async () => undefined, {
      "x-robots-tag": "noindex",
      "referrer-policy": "no-referrer",
    });
  }

  /** POST /api/orders/{id}/share: owner only; a new token replaces any earlier one. */
  async function postShare(id: string, who: Principal): Promise<CoreResponse> {
    const o = await load(id, who);
    notRunning(o);
    if (!(await readerUrlOf(stores.files, id))) throw new HttpError(409, "the book is not finished yet");
    const at = iso();
    o.share = { token: randomBytes(24).toString("base64url"), createdAt: at };
    o.updatedAt = at;
    const saved = await stores.orders.put(o); // a stale etag is a ConflictError: handle() answers 409
    await stores.audit.add({ at, action: "share.create", orderId: id, userHash: userHashOf(who.userId) });
    return jsonResponse(200, { url: `/?share=${saved.share!.token}`, createdAt: saved.share!.createdAt });
  }

  /** DELETE /api/orders/{id}/share: owner only; 204 also when there is no link. */
  async function deleteShare(id: string, who: Principal): Promise<CoreResponse> {
    const o = await load(id, who);
    if (o.share) {
      o.share = null;
      o.updatedAt = iso();
      await stores.orders.put(o);
      await stores.audit.add({ at: iso(), action: "share.revoke", orderId: id, userHash: userHashOf(who.userId) });
    }
    return emptyResponse(204);
  }

  // ------------------------------------------------------------ sign-in and origin

  const authCtx: AuthContext = {
    stores,
    env,
    now,
    iso,
    jsonBody,
    email: deps.email,
    readPrincipal,
    userHash: userHashOf,
    reportError,
  };

  /**
   * True when a changing request (not GET/HEAD) carries an Origin header that differs from SITE_URL's origin.
   * Skipped when SITE_URL is unset or AUTH_MODE=dev. An unparsable SITE_URL refuses every present Origin.
   */
  function wrongOrigin(req: CoreRequest): boolean {
    const method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD") return false;
    if (env.AUTH_MODE === "dev") return false;
    const site = siteUrlOf(env);
    if (!site) return false;
    const origin = req.headers["origin"];
    if (origin === undefined) return false;
    let want: string;
    try {
      want = new URL(site).origin;
    } catch {
      return true;
    }
    let got: string;
    try {
      got = new URL(origin).origin;
    } catch {
      got = origin;
    }
    return got !== want;
  }

  // ------------------------------------------------------------ dispatch

  async function route(req: CoreRequest, who: Principal): Promise<CoreResponse> {
    const method = req.method.toUpperCase();
    let seg: string[];
    try {
      seg = req.path.slice("/api/".length).split("/").map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "bad path");
    }
    if (seg.at(-1) === "") seg.pop();
    if (seg[0] === "admin") {
      if (!(await adminWho(who))) throw new HttpError(404, "not found");
      return handleAdmin(
        {
          stores,
          env,
          iso,
          userHash: userHashOf,
          jsonBody,
          settingsNow,
          support: supportCtx,
          catalog,
          workflow,
          refresh,
          removeOrder,
        },
        req,
        who,
        seg.slice(1),
      );
    }
    if (seg[0] === "support") return handleSupport(supportCtx, req, who, seg.slice(1));
    if (seg[0] !== "orders") throw new HttpError(404, "not found");
    if (seg.length === 1) {
      if (method === "POST") return createOrder(req, who);
      throw new HttpError(404, "not found");
    }
    const id = seg[1];
    if (!ORDER_ID.test(id)) throw new HttpError(400, "bad order id");
    const rest = seg.slice(2);
    const key = rest[0];
    if (rest.length === 0 && method === "DELETE") return deleteOrder(id, who);
    if (rest.length === 0 && method === "GET") return getOrder(id, who);
    if (key === "family" && rest.length === 1 && method === "PUT") return putFamily(req, id, who);
    if (key === "step" && rest.length === 1 && method === "PUT") return putStep(req, id, who);
    if (key === "photos" && rest.length === 3 && method === "PUT") return putPhoto(req, id, who, rest[1], rest[2]);
    if (key === "photos" && rest.length === 3 && method === "DELETE") return deletePhoto(id, who, rest[1], rest[2]);
    if (key === "estimate" && rest.length === 1 && method === "GET") return getEstimate(id, who);
    if (key === "run" && rest.length === 1 && method === "POST") return postRun(req, id, who);
    if (key === "descriptions" && rest.length === 2 && method === "PUT") return putDescription(req, id, who, rest[1]);
    if (key === "files" && rest.length === 3 && method === "GET") return getFile(id, who, rest[1], rest[2]);
    if (key === "pdf" && rest.length === 1 && method === "GET") return getPdf(id, who);
    if (key === "share" && rest.length === 1 && method === "POST") return postShare(id, who);
    if (key === "share" && rest.length === 1 && method === "DELETE") return deleteShare(id, who);
    if (key === "book" && rest.length >= 2 && method === "GET") return getBookFile(id, who, rest.slice(1));
    throw new HttpError(404, "not found");
  }

  /** Answers that belong to one person or to the admins: a search engine never lists them (the anonymous public routes are not in this list). */
  const privatePrefixes = ["/api/orders", "/api/admin", "/api/auth", "/api/support", "/api/share", "/api/waitlist"];
  const isPrivate = (path: string) => privatePrefixes.some((p) => path === p || path.startsWith(`${p}/`));

  async function handle(req: CoreRequest): Promise<CoreResponse> {
    const res = await dispatch(req);
    if (!isPrivate(req.path) || res.headers["x-robots-tag"]) return res;
    return { ...res, headers: { ...res.headers, "x-robots-tag": "noindex" } };
  }

  async function dispatch(req: CoreRequest): Promise<CoreResponse> {
    if (req.path !== "/api" && !req.path.startsWith("/api/")) return errorResponse(404, "not found");
    if (wrongOrigin(req)) return errorResponse(403, "wrong origin");
    if (req.path === "/api/catalog" || req.path === "/api/catalog/") {
      // Anonymous like the share route: the public list of published books. Nothing here reads the caller.
      if (req.method.toUpperCase() !== "GET") return errorResponse(404, "not found");
      try {
        return jsonResponse(200, await catalog.publicList());
      } catch (e) {
        const safe = new Error("catalog route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
    }
    if (req.path === "/api/site" || req.path.startsWith("/api/site/")) {
      // Anonymous like the catalog: the sitemap and the book pages for search engines. Nothing here reads the caller.
      try {
        return await serveSite(stores, req, env);
      } catch (e) {
        const safe = new Error("site route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
    }
    if (req.path.startsWith("/api/books/")) {
      // Anonymous like the catalog: no sign-in lookup runs. serveBook admits only exact pool and version paths.
      try {
        return await serveBook(stores, req);
      } catch (e) {
        const safe = new Error("book route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
    }
    if (req.path === "/api/share" || req.path.startsWith("/api/share/")) {
      // An anonymous route (like /api/catalog and /api/auth): handled before the sign-in check; every miss is the same 404.
      try {
        if (req.method.toUpperCase() !== "GET") return errorResponse(404, "not found");
        const seg = req.path.slice("/api/".length).split("/").map(decodeURIComponent);
        if (seg.length < 4 || seg[2] !== "book") return errorResponse(404, "not found");
        return await getShareFile(seg);
      } catch (e) {
        if (e instanceof HttpError) return errorResponse(e.status, e.message, e.problems);
        if (e instanceof URIError) return errorResponse(404, "not found");
        // Never pass the raw error: a store or SDK message might echo the token.
        const safe = new Error("share route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
    }
    if (req.path === "/api/waitlist" || req.path.startsWith("/api/waitlist/")) {
      // Anonymous like the catalog: handled before the sign-in check.
      try {
        return await handleWaitlist(waitlistCtx, req);
      } catch (e) {
        if (e instanceof HttpError) return errorResponse(e.status, e.message, e.problems);
        // Rows hold emails: never pass the raw error, only its name.
        const safe = new Error("waitlist route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        // a visit always answers 204
        if (req.path === "/api/waitlist/visit") return emptyResponse(204);
        return errorResponse(500, "something went wrong");
      }
    }
    if (req.path === "/api/auth" || req.path.startsWith("/api/auth/")) {
      // Sign-in routes: handled before the sign-in check.
      try {
        return await handleAuth(authCtx, req);
      } catch (e) {
        if (e instanceof HttpError) return errorResponse(e.status, e.message, e.problems);
        // Never pass the raw error: a store or sender message might echo the email or the code.
        const safe = new Error("auth route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
    }
    let who: Principal | null;
    try {
      who = await readPrincipal(req);
    } catch (e) {
      const safe = new Error("sign-in check failed");
      if (e instanceof Error) safe.name = e.name;
      reportError(safe);
      return errorResponse(500, "something went wrong");
    }
    if (!who) return errorResponse(401, "sign in first");
    try {
      if (req.path === "/api/orders" || req.path.startsWith("/api/orders/")) await trackAccount(who);
      return await route(req, who);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.message, e.problems);
      if (e instanceof ConflictError) return errorResponse(409, "the order changed at the same time; try again");
      // Never leak details (stack, keys, paths) to the caller; the trigger's onError logs the cause.
      if (
        req.path === "/api/support" ||
        req.path.startsWith("/api/support/") ||
        req.path === "/api/admin/support" ||
        req.path.startsWith("/api/admin/support/") ||
        // the full erase reads and deletes support threads too
        (req.method.toUpperCase() === "DELETE" && req.path.startsWith("/api/admin/people/"))
      ) {
        // Support stores hold message text: never pass the raw error, only its name.
        const safe = new Error("support route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
      if (req.path === "/api/admin/waitlist" || req.path.startsWith("/api/admin/waitlist/")) {
        // Waiting-list rows hold emails: only the error name.
        const safe = new Error("waitlist route failed");
        if (e instanceof Error) safe.name = e.name;
        reportError(safe);
        return errorResponse(500, "something went wrong");
      }
      reportError(e);
      return errorResponse(500, "something went wrong");
    }
  }

  return handle;
}
