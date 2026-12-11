// Session tokens and the session cookie. Only the SHA-256 of a token is stored (the session id).
import { createHash, randomBytes } from "node:crypto";
import { AUTH_COOKIE, DEFAULT_SESSION_DAYS } from "./ports.js";

type Env = Record<string, string | undefined>;

/** 32 random bytes, base64url: 43 characters. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A new session token: 32 random bytes, base64url. */
export const makeToken = (): string => randomBytes(32).toString("base64url");

/** The session id of a token: hex SHA-256. */
export const sessionIdOf = (token: string): string => createHash("sha256").update(token).digest("hex");

/** AUTH_SESSION_DAYS: an integer 1 to 365, else DEFAULT_SESSION_DAYS. */
export function sessionDaysOf(env: Env): number {
  const raw = (env.AUTH_SESSION_DAYS ?? "").trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_SESSION_DAYS;
  const n = Number(raw);
  return n >= 1 && n <= 365 ? n : DEFAULT_SESSION_DAYS;
}

const ATTRS = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** The Set-Cookie value that signs a browser in for `days` days. */
export function signInCookie(token: string, days: number): string {
  return `${AUTH_COOKIE}=${token}; ${ATTRS}; Max-Age=${days * 86400}`;
}

/** The Set-Cookie value that removes the session cookie. */
export function signOutCookie(): string {
  return `${AUTH_COOKIE}=; ${ATTRS}; Max-Age=0`;
}

/** The session token from a Cookie header: only `__Host-fb_session`, only a 43-character base64url value; else null. */
export function readSessionCookie(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== AUTH_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return TOKEN.test(value) ? value : null;
  }
  return null;
}
