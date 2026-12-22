// Login codes, hashed ids and sliding-window rate limits of the own-accounts sign-in.
// Nothing here keeps or logs an email, a code or an IP in plain text: ids and code hashes are SHA-256.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { ConflictError, type CoreRequest } from "../ports.js";
import { CODE_LENGTH, type CodeStore, type LoginCodeRecord, type RateRecord } from "./ports.js";

type Env = Record<string, string | undefined>;

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** A new code: CODE_LENGTH digits from crypto.randomInt, leading zeros kept. */
export function makeCode(): string {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
}

/** A random 16-byte salt, hex. */
export const makeSalt = (): string => randomBytes(16).toString("hex");

/** Hex SHA-256 of `salt:email:code`; the email is lower-cased. */
export function hashCode(salt: string, email: string, code: string): string {
  return sha256(`${salt}:${email.toLowerCase()}:${code}`);
}

/** True when `code` hashes to `codeHash` under `salt` (constant-time compare). */
export function codeMatches(rec: Pick<LoginCodeRecord, "salt" | "codeHash">, email: string, code: string): boolean {
  const want = Buffer.from(String(rec.codeHash), "utf8");
  const got = Buffer.from(hashCode(String(rec.salt), email, code), "utf8");
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The code record id of an email: "c-" + hex SHA-256 of the lower-cased email. */
export const codeIdOf = (email: string): string => `c-${sha256(email.toLowerCase())}`;
/** Send window of one email. */
export const emailRateIdOf = (email: string): string => `r-email-${sha256(email.toLowerCase())}`;
/** Send window of one IP. */
export const ipRateIdOf = (ip: string): string => `r-ip-${sha256(ip.toLowerCase())}`;
/** Verify window of one IP. */
export const verifyRateIdOf = (ip: string): string => `r-verify-${sha256(ip.toLowerCase())}`;
/** The global send window. */
export const GLOBAL_RATE_ID = "r-global";

/** AUTH_PROXY_HOPS: an integer 0 to 5, else 1. */
export function proxyHopsOf(env: Env): number {
  const raw = (env.AUTH_PROXY_HOPS ?? "").trim();
  if (!/^\d+$/.test(raw)) return 1;
  const n = Number(raw);
  return n >= 0 && n <= 5 ? n : 1;
}

/** One x-forwarded-for entry without its port and IPv6 brackets. */
function bareAddress(entry: string): string {
  const v6 = /^\[([^\]]*)\](?::\d+)?$/.exec(entry);
  if (v6) return v6[1];
  // one colon = IPv4 or a name with a port; more colons = a bare IPv6 address (no port to strip)
  return (entry.match(/:/g) ?? []).length === 1 ? entry.replace(/:\d*$/, "") : entry;
}

/**
 * The client address the per-IP limits count. AUTH_MODE=dev: remoteHost. Otherwise the x-forwarded-for entry
 * AUTH_PROXY_HOPS places from the right end (clamped to the first entry), else remoteHost when the header is missing or empty.
 */
export function clientIpOf(req: CoreRequest, env: Env): string {
  if (env.AUTH_MODE === "dev") return req.remoteHost;
  const entries = (req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((s) => bareAddress(s.trim()))
    .filter((s) => s !== "");
  if (entries.length === 0) return req.remoteHost;
  return entries[Math.max(0, entries.length - 1 - proxyHopsOf(env))];
}

export interface RateRule {
  /** Hits allowed inside the window. */
  limit: number;
  windowMs: number;
  /** Least time since the newest hit (optional). */
  gapMs?: number;
}

const isRate = (r: unknown): r is RateRecord => !!r && Array.isArray((r as RateRecord).hits);

/**
 * Counts one hit in the sliding window `id`. Resolves true when the hit is allowed (and stored), false when over the
 * limit or inside the gap. Hits older than the window are dropped; `expiresAt` = the newest hit + the window.
 * A ConflictError is retried once; a second conflict counts as over the limit.
 */
export async function takeRate(codes: CodeStore, id: string, rule: RateRule, now: () => number): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = now();
    const cur = await codes.get(id);
    const rec = isRate(cur) ? cur : null;
    const hits = (rec?.hits ?? []).filter((h) => {
      const at = Date.parse(h);
      return Number.isFinite(at) && t - at < rule.windowMs;
    });
    if (hits.length >= rule.limit) return false;
    if (rule.gapMs !== undefined && hits.some((h) => t - Date.parse(h) < rule.gapMs!)) return false;
    const next: RateRecord = {
      id,
      hits: [...hits, new Date(t).toISOString()],
      expiresAt: new Date(t + rule.windowMs).toISOString(),
      ttl: Math.ceil(rule.windowMs / 1000),
      ...(cur?.etag ? { etag: cur.etag } : {}),
    };
    try {
      await codes.put(next);
      return true;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
  }
  return false;
}
