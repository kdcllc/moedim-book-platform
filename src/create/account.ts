// Who is signed in on the hosted site, the site's own sign-in page, and sign-out. The local dev server has no
// /api/auth, so there the account line stays hidden.
import type { AuthMeView, ProfileInput } from "./api-types";

/** Where a sign-in returns when the page it came from is missing or not a same-origin path. */
export const DEFAULT_NEXT = "/create.html";
const NEXT_MAX = 300;
const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f\s]/;

/** The site's sign-in page, coming back to `next` (a path on this site) afterwards. */
export function signInPageHref(next: string): string {
  return `/sign-in.html?next=${encodeURIComponent(next)}`;
}

/**
 * The page a sign-in may return to: only a short path on this site (starts with "/" but not "//" or "/\", no control
 * character, no whitespace, same origin once resolved). Gives its path, search and hash (never one that starts "//");
 * anything else is DEFAULT_NEXT.
 */
export function safeNext(raw: string | null | undefined, origin: string = location.origin): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > NEXT_MAX) return DEFAULT_NEXT;
  if (CONTROL_OR_SPACE.test(raw)) return DEFAULT_NEXT;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return DEFAULT_NEXT;
  try {
    const url = new URL(raw, origin);
    if (url.origin !== origin) return DEFAULT_NEXT;
    const out = `${url.pathname}${url.search}${url.hash}`;
    // dot segments can resolve "/..//host" to "//host", which a browser reads as another site
    return out.startsWith("//") || out.startsWith("/\\") ? DEFAULT_NEXT : out;
  } catch {
    return DEFAULT_NEXT;
  }
}

/** Asks the API who is signed in (email, profile): null on any failure (dev server 404, offline, 401). */
export async function loadMe(fetchFn: typeof fetch = fetch): Promise<AuthMeView | null> {
  try {
    const res = await fetchFn("/api/auth/me", {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    const body = (await res.json()) as Partial<AuthMeView> | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    if (!email) return null;
    return { email, profile: body?.profile ?? null, needsProfile: body?.needsProfile === true };
  } catch {
    return null;
  }
}

/** The signed-in person's email, or null. */
export async function loadAccount(fetchFn: typeof fetch = fetch): Promise<string | null> {
  return (await loadMe(fetchFn))?.email ?? null;
}

/** Saves "About you". Gives the status (null when no answer came) and the server's message. */
export async function saveProfile(
  input: ProfileInput,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number | null; error: string }> {
  try {
    const res = await fetchFn("/api/auth/profile", {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(input),
    });
    const body = res.ok ? null : ((await res.json().catch(() => null)) as { error?: unknown } | null);
    return { status: res.status, error: typeof body?.error === "string" ? body.error : "" };
  } catch {
    return { status: null, error: "" };
  }
}

/** Ends this session (or, with `everywhere`, every session of the person). Resolves even when the call fails. */
export async function signOut(fetchFn: typeof fetch = fetch, everywhere = false): Promise<void> {
  try {
    await fetchFn("/api/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ everywhere }),
    });
  } catch {
    // offline or refused: the signed-out page still shows; the cookie ends by itself
  }
}
