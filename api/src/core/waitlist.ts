// The waiting-list routes of docs/family-book/ux-api.md § Waiting list: three anonymous /api/waitlist* routes and the
// /api/admin/waitlist* routes (handler.ts and admin.ts call in after their own checks). Rows hold emails: nothing here
// logs, and no answer to an anonymous caller echoes a stored email or answer.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { WaitlistRowsView, WaitlistRowView, WaitlistSummaryView } from "../../../src/create/api-types.js";
import {
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  type Principal,
  type Stores,
  type WaitlistRowRecord,
  type WaitlistStore,
} from "../ports.js";
import { emptyResponse, errorResponse, fileResponse, HttpError, isObject, jsonResponse } from "./http.js";

// Duplicates of WAITLIST_LISTS, WAITLIST_DEFAULT_LIST, WAITLIST_VARIANTS, WAITLIST_DEFAULT_VARIANT, WAITLIST_CHOICES
// and WAITLIST_LIMITS in src/create/api-types.ts: the API cannot import runtime values from src/create
// (api/test/waitlist-choices.test.ts keeps them equal).
export const WAITLIST_LISTS: readonly string[] = ["family-books-2027"];
export const WAITLIST_DEFAULT_LIST = "family-books-2027";
export const WAITLIST_VARIANTS: readonly string[] = ["a", "b"];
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

type Field = keyof typeof WAITLIST_CHOICES;
const SINGLE: Field[] = ["situation", "outcome", "obstacle", "budget", "format"];
const MULTI: Field[] = ["language", "ages", "stories"];
const WITH_OTHER = (Object.keys(WAITLIST_CHOICES) as Field[]).filter((f) => WAITLIST_CHOICES[f].includes("Other"));
const ANSWER_KEYS = new Set<string>([...SINGLE, ...MULTI, "anything_else", ...WITH_OTHER.map((f) => `${f}_other`)]);

/** The CSV header, in order. */
const COLUMNS = [
  "email",
  "submitted_at",
  "variant",
  "list_id",
  "stage",
  "situation",
  "situation_other",
  "outcome",
  "outcome_other",
  "obstacle",
  "obstacle_other",
  "budget",
  "anything_else",
  "format",
  "language",
  "language_other",
  "ages",
  "stories",
  "stories_other",
] as const;

const MAX_BODY = 16 * 1024;
const TOKEN_MS = 24 * 3_600_000;
const TOKEN = /^(w-[0-9a-f]{64})\.([A-Za-z0-9_-]{32})$/;
const ROW_ID = /^w-[0-9a-f]{64}$/;
const UNAVAILABLE = "the waiting list is not available right now";
const DEFAULT_PAGE = 50;
const MAX_PAGE = 100;

export interface WaitlistContext {
  stores: Stores;
  now: () => number;
  /** Parses the JSON body; the second argument is the byte limit. */
  jsonBody: (req: CoreRequest, maxBytes?: number) => unknown;
  /** Counts one hit of the caller's IP; false = over the limit. Absent = there is no store for the counts. */
  limit?: (kind: "join" | "visit", req: CoreRequest) => Promise<boolean>;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const listOf = (v: unknown) => (typeof v === "string" && WAITLIST_LISTS.includes(v) ? v : WAITLIST_DEFAULT_LIST);
const variantOf = (v: unknown) =>
  typeof v === "string" && WAITLIST_VARIANTS.includes(v) ? v : WAITLIST_DEFAULT_VARIANT;

/** Trimmed and lower-cased; one "@", a dot in the domain, no spaces or control characters. Null otherwise. */
function emailOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length > WAITLIST_LIMITS.email || /[\s\p{Cc}]/u.test(e)) return null;
  return /^[^@]+@[^@]+\.[^@]+$/.test(e) ? e : null;
}

// ------------------------------------------------------------ anonymous routes

export async function handleWaitlist(ctx: WaitlistContext, req: CoreRequest): Promise<CoreResponse> {
  if (req.method.toUpperCase() !== "POST") return errorResponse(404, "not found");
  const path = req.path.replace(/\/$/, "");
  if (path === "/api/waitlist/visit") return visit(ctx, req);
  if (path !== "/api/waitlist" && path !== "/api/waitlist/answers") return errorResponse(404, "not found");
  const store = ctx.stores.waitlist;
  if (!store || !ctx.limit) throw new HttpError(503, UNAVAILABLE);
  // size and type first (413, 415), then the limit; a body that is not JSON is a 400 only after the limit
  let body: unknown;
  let badJson: HttpError | null = null;
  try {
    body = ctx.jsonBody(req, MAX_BODY);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 400) throw e;
    badJson = e;
  }
  if (!(await ctx.limit("join", req))) throw new HttpError(429, "too many tries; try again later");
  if (badJson) throw badJson;
  return path === "/api/waitlist" ? join(ctx, store, body) : answers(ctx, store, body);
}

async function join(ctx: WaitlistContext, store: WaitlistStore, body: unknown): Promise<CoreResponse> {
  if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object", ["the body"]);
  const secret = randomBytes(24).toString("base64url");
  // the honeypot: a filled field gets the normal answer for a row that does not exist, and nothing is stored
  if (body.website !== undefined && body.website !== null && body.website !== "")
    return jsonResponse(200, { token: `w-${randomBytes(32).toString("hex")}.${secret}` });
  const email = emailOf(body.email);
  const problems = [
    ...(email ? [] : ["enter a valid email address"]),
    ...(body.adult === true ? [] : ["confirm that you are 18 or older"]),
  ];
  if (!email || problems.length) throw new HttpError(400, problems.join("; "), problems);

  const id = `w-${sha256(email)}`;
  for (let attempt = 0; ; attempt++) {
    const at = ctx.now();
    const cur = await store.getRow(id);
    const base = cur ?? {
      id,
      email,
      stage: "email" as const,
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      submitted_at: new Date(at).toISOString(),
    };
    try {
      await store.putRow({
        ...base,
        // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
        list_id: listOf(body.list),
        variant: variantOf(body.variant),
        tokenHash: sha256(secret),
        tokenExpiresAt: new Date(at + TOKEN_MS).toISOString(),
      });
      return jsonResponse(200, { token: `${id}.${secret}` });
    } catch (e) {
      if (!(e instanceof ConflictError) || attempt >= 2) throw e;
    }
  }
}

/** The row the token belongs to, or a 404 (one message for every miss). */
async function rowOfToken(ctx: WaitlistContext, store: WaitlistStore, token: unknown): Promise<WaitlistRowRecord> {
  const m = typeof token === "string" ? TOKEN.exec(token) : null;
  const [, id, secret] = m ?? [];
  const row = id ? await store.getRow(id) : null;
  if (
    !secret ||
    !row?.tokenHash ||
    !(Date.parse(row.tokenExpiresAt ?? "") > ctx.now()) ||
    !timingSafeEqual(Buffer.from(sha256(secret)), Buffer.from(row.tokenHash))
  )
    throw new HttpError(404, "not found");
  return row;
}

/** The validated answers, or a 400 naming every problem. */
function answersOf(v: unknown): Record<string, string | string[]> {
  if (!isObject(v)) throw new HttpError(400, "answers must be an object", ["answers"]);
  const problems: string[] = [];
  const out: Record<string, string | string[]> = {};
  if (Object.keys(v).some((k) => !ANSWER_KEYS.has(k))) problems.push("unknown answer field");
  const isChoice = (f: Field, x: unknown): x is string => typeof x === "string" && WAITLIST_CHOICES[f].includes(x);
  for (const f of SINGLE) {
    const x = v[f];
    if (isChoice(f, x)) out[f] = x;
    else problems.push(`${f}: pick one of the choices`);
  }
  for (const f of MULTI) {
    const x: unknown = v[f];
    if (Array.isArray(x) && x.length > 0 && new Set(x).size === x.length && x.every((c) => isChoice(f, c)))
      out[f] = x as string[];
    else problems.push(`${f}: pick one or more of the choices`);
  }
  for (const f of WITH_OTHER) {
    const key = `${f}_other`;
    if (v[key] === undefined) continue;
    const text = typeof v[key] === "string" ? v[key].trim() : "";
    const chosen = ([] as unknown[]).concat(v[f]).includes("Other");
    if (chosen && text.length >= 1 && text.length <= WAITLIST_LIMITS.other) out[key] = text;
    else problems.push(`${key}: 1 to ${WAITLIST_LIMITS.other} characters, only with "Other"`);
  }
  if (v.anything_else !== undefined) {
    const text = v.anything_else;
    if (typeof text !== "string" || text.length > WAITLIST_LIMITS.anything_else)
      problems.push(`anything_else: at most ${WAITLIST_LIMITS.anything_else} characters`);
    else if (text.trim()) out.anything_else = text.trim();
  }
  if (problems.length) throw new HttpError(400, "check your answers", problems);
  return out;
}

async function answers(ctx: WaitlistContext, store: WaitlistStore, body: unknown): Promise<CoreResponse> {
  const input = isObject(body) ? body : {};
  for (let attempt = 0; ; attempt++) {
    const row = await rowOfToken(ctx, store, input.token);
    const given = answersOf(input.answers);
    const { id, email, list_id, variant, etag } = row;
    try {
      // built from the row's own fields, so answers of an earlier round do not linger
      await store.putRow({
        ...(given as Partial<WaitlistRowRecord>),
        id,
        email,
        // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
        list_id,
        variant,
        stage: "complete",
        // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
        submitted_at: new Date(ctx.now()).toISOString(),
        tokenHash: null,
        tokenExpiresAt: null,
        ...(etag ? { etag } : {}),
      });
      return emptyResponse(204);
    } catch (e) {
      if (!(e instanceof ConflictError) || attempt >= 2) throw e;
    }
  }
}

async function visit(ctx: WaitlistContext, req: CoreRequest): Promise<CoreResponse> {
  const store = ctx.stores.waitlist;
  if (!store || !ctx.limit || !(await ctx.limit("visit", req))) return emptyResponse(204);
  let input: unknown;
  try {
    input = ctx.jsonBody(req, MAX_BODY);
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
  }
  // too big, not sent as JSON or unreadable: still 204, and nothing is counted
  if (!isObject(input)) return emptyResponse(204);
  const list = listOf(input.list);
  const variant = variantOf(input.variant);
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  await store.incrementCounter({ id: `v-${list}-${variant}-${day}`, list_id: list, variant, day });
  return emptyResponse(204);
}

// ------------------------------------------------------------ admin routes

/** Only the contract's fields: never the token hash, its expiry or the etag. */
function viewOf(r: WaitlistRowRecord): WaitlistRowView {
  const out: Record<string, unknown> = { id: r.id };
  for (const c of COLUMNS) if (r[c] !== undefined) out[c] = r[c];
  return out as unknown as WaitlistRowView;
}

async function summaryOf(store: WaitlistStore, list: string): Promise<WaitlistSummaryView> {
  const rows = (await store.listRows(list))?.rows ?? [];
  const days = new Map<string, number>();
  for (const c of await store.listCounters(list)) days.set(c.day, (days.get(c.day) ?? 0) + c.count);
  const byDay = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count }));
  const visits = byDay.reduce((n, d) => n + d.count, 0);
  const complete = rows.filter((r) => r.stage === "complete").length;
  const counts = Object.fromEntries(
    (Object.keys(WAITLIST_CHOICES) as Field[]).map((f) => {
      const picked = rows.flatMap((r) => ([] as unknown[]).concat(r[f] ?? []));
      return [f, Object.fromEntries(WAITLIST_CHOICES[f].map((c) => [c, picked.filter((p) => p === c).length]))];
    }),
  ) as WaitlistSummaryView["counts"];
  return {
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    list_id: list,
    visits: { total: visits, byDay },
    signups: { email: rows.length - complete, complete, total: rows.length },
    conversion: visits ? rows.length / visits : null,
    counts,
  };
}

/** One RFC 4180 cell; a leading formula character is defused with an apostrophe. */
function csvCell(v: unknown): string {
  let s = Array.isArray(v) ? v.join("; ") : String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function csvOf(rows: WaitlistRowRecord[]): string {
  const lines = [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(","))];
  return `${lines.join("\r\n")}\r\n`;
}

async function rowsPage(store: WaitlistStore, list: string, query: Record<string, string>): Promise<CoreResponse> {
  const limit = query.limit ? Number(query.limit) : DEFAULT_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE)
    throw new HttpError(400, `limit must be 1 to ${MAX_PAGE}`);
  const page = await store.listRows(list, { limit, cursor: query.cursor || null });
  if (!page) throw new HttpError(400, "bad cursor");
  const out: WaitlistRowsView = { rows: page.rows.map(viewOf), next: page.next };
  return jsonResponse(200, out);
}

export async function handleAdminWaitlist(
  ctx: { stores: Stores; iso: () => string; userHash: (userId: string) => string },
  req: CoreRequest,
  who: Principal,
  rest: string[],
): Promise<CoreResponse> {
  const store = ctx.stores.waitlist;
  if (!store) throw new HttpError(503, UNAVAILABLE);
  const method = req.method.toUpperCase();
  const list = listOf(req.query.list);
  if (method === "GET" && rest.length === 0) return jsonResponse(200, await summaryOf(store, list));
  if (method === "GET" && rest.length === 1 && rest[0] === "rows") return rowsPage(store, list, req.query);
  if (method === "GET" && rest.length === 1 && rest[0] === "export.csv") {
    const rows = (await store.listRows(list))?.rows ?? [];
    return fileResponse(new TextEncoder().encode(csvOf(rows)), "text/csv; charset=utf-8", {
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="waitlist-${list}.csv"`,
    });
  }
  if (method === "DELETE" && rest.length === 1) {
    // only row ids: visit counters cannot be deleted
    const id = rest[0] ?? "";
    if (!ROW_ID.test(id) || !(await store.deleteRow(id))) throw new HttpError(404, "not found");
    await ctx.stores.audit.add({
      at: ctx.iso(),
      action: "waitlist.delete",
      orderId: null,
      userHash: ctx.userHash(who.userId),
    });
    return emptyResponse(204);
  }
  throw new HttpError(404, "not found");
}
