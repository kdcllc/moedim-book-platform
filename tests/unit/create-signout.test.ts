// The wizard's account pieces: who is signed in (GET /api/auth/me), sign-out (POST /api/auth/logout), and the
// signed-out page. No network, no browser.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as account from "../../src/create/account";
import { loadAccount, signOut } from "../../src/create/account";

const REPO = join(__dirname, "..", "..");
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("loadAccount", () => {
  it("returns the email from /api/auth/me, asked same-origin and never from a cache", async () => {
    const f = vi.fn(async () => json({ email: " dana@example.com " }));
    expect(await loadAccount(f as unknown as typeof fetch)).toBe("dana@example.com");
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/me");
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("is null for a 401, a 404 (the dev server), HTML, a body with no email, or a network error", async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => json({ error: "sign in first" }, 401),
      async () => json({ error: "not found" }, 404),
      async () => json({ error: "sign-in is not set up" }, 503),
      async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
      async () => json({}),
      async () => json({ email: "" }),
      async () => json({ email: 42 }),
      async () => json(null),
      async () => {
        throw new TypeError("offline");
      },
    ];
    for (const c of cases) expect(await loadAccount(c as unknown as typeof fetch)).toBeNull();
  });
});

describe("signOut", () => {
  it("posts JSON to /api/auth/logout for this session", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await signOut(f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(String(init.body))).toEqual({ everywhere: false });
  });

  it("asks for every session when told to", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await signOut(f as unknown as typeof fetch, true);
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ everywhere: true });
  });

  it("resolves when the call fails or the network is down", async () => {
    await expect(signOut((async () => json({ error: "x" }, 500)) as unknown as typeof fetch)).resolves.toBeUndefined();
    await expect(
      signOut((async () => {
        throw new TypeError("offline");
      }) as unknown as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("the /.auth pieces are gone", () => {
    for (const name of ["SIGN_OUT_HREF", "accountName", "providerSignOutUrl"])
      expect(name in account, name).toBe(false);
  });
});

describe("signed-out.html", () => {
  const html = readFileSync(join(REPO, "signed-out.html"), "utf8");

  it("has no provider step and no /.auth path", () => {
    expect(html).not.toContain("familyid-logout");
    expect(html).not.toContain("FAMILYID_LOGOUT_PLACEHOLDER");
    expect(html).not.toContain("/.auth/");
  });

  it("says the person is signed out, links to sign in again and to the book, and keeps its styles", () => {
    expect(html).toContain("You are signed out");
    expect(html).toMatch(/<a href="\/sign-in\.html\?next=\/create\.html">Sign in again<\/a>/);
    // waitlist goal: "/" is the dev-site home; the Hanukkah link opens the reader directly
    expect(html).toMatch(/<a href="\/\?book=hanukkah">Read the Hanukkah book<\/a>/);
    expect(html).toContain('<script type="module" src="/src/signed-out.ts"></script>');
    // the page only loads its styles and mounts the theme toggle, once
    expect(readFileSync(join(REPO, "src/signed-out.ts"), "utf8").trim()).toBe(
      [
        'import "./create/create.css";',
        'import { mountThemeToggle } from "./shared/theme";',
        "",
        'document.getElementById("page-head")?.append(mountThemeToggle());',
      ].join("\n"),
    );
  });

  it("the service worker leaves it to the network", () => {
    expect(readFileSync(join(REPO, "public/sw.js"), "utf8")).toContain('url.pathname === "/signed-out.html"');
  });
});
