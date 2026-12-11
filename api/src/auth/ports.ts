// Frozen contract of the own-accounts sign-in (emailed one-time codes, cookie sessions in Cosmos DB).
// Types and constants only, no I/O. Fields may gain optional members only.

/** The session cookie: 32 random bytes, base64url. */
export const AUTH_COOKIE = "__Host-fb_session";
/** Digits in a login code. */
export const CODE_LENGTH = 6;
/** A code is valid for 10 minutes. */
export const CODE_TTL_MS = 600_000;
/** Wrong tries before a code is void. */
export const CODE_MAX_TRIES = 5;
/** Least time between two codes for one email. */
export const SEND_GAP_MS = 30_000;
export const SENDS_PER_EMAIL_PER_HOUR = 5;
export const SENDS_PER_IP_PER_HOUR = 20;
/** Global send cap per hour when AUTH_MAX_SENDS_PER_HOUR is unset. */
export const DEFAULT_MAX_SENDS_PER_HOUR = 1000;
export const VERIFIES_PER_IP_PER_HOUR = 30;
/** Session length when AUTH_SESSION_DAYS is unset. */
export const DEFAULT_SESSION_DAYS = 30;

/** The pending code of one email. `id` = "c-" + hex SHA-256 of the lower-cased email (never the email itself); `codeHash` = salted SHA-256. */
export interface LoginCodeRecord {
  id: string;
  codeHash: string;
  salt: string;
  expiresAt: string;
  tries: number;
  ttl: number;
  etag?: string;
}

/**
 * One rate-limit window. `hits` = ISO times inside the window; `expiresAt` = newest hit + the window.
 * Ids: "r-email-<hash>", "r-ip-<hash>", "r-verify-<hash>", "r-global".
 */
export interface RateRecord {
  id: string;
  hits: string[];
  expiresAt: string;
  ttl: number;
  etag?: string;
}

/**
 * Login codes and rate windows (container `codes`, partition /id).
 * put creates when `etag` is absent, else replaces with an IfMatch; ConflictError on a stale etag or a create that exists.
 * An expired record (its `expiresAt` has passed) reads as null.
 * Replacing a code is a get then a put with the read etag (or a create when none).
 */
export interface CodeStore {
  get(id: string): Promise<LoginCodeRecord | RateRecord | null>;
  put<T extends LoginCodeRecord | RateRecord>(r: T): Promise<T>;
  delete(id: string): Promise<void>;
}

/** One signed-in browser. `id` = hex SHA-256 of the token (the token itself is never stored). */
export interface SessionRecord {
  id: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  ttl: number;
}

/** Sessions (container `sessions`, partition /id). Expired reads as null; `delete` of a missing id is not an error. */
export interface SessionStore {
  get(id: string): Promise<SessionRecord | null>;
  create(s: SessionRecord): Promise<SessionRecord>;
  delete(id: string): Promise<void>;
  /** Deletes every session of one user ("sign out everywhere"); resolves to the number deleted. */
  deleteByUser(userId: string): Promise<number>;
}
