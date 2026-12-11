// Sign-in readers. The hosted API reads the signed-in person from the __Host-fb_session cookie (a session in the
// sessions store); local runs use one fixed dev user, accepted only from the local machine. The SWA principal header
// is never read. The one exception is /api/auth/otp-send: it is dispatched before the core and protected by the
// Entra bearer-token check in api/src/email/verify-token.ts.
import type { CoreRequest, Principal, Stores } from "../ports.js";
import { readSessionCookie, sessionIdOf } from "../auth/sessions.js";

export type PrincipalReader = (req: CoreRequest) => Principal | null | Promise<Principal | null>;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** One fixed user, only for a request from this machine. `DEV_USER_EMAIL` (when set) is its email, so a local admin can be tested. */
export function readDevPrincipal(req: CoreRequest, env: Record<string, string | undefined> = process.env): Principal | null {
  const email = env.DEV_USER_EMAIL?.trim();
  return LOOPBACK.has(req.remoteHost.toLowerCase()) ? { userId: "dev-user", email: email ? email : null } : null;
}

/** True when the stores can sign people in (codes, sessions and accounts.findByEmail are all present). */
export function signInReady(stores: Pick<Stores, "codes" | "sessions" | "accounts">): boolean {
  return !!stores.codes && !!stores.sessions && typeof stores.accounts?.findByEmail === "function";
}

/** Reads the session cookie and loads its session; null when the cookie or the session is missing or expired, or sign-in is not set up. */
export function createSessionReader(stores: Stores, now: () => number = Date.now): PrincipalReader {
  return async (req: CoreRequest): Promise<Principal | null> => {
    if (!signInReady(stores)) return null;
    const token = readSessionCookie(req.headers["cookie"]);
    if (!token) return null;
    const s = await stores.sessions!.get(sessionIdOf(token));
    if (!s || !(Date.parse(s.expiresAt) > now())) return null;
    return { userId: s.userId, email: s.email };
  };
}

/** AUTH_MODE=dev: the dev reader; anything else: the session reader. */
export function selectPrincipalReader(env: Record<string, string | undefined>, stores: Stores, now: () => number = Date.now): PrincipalReader {
  if (env.AUTH_MODE === "dev") return (req: CoreRequest) => readDevPrincipal(req, env);
  return createSessionReader(stores, now);
}
