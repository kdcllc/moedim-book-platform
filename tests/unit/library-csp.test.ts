// library.html on the hosted site: the Content-Security-Policy allows only 'self' scripts and styles, so the page (source and
// built) has no inline script, style element, style attribute or event handler. Also checks both Static Web Apps configs.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const text = (p: string): string => readFileSync(p, "utf8");

function expectNoInline(html: string): void {
  expect(html).not.toMatch(/<style[\s>]/i);
  expect(html).not.toMatch(/\sstyle\s*=/i);
  expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi)) expect((m[1] ?? "").trim()).toBe("");
  expect(html).not.toMatch(/\son[a-z]+\s*=/i);
}

describe("library.html", () => {
  it("source has no inline script, style or handler and loads its script from a file", () => {
    const html = text("library.html");
    expectNoInline(html);
    expect(html).toContain('<script type="module" src="/src/library/main.ts"></script>');
    expect(html).toMatch(/<title>[^<]+<\/title>/);
  });
  it("is a Vite input of the dev-site build only", () => {
    expect(text("vite.config.ts")).toMatch(/input:\s*\{[^}]*library:\s*"library\.html"/);
  });
  it("built copy (when dist-create or dist has one) has no inline script, style or handler", () => {
    const built = ["dist-create/library.html", "dist/library.html"].filter((f) => existsSync(f));
    for (const f of built) expectNoInline(text(f));
  });
});

interface Swa {
  navigationFallback: { exclude: string[] };
  routes: { route: string; rewrite?: string; headers?: Record<string, string>; allowedRoles?: string[] }[];
}

describe("Static Web Apps configs", () => {
  const dev = JSON.parse(text("infra/swa-dev/staticwebapp.config.json")) as Swa;
  const pub = JSON.parse(text("public/staticwebapp.config.json")) as Swa;
  it("dev config serves /library.html and /api/* outside the fallback, no-cache; /books/* is only a rewrite to the API's book pages (book files come from the API)", () => {
    expect(dev.navigationFallback.exclude).toContain("/library.html");
    expect(dev.navigationFallback.exclude).toContain("/api/*");
    expect(dev.navigationFallback.exclude).not.toContain("/books/*");
    expect(dev.routes.find((x) => x.route === "/library.html")?.headers?.["Cache-Control"]).toBe("no-cache");
    expect(dev.routes.find((x) => x.route === "/books/*" && !x.rewrite)).toBeUndefined();
    expect(dev.routes.find((x) => x.route === "/books/*")).toEqual({ route: "/books/*", rewrite: "/api/site/books" });
  });
  it("no route restricts /library.html or /api/catalog", () => {
    for (const cfg of [dev, pub])
      for (const r of cfg.routes)
        if (r.route === "/library.html" || r.route.startsWith("/api/catalog")) expect(r.allowedRoles).toBeUndefined();
  });
  it("public config keeps /api/* out of the fallback and has no /books/* rule", () => {
    expect(pub.navigationFallback.exclude).toContain("/api/*");
    expect(pub.navigationFallback.exclude).not.toContain("/books/*");
    expect(pub.routes.find((x) => x.route === "/books/*")).toBeUndefined();
  });
});
