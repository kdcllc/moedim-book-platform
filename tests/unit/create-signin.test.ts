// The wizard's sign-in pieces for the hosted site: ApiRequestError.signInNeeded, the sign-in link, and the service
// worker leaving the API, the sign-in paths and the wizard page to the network. No network, no browser.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, createApiClient } from "../../src/create/api";
import { ACCOUNT_POINTS, READER_SIGNIN_POINTS } from "../../src/account-help";
import { signInHref } from "../../src/create/ui";

const REPO = join(__dirname, "..", "..");

describe("ApiRequestError.signInNeeded", () => {
  it("is true for 401 only", () => {
    expect(new ApiRequestError(401, "sign in first").signInNeeded).toBe(true);
    for (const status of [200, 400, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503]) {
      expect(new ApiRequestError(status, "x").signInNeeded, String(status)).toBe(false);
    }
  });

  it("is what the client raises for a 401 answer, with the server's message", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "sign in first" }), { status: 401, headers: { "content-type": "application/json" } }));
    const api = createApiClient({ baseUrl: "http://127.0.0.1:1", fetch: fetch as unknown as typeof globalThis.fetch });
    const err = await api.getOrder("fam-aaaaaaaa").then(() => null, e => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.signInNeeded).toBe(true);
    expect(err.error).toBe("sign in first");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("is false for another failing status from the client", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "unknown order" }), { status: 404, headers: { "content-type": "application/json" } }));
    const api = createApiClient({ baseUrl: "http://127.0.0.1:1", fetch: fetch as unknown as typeof globalThis.fetch });
    const err = await api.getOrder("fam-aaaaaaaa").then(() => null, e => e);
    expect(err.signInNeeded).toBe(false);
    expect(err.status).toBe(404);
  });
});

describe("signInHref", () => {
  const withLocation = (pathname: string, hash: string) => vi.stubGlobal("location", { pathname, hash });
  afterEach(() => vi.unstubAllGlobals());

  it("goes to the familyid login and returns to the page, with the path and hash URL-encoded", () => {
    withLocation("/create.html", "#/family");
    const href = signInHref();
    expect(href).toBe("/.auth/login/familyid?post_login_redirect_uri=%2Fcreate.html%23%2Ffamily");
    expect(href.startsWith("/.auth/login/familyid?post_login_redirect_uri=")).toBe(true);
    const back = new URL(href, "http://localhost").searchParams.get("post_login_redirect_uri");
    expect(back).toBe("/create.html#/family");
  });

  it("encodes characters that would break out of the query (&, ?, spaces, #)", () => {
    withLocation("/create.html", "#/a b&x=1?y#z");
    const href = signInHref();
    expect(href.split("?")).toHaveLength(2);
    expect(href.split("&")).toHaveLength(1);
    expect(new URL(href, "http://localhost").searchParams.get("post_login_redirect_uri")).toBe("/create.html#/a b&x=1?y#z");
  });

  it("works without a hash", () => {
    withLocation("/create.html", "");
    expect(signInHref()).toBe("/.auth/login/familyid?post_login_redirect_uri=%2Fcreate.html");
  });
});

describe("service worker: private paths go to the network", () => {
  const source = readFileSync(join(REPO, "public", "sw.js"), "utf8");

  /** Runs public/sw.js in a sandbox and fires a fetch event; returns whether the worker took the request over. */
  function handled(url: string, opts: { method?: string; mode?: string } = {}): boolean {
    const listeners: Record<string, (e: any) => void> = {};
    const cache = { match: async () => undefined, put: async () => undefined, addAll: async () => undefined };
    const sandbox: Record<string, unknown> = {
      location: { origin: "http://localhost" },
      caches: { open: async () => cache, keys: async () => [], delete: async () => true },
      fetch: async () => ({ ok: false, clone: () => ({}) }),
      URL,
      Promise,
    };
    sandbox.self = { addEventListener: (type: string, fn: (e: any) => void) => { listeners[type] = fn; }, clients: {}, skipWaiting: () => undefined, location: sandbox.location };
    vm.runInNewContext(source, sandbox);
    let took = false;
    const event = {
      request: { method: opts.method ?? "GET", url: `http://localhost${url}`, mode: opts.mode ?? "cors" },
      respondWith: (p: Promise<unknown>) => { took = true; void Promise.resolve(p).catch(() => undefined); },
    };
    listeners.fetch!(event);
    return took;
  }

  it("leaves /api/, /.auth/ and /create.html to the network, also for navigations", () => {
    for (const url of ["/api/orders/fam-aaaaaaaa", "/api/orders/fam-aaaaaaaa/files/images/p3.jpg", "/api/orders/x/pdf", "/.auth/login/familyid", "/.auth/me", "/create.html", "/create", "/sign-in.html"]) {
      expect(handled(url), url).toBe(false);
      expect(handled(url, { mode: "navigate" }), `${url} (navigate)`).toBe(false);
    }
    expect(handled("/orders/fam-aaaaaaaa/book.json")).toBe(false);   // order pictures and books too
  });

  it("still serves the offline book: shell navigation, book JSON, hashed assets and pictures", () => {
    expect(handled("/", { mode: "navigate" })).toBe(true);
    expect(handled("/book/book.json")).toBe(true);
    expect(handled("/assets/index-abc123.js")).toBe(true);
    expect(handled("/images/page-1.webp")).toBe(true);
  });

  it("ignores non-GET requests", () => {
    expect(handled("/book/book.json", { method: "POST" })).toBe(false);
  });
});

describe("sign-in wording", () => {
  it("the account points say any email works, there is no password, and how to create one", () => {
    expect(ACCOUNT_POINTS).toHaveLength(4);
    expect(ACCOUNT_POINTS.some(p => p.includes("any email address"))).toBe(true);
    expect(ACCOUNT_POINTS.some(p => p.includes("No account? Create one"))).toBe(true);
  });

  it("the returning-reader points never offer to create an account", () => {
    expect(READER_SIGNIN_POINTS.length).toBeGreaterThan(0);
    for (const p of READER_SIGNIN_POINTS) expect(p).not.toContain("Create one");
  });

  it("the reader's 401 notice uses readerSignInHelp", () => {
    const src = readFileSync(join(REPO, "src/main.ts"), "utf8");
    expect(src).toMatch(/import \{[^}]*readerSignInHelp[^}]*\} from "\.\/account-help"/);
    expect(src).toContain("readerSignInHelp(");
  });
});
