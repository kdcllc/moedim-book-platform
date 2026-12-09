// Sign-in readers. The hosted API trusts the Static Web App's x-ms-client-principal header; local runs use one
// fixed dev user, accepted only from the local machine. The one exception is /api/auth/otp-send: it is excluded
// from platform auth and protected by the Entra bearer-token check in api/src/email/verify-token.ts.
import type { CoreRequest, Principal } from "../ports.js";

export type PrincipalReader = (req: CoreRequest) => Principal | null;

/** The only sign-in provider the hosted API accepts. */
export const SIGN_IN_PROVIDER = "familyid";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Decodes the SWA principal header (base64 JSON). Null when missing, malformed, from another provider than "familyid", without a userId or not "authenticated". */
export function readSwaPrincipal(req: CoreRequest): Principal | null {
  const raw = req.headers["x-ms-client-principal"];
  if (!raw) return null;
  try {
    const data = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as unknown;
    if (data === null || typeof data !== "object") return null;
    const p = data as { identityProvider?: unknown; userId?: unknown; userDetails?: unknown; userRoles?: unknown };
    if (p.identityProvider !== SIGN_IN_PROVIDER) return null;
    if (typeof p.userId !== "string" || p.userId === "") return null;
    if (!Array.isArray(p.userRoles) || !p.userRoles.includes("authenticated")) return null;
    return { userId: p.userId, email: typeof p.userDetails === "string" && p.userDetails !== "" ? p.userDetails : null };
  } catch {
    return null;
  }
}

/** One fixed user, only for a request from this machine. `DEV_USER_EMAIL` (when set) is its email, so a local admin can be tested. */
export function readDevPrincipal(req: CoreRequest, env: Record<string, string | undefined> = process.env): Principal | null {
  const email = env.DEV_USER_EMAIL?.trim();
  return LOOPBACK.has(req.remoteHost.toLowerCase()) ? { userId: "dev-user", email: email ? email : null } : null;
}

export function selectPrincipalReader(env: Record<string, string | undefined>): PrincipalReader {
  return env.AUTH_MODE === "dev" ? readDevPrincipal : readSwaPrincipal;
}
