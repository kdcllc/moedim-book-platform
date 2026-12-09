// The wizard's sign-out pieces: who is signed in (/.auth/me), the sign-out path, and the provider's end-session
// address on the signed-out page. No network, no browser.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SIGN_OUT_HREF, accountName, loadAccount, providerSignOutUrl } from "../../src/create/account";

const REPO = join(__dirname, "..", "..");
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("accountName", () => {
  it("reads userDetails, falls back for an id-only principal, null otherwise", () => {
    expect(accountName({ clientPrincipal: { userDetails: " dana@example.com ", userId: "u1" } })).toBe("dana@example.com");
    expect(accountName({ clientPrincipal: { userId: "u1" } })).toBe("your account");
    for (const body of [null, {}, { clientPrincipal: null }, { clientPrincipal: {} }, "x"]) expect(accountName(body)).toBeNull();
  });
});

describe("loadAccount", () => {
  it("returns the name from /.auth/me", async () => {
    const f = vi.fn(async () => json({ clientPrincipal: { userDetails: "dana@example.com" } }));
    expect(await loadAccount(f as unknown as typeof fetch)).toBe("dana@example.com");
    expect(f).toHaveBeenCalledWith("/.auth/me", expect.anything());
  });

  it("is null for HTML (the dev server), a failing status, or a network error", async () => {
    const html = vi.fn(async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }));
    expect(await loadAccount(html as unknown as typeof fetch)).toBeNull();
    expect(await loadAccount((async () => json({}, 404)) as unknown as typeof fetch)).toBeNull();
    expect(await loadAccount((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe("sign-out addresses", () => {
  it("logs out of the site and lands on the signed-out page", () => {
    expect(SIGN_OUT_HREF).toBe("/.auth/logout?post_logout_redirect_uri=/signed-out.html");
  });

  it("adds the way back to the provider's end-session address", () => {
    const url = providerSignOutUrl("https://t.ciamlogin.com/tid/oauth2/v2.0/logout", "https://site.example");
    expect(url).toBe("https://t.ciamlogin.com/tid/oauth2/v2.0/logout?post_logout_redirect_uri=https%3A%2F%2Fsite.example%2Fsigned-out.html");
  });

  it("skips the provider when the build kept the placeholder or the value is not https", () => {
    for (const e of [null, undefined, "", "FAMILYID_LOGOUT_PLACEHOLDER", "http://t/logout", "javascript:alert(1)"]) {
      expect(providerSignOutUrl(e, "https://site.example")).toBeNull();
    }
  });

  it("the signed-out page carries the placeholder deploy-dev replaces, and the SW leaves it to the network", () => {
    expect(readFileSync(join(REPO, "signed-out.html"), "utf8")).toContain('content="FAMILYID_LOGOUT_PLACEHOLDER"');
    expect(readFileSync(join(REPO, ".github/workflows/deploy-dev.yml"), "utf8")).toContain("FAMILYID_LOGOUT_PLACEHOLDER");
    expect(readFileSync(join(REPO, "public/sw.js"), "utf8")).toContain('url.pathname === "/signed-out.html"');
  });
});
