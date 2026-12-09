// The public sign-in page and how it is deployed: read as text/JSON, no build. A wrong 401 redirect, a missing
// bundle entry or an offline-cached sign-in page would each break sign-in on the hosted site.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const text = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const swa = JSON.parse(text("infra/swa-dev/staticwebapp.config.json"));
const routes: Array<{ route: string; allowedRoles?: string[]; statusCode?: number }> = swa.routes;
const routeOf = (path: string) => routes.find(r => r.route === path);

describe("infra/swa-dev/staticwebapp.config.json", () => {
  it("sends a 401 to /sign-in.html with a 302", () => {
    expect(swa.responseOverrides["401"]).toEqual({ redirect: "/sign-in.html", statusCode: 302 });
  });
  it("does not send a 401 to the identity provider's own login path", () => {
    const target = JSON.stringify(swa.responseOverrides["401"]);
    expect(target).not.toMatch(/\.auth\/login/);
    expect(target).not.toMatch(/aad|entra|microsoftonline/i);
  });
  it("keeps /sign-in.html out of the navigation fallback, so it is not rewritten to the reader", () => {
    expect(swa.navigationFallback.exclude).toContain("/sign-in.html");
    expect(swa.navigationFallback.rewrite).toBe("/index.html");
  });
  it("has a /sign-in.html route that anyone can open (no allowedRoles)", () => {
    const r = routeOf("/sign-in.html");
    expect(r, "route /sign-in.html").toBeDefined();
    expect(r!.allowedRoles).toBeUndefined();
  });
  it("still requires sign-in for /create.html and /create", () => {
    expect(routeOf("/create.html")!.allowedRoles).toEqual(["authenticated"]);
    expect(routeOf("/create")!.allowedRoles).toEqual(["authenticated"]);
  });
  it("no public route requires a role other than the wizard's", () => {
    const guarded = routes.filter(r => r.allowedRoles).map(r => r.route).sort();
    expect(guarded).toEqual(["/create", "/create.html"]);
  });
  it("the signed-out page is also open", () => {
    expect(swa.navigationFallback.exclude).toContain("/signed-out.html");
    expect(routeOf("/signed-out.html")?.allowedRoles).toBeUndefined();
  });
});

describe("vite.config.ts", () => {
  it("builds sign-in.html as an entry of the dev site", () => {
    const cfg = text("vite.config.ts");
    expect(cfg).toMatch(/input:\s*\{[^}]*signIn:\s*"sign-in\.html"/);
  });
});

describe("sign-in.html", () => {
  const html = text("sign-in.html");
  it("has no inline style or script (the hosted CSP allows only 'self')", () => {
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);   // every <script> has a src
    for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) expect(m[1]!.trim()).toBe("");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);                  // no inline event handlers
  });
  it("tells people any email address works and where to create an account", () => {
    expect(html).toContain("any email address");
    expect(html).toContain("No account? Create one");
  });
  it("both buttons go to the sign-in route and come back to the wizard", () => {
    const hrefs = [...html.matchAll(/<a\b[^>]*class="signin-btn[^"]*"[^>]*href="([^"]+)"/g)].map(m => m[1]);
    expect(hrefs).toEqual(Array(2).fill("/.auth/login/familyid?post_login_redirect_uri=/create.html"));
  });
  it("is not indexed", () => {
    expect(html).toMatch(/<meta name="robots" content="noindex">/);
  });
});

describe("public/sw.js", () => {
  it("leaves /sign-in.html to the network (never cached offline)", () => {
    const line = text("public/sw.js").split("\n").find(l => l.includes('"/signed-out.html"'));
    expect(line, "the network-only line").toBeDefined();
    expect(line).toContain('url.pathname === "/sign-in.html"');
    expect(line).toMatch(/return;\s*$/);
  });
});
