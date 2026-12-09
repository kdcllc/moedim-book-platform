// Who is signed in on the hosted site, and the sign-out path. The local dev server has no /.auth, so there the
// account line stays hidden.

/** Leaves the site's session; /signed-out.html then also ends the sign-in provider's session. */
export const SIGN_OUT_HREF = "/.auth/logout?post_logout_redirect_uri=/signed-out.html";

/** The signed-in person's name from a /.auth/me body, or null when nobody is signed in or the body is not one. */
export function accountName(body: unknown): string | null {
  const p = (body as { clientPrincipal?: { userDetails?: unknown; userId?: unknown } } | null)?.clientPrincipal;
  if (!p || typeof p !== "object") return null;
  if (typeof p.userDetails === "string" && p.userDetails.trim()) return p.userDetails.trim();
  return typeof p.userId === "string" && p.userId ? "your account" : null;
}

/** Asks the hosted site who is signed in; null on any failure (dev server, offline, not signed in). */
export async function loadAccount(fetchFn: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchFn("/.auth/me", { headers: { accept: "application/json" }, cache: "no-store" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    return accountName(await res.json());
  } catch {
    return null;
  }
}

/**
 * The sign-in provider's end-session address with the way back, or null when the build has none (the placeholder
 * is still there, or it is not an https address).
 */
export function providerSignOutUrl(endpoint: string | null | undefined, origin: string): string | null {
  if (!endpoint || !/^https:\/\/[^\s"<>]+$/.test(endpoint)) return null;
  const url = new URL(endpoint);
  url.searchParams.set("post_logout_redirect_uri", `${origin}/signed-out.html`);
  return url.toString();
}
