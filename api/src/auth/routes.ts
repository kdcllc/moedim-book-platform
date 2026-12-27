// The sign-in routes: POST /api/auth/start and verify, GET /api/auth/me, POST /api/auth/logout, PUT /api/auth/profile.
// Answers never say whether an account exists and never echo the email or the code. Nothing here logs.
import { createHash } from "node:crypto";
import type { AuthMeView, HeardFrom, ProfileView } from "../../../src/create/api-types.js";
import { type PrincipalReader, signInReady } from "../core/auth.js";
import { emptyResponse, HttpError, isObject, jsonResponse } from "../core/http.js";
import { buildSignInEmail } from "../email/template.js";
import {
  type AccountRecord,
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  type EmailSender,
  NotFoundError,
  type Principal,
  type Stores,
} from "../ports.js";
import {
  clientIpOf,
  codeIdOf,
  codeMatches,
  emailRateIdOf,
  GLOBAL_RATE_ID,
  hashCode,
  ipRateIdOf,
  makeCode,
  makeSalt,
  takeRate,
  verifyRateIdOf,
} from "./codes.js";
import {
  CODE_LENGTH,
  CODE_MAX_TRIES,
  CODE_TTL_MS,
  DEFAULT_MAX_SENDS_PER_HOUR,
  type LoginCodeRecord,
  SEND_GAP_MS,
  SENDS_PER_EMAIL_PER_HOUR,
  SENDS_PER_IP_PER_HOUR,
  type SessionRecord,
  VERIFIES_PER_IP_PER_HOUR,
} from "./ports.js";
import { makeToken, readSessionCookie, sessionDaysOf, sessionIdOf, signInCookie, signOutCookie } from "./sessions.js";

type Env = Record<string, string | undefined>;

export interface AuthContext {
  stores: Stores;
  env: Env;
  now: () => number;
  iso: () => string;
  jsonBody: (req: CoreRequest, maxBytes?: number) => unknown;
  /** The sign-in email sender; absent = /api/auth/start answers 503. */
  email?: EmailSender;
  readPrincipal: PrincipalReader;
  userHash: (userId: string) => string;
  /** Gets only errors without email, code or token in them. */
  reportError: (e: unknown) => void;
}

const HOUR_MS = 3_600_000;
const MAX_AUTH_BODY = 4 * 1024;
const WRONG_CODE = "the code is wrong or has expired";
const BAD_EMAIL = "enter a valid email address";
const CODE_DIGITS = new RegExp(`^\\d{${CODE_LENGTH}}$`);

/** Trimmed and lower-cased; 3 to 254 characters, exactly one "@", no whitespace. Null otherwise. */
export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length < 3 || e.length > 254) return null;
  if (e.split("@").length !== 2) return null;
  if (/\s/.test(e)) return null;
  return e;
}

/** AUTH_MAX_SENDS_PER_HOUR: a positive integer, else DEFAULT_MAX_SENDS_PER_HOUR. */
export function maxSendsOf(env: Env): number {
  const raw = (env.AUTH_MAX_SENDS_PER_HOUR ?? "").trim();
  const n = Number(raw);
  return /^\d+$/.test(raw) && n >= 1 ? n : DEFAULT_MAX_SENDS_PER_HOUR;
}

/** The deterministic id of a new person: "u-" + the first 32 hex of SHA-256(lower-cased email). */
export const newUserIdOf = (email: string): string =>
  `u-${createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 32)}`;

const isLoginCode = (r: unknown): r is LoginCodeRecord =>
  isObject(r) && typeof r.codeHash === "string" && typeof r.salt === "string" && typeof r.expiresAt === "string";

const ROUTES = new Set([
  "POST /api/auth/start",
  "POST /api/auth/verify",
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "PUT /api/auth/profile",
]);

/**
 * The waiting list's per-IP limits (join and answers share one window, visits have their own), kept with the sign-in
 * windows; only a hash of the IP is stored. Undefined when there is no code store.
 */
export function waitlistLimiter(ctx: {
  stores: Stores;
  env: Env;
  now: () => number;
}): ((kind: "join" | "visit", req: CoreRequest) => Promise<boolean>) | undefined {
  const codes = ctx.stores.codes;
  if (!codes) return undefined;
  return (kind, req) => {
    const hash = createHash("sha256").update(clientIpOf(req, ctx.env).toLowerCase()).digest("hex");
    const [prefix, limit] = kind === "join" ? ["r-wl", 10] : ["r-wlv", 30];
    return takeRate(codes, `${prefix}-${hash}`, { limit: Number(limit), windowMs: HOUR_MS }, ctx.now);
  };
}

/** Dispatches one /api/auth/* request. Throws HttpError for the answers it chooses; anything else is a 500 for the caller. */
export async function handleAuth(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  const key = `${req.method.toUpperCase()} ${req.path}`;
  if (!ROUTES.has(key)) throw new HttpError(404, "not found");
  if (!signInReady(ctx.stores)) throw new HttpError(503, "sign-in is not set up");
  switch (key) {
    case "POST /api/auth/start":
      return start(ctx, req);
    case "POST /api/auth/verify":
      return verify(ctx, req);
    case "GET /api/auth/me":
      return me(ctx, req);
    case "PUT /api/auth/profile":
      return putProfile(ctx, req);
    default:
      return logout(ctx, req);
  }
}

async function start(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  const codes = ctx.stores.codes!;
  const body = ctx.jsonBody(req, MAX_AUTH_BODY);
  const email = normalizeEmail(isObject(body) ? body.email : undefined);
  if (!email || !isObject(body)) throw new HttpError(400, BAD_EMAIL);
  // the honeypot: a filled field gets the normal answer, and nothing is stored or sent
  if (body.website !== undefined && body.website !== null && body.website !== "")
    return jsonResponse(202, { ok: true });
  if (!ctx.email) throw new HttpError(503, "sign-in email is not set up");

  const ip = clientIpOf(req, ctx.env);
  const tooMany = () => new HttpError(429, "too many sign-in codes; wait a little and try again");
  if (
    !(await takeRate(
      codes,
      emailRateIdOf(email),
      { limit: SENDS_PER_EMAIL_PER_HOUR, windowMs: HOUR_MS, gapMs: SEND_GAP_MS },
      ctx.now,
    ))
  )
    throw tooMany();
  if (!(await takeRate(codes, ipRateIdOf(ip), { limit: SENDS_PER_IP_PER_HOUR, windowMs: HOUR_MS }, ctx.now)))
    throw tooMany();
  if (!(await takeRate(codes, GLOBAL_RATE_ID, { limit: maxSendsOf(ctx.env), windowMs: HOUR_MS }, ctx.now)))
    throw tooMany();

  // a new code replaces the old one: a get, then a put with its etag (a create when there is none)
  const code = makeCode();
  const salt = makeSalt();
  const id = codeIdOf(email);
  for (let attempt = 0; ; attempt++) {
    const old = await codes.get(id);
    const rec: LoginCodeRecord = {
      id,
      codeHash: hashCode(salt, email, code),
      salt,
      expiresAt: new Date(ctx.now() + CODE_TTL_MS).toISOString(),
      tries: 0,
      ttl: CODE_TTL_MS / 1000,
      ...(old?.etag ? { etag: old.etag } : {}),
    };
    try {
      await codes.put(rec);
      break;
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError) || attempt >= 1) throw e;
    }
  }

  try {
    await ctx.email.send(buildSignInEmail(email, code));
  } catch (e) {
    // the sender's error may hold the address: report only its name
    const safe = new Error("sign-in email send failed");
    if (e instanceof Error) safe.name = e.name;
    ctx.reportError(safe);
    try {
      await codes.delete(id);
    } catch {
      /* the code expires by itself */
    }
    throw new HttpError(502, "the sign-in email could not be sent; try again");
  }
  return jsonResponse(202, { ok: true });
}

async function verify(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  const codes = ctx.stores.codes!;
  const body = ctx.jsonBody(req, MAX_AUTH_BODY);
  const ip = clientIpOf(req, ctx.env);
  if (!(await takeRate(codes, verifyRateIdOf(ip), { limit: VERIFIES_PER_IP_PER_HOUR, windowMs: HOUR_MS }, ctx.now))) {
    throw new HttpError(429, "too many tries; wait a little and try again");
  }
  if (!isObject(body)) throw new HttpError(400, WRONG_CODE);
  const email = normalizeEmail(body.email);
  if (!email) throw new HttpError(400, BAD_EMAIL);
  const code = typeof body.code === "string" ? body.code.trim() : "";

  const id = codeIdOf(email);
  const cur = await codes.get(id);
  if (!isLoginCode(cur) || !(Date.parse(cur.expiresAt) > ctx.now())) throw new HttpError(400, WRONG_CODE);
  if (!(Number(cur.tries) < CODE_MAX_TRIES)) {
    await codes.delete(id);
    throw new HttpError(400, WRONG_CODE);
  }
  // every try is counted before the compare; a lost race on the count never signs in
  let counted: LoginCodeRecord;
  try {
    counted = await codes.put({ ...cur, tries: (Number(cur.tries) || 0) + 1 });
  } catch (e) {
    if (e instanceof ConflictError || e instanceof NotFoundError) throw new HttpError(400, WRONG_CODE);
    throw e;
  }
  if (!CODE_DIGITS.test(code) || !codeMatches(cur, email, code)) {
    if (counted.tries >= CODE_MAX_TRIES) await codes.delete(id);
    throw new HttpError(400, WRONG_CODE);
  }
  await codes.delete(id);

  const userId = await signInAccount(ctx, email);
  const view = await meView(ctx, userId, email);
  const days = sessionDaysOf(ctx.env);
  const token = makeToken();
  const createdAt = ctx.now();
  const session: SessionRecord = {
    id: sessionIdOf(token),
    userId,
    email,
    createdAt: new Date(createdAt).toISOString(),
    expiresAt: new Date(createdAt + days * 86_400_000).toISOString(),
    ttl: days * 86400,
  };
  await ctx.stores.sessions!.create(session);
  await ctx.stores.audit.add({ at: ctx.iso(), action: "auth.signin", orderId: null, userHash: ctx.userHash(userId) });
  const res = jsonResponse(200, view);
  res.headers["set-cookie"] = signInCookie(token, days);
  return res;
}

/**
 * The account of a code sign-in: the one found by email keeps its id (old userIds still own their orders);
 * otherwise the deterministic new id, created with the orders already made under it. Email and lastSeen are refreshed.
 */
async function signInAccount(ctx: AuthContext, email: string): Promise<string> {
  const accounts = ctx.stores.accounts;
  const found = await accounts.findByEmail!(email);
  const userId = found?.id ?? newUserIdOf(email);
  for (let attempt = 0; ; attempt++) {
    const at = ctx.iso();
    let cur: AccountRecord | null = attempt === 0 && found ? found : await accounts.get(userId);
    if (!cur) {
      const earlier = await ctx.stores.orders.listByOwner(userId);
      try {
        await accounts.put({
          id: userId,
          email,
          firstSeen: at,
          lastSeen: at,
          orderIds: earlier.map((o) => o.id),
          capOverrideUsd: null,
        });
        return userId;
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        cur = await accounts.get(userId); // made at the same time by another sign-in: re-read it
        if (!cur) throw e;
      }
    }
    try {
      await accounts.put({ ...cur, email, lastSeen: at });
      return userId;
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
      if (attempt >= 1) return userId; // someone else just wrote the account; the sign-in still stands
    }
  }
}

async function me(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  const who = await ctx.readPrincipal(req);
  if (!who) throw new HttpError(401, "sign in first");
  return jsonResponse(200, await meView(ctx, who.userId, who.email ?? "dev user"));
}

async function meView(ctx: AuthContext, userId: string, email: string): Promise<AuthMeView> {
  const profile = (await ctx.stores.accounts.get(userId))?.profile ?? null;
  return { email, profile, needsProfile: !profile?.name };
}

// Duplicate of HEARD_FROM and PROFILE_*_MAX (src/create/api-types.ts): the API cannot import runtime values from src/create.
const HEARD: readonly HeardFrom[] = ["friend", "congregation", "moedim", "search", "other"];
const NAME_MAX = 80;
const PLACE_MAX = 80;

/** The checked ProfileInput, stamped `updatedAt`; 400 on anything else. Unknown keys are ignored. */
function profileOf(body: unknown, updatedAt: string): ProfileView {
  if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > NAME_MAX || /\p{Cc}/u.test(name))
    throw new HttpError(400, `enter your name (at most ${NAME_MAX} characters)`);
  const rawPlace = body.place ?? "";
  const place = typeof rawPlace === "string" ? rawPlace.trim() : null;
  if (place === null || place.length > PLACE_MAX || /\p{Cc}/u.test(place))
    throw new HttpError(400, `the congregation or city must be at most ${PLACE_MAX} characters`);
  const heardFrom = body.heardFrom ?? null;
  if (heardFrom !== null && !HEARD.includes(heardFrom))
    throw new HttpError(400, "choose how you heard about us from the list");
  const optIn = body.updatesOptIn === undefined ? false : body.updatesOptIn;
  if (typeof optIn !== "boolean") throw new HttpError(400, "updatesOptIn must be true or false");
  return { name, heardFrom, place: place || null, updatesOptIn: optIn, updatedAt };
}

/** Saves "About you" on the signed-in person's account (made when missing). */
async function putProfile(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  const who = await ctx.readPrincipal(req);
  if (!who) throw new HttpError(401, "sign in first");
  const profile = profileOf(ctx.jsonBody(req, MAX_AUTH_BODY), ctx.iso());
  await saveProfile(ctx, who, profile);
  return jsonResponse(200, profile);
}

async function saveProfile(ctx: AuthContext, who: Principal, profile: ProfileView): Promise<void> {
  const accounts = ctx.stores.accounts;
  for (let attempt = 0; ; attempt++) {
    const cur = await accounts.get(who.userId);
    const at = ctx.iso();
    const next: AccountRecord = cur
      ? { ...cur, profile }
      : {
          id: who.userId,
          email: who.email,
          firstSeen: at,
          lastSeen: at,
          orderIds: (await ctx.stores.orders.listByOwner(who.userId)).map((o) => o.id),
          capOverrideUsd: null,
          profile,
        };
    try {
      await accounts.put(next);
      return;
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
      if (attempt >= 1) throw new HttpError(409, "your details changed at the same time; try again");
    }
  }
}

async function logout(ctx: AuthContext, req: CoreRequest): Promise<CoreResponse> {
  let everywhere = false;
  if (req.body && req.body.length > 0) {
    const body = ctx.jsonBody(req, MAX_AUTH_BODY);
    if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
    if (body.everywhere !== undefined && typeof body.everywhere !== "boolean")
      throw new HttpError(400, "everywhere must be true or false");
    everywhere = body.everywhere === true;
  }
  const sessions = ctx.stores.sessions!;
  const token = readSessionCookie(req.headers["cookie"]);
  if (token) {
    const id = sessionIdOf(token);
    const s = await sessions.get(id);
    if (s && everywhere && Date.parse(s.expiresAt) > ctx.now()) await sessions.deleteByUser(s.userId);
    else await sessions.delete(id);
  }
  const res = emptyResponse(204);
  res.headers["set-cookie"] = signOutCookie();
  return res;
}
