// The public sign-in page and how it is deployed: read as text/JSON, no build. A leftover Static Web Apps provider or
// role guard, a missing bundle entry or an offline-cached sign-in page would each break sign-in on the hosted site.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const text = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const swa = JSON.parse(text("infra/swa-dev/staticwebapp.config.json"));
const routes: Array<{ route: string; allowedRoles?: string[]; statusCode?: number }> = swa.routes;
const routeOf = (path: string) => routes.find((r) => r.route === path);

describe("infra/swa-dev/staticwebapp.config.json", () => {
  it("declares no sign-in provider (no auth block)", () => {
    expect(swa.auth).toBeUndefined();
    expect(text("infra/swa-dev/staticwebapp.config.json")).not.toMatch(/familyid|FAMILYID/);
  });
  it("guards no route with a role", () => {
    expect(routes.filter((r) => r.allowedRoles).map((r) => r.route)).toEqual([]);
    expect(routeOf("/create.html"), "route /create.html").toBeDefined();
    expect(routeOf("/create"), "route /create").toBeDefined();
  });
  it("has no 401 response override", () => {
    expect(swa.responseOverrides?.["401"]).toBeUndefined();
  });
  it("still answers 404 for the built-in providers' login paths", () => {
    for (const p of ["/.auth/login/github", "/.auth/login/aad", "/.auth/login/twitter"])
      expect(routeOf(p)?.statusCode, p).toBe(404);
  });
  it("keeps /sign-in.html and /signed-out.html out of the navigation fallback, so they are not rewritten to the reader", () => {
    expect(swa.navigationFallback.exclude).toContain("/sign-in.html");
    expect(swa.navigationFallback.exclude).toContain("/signed-out.html");
    expect(swa.navigationFallback.rewrite).toBe("/index.html");
  });
  it("has /sign-in.html and /signed-out.html routes that anyone can open", () => {
    for (const p of ["/sign-in.html", "/signed-out.html"]) {
      expect(routeOf(p), `route ${p}`).toBeDefined();
      expect(routeOf(p)!.allowedRoles).toBeUndefined();
    }
  });
});

describe(".github/workflows/deploy-dev.yml", () => {
  const wf = text(".github/workflows/deploy-dev.yml");
  it("neither reads nor sets the FAMILYID secrets or settings", () => {
    expect(wf).not.toMatch(/FAMILYID/);
    expect(wf).not.toContain("appsettings set");
  });
  it("still looks up the dev site and writes SWA_NAME, failing when there is none", () => {
    expect(wf).toContain("az staticwebapp list -g rg-famb-fbook-dev --query '[0].name' -o tsv");
    expect(wf).toContain('echo "SWA_NAME=$swa" >> "$GITHUB_ENV"');
    expect(wf).toContain(
      'test -n "$swa" || { echo "::error::No Static Web App found (apply static-web-apps first)"; exit 1; }',
    );
    expect(wf).toMatch(/az staticwebapp secrets list -n "\$SWA_NAME"/);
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
  const tagOf = (id: string): string => {
    const m = new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`).exec(html);
    expect(m, `#${id}`).not.toBeNull();
    return m![0];
  };
  it("has no inline style or script (the hosted CSP allows only 'self')", () => {
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i); // every <script> has a src
    for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi)) expect(m[1]!.trim()).toBe("");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i); // no inline event handlers
    expect(html).toContain('<script type="module" src="/src/sign-in.ts"></script>');
  });
  it("no longer uses the /.auth sign-in", () => {
    expect(html).not.toContain("/.auth/");
    expect(html).not.toContain("familyid");
  });
  it("tells people any email address works and that the first sign-in makes the account", () => {
    expect(html).toContain("any email address");
    expect(html).toContain("6-digit code");
    expect(html).not.toContain("No account? Create one");
  });
  it("asks for the email in a labelled, required email field", () => {
    const input = tagOf("signin-email");
    expect(input).toMatch(/\stype="email"/);
    expect(input).toMatch(/\sautocomplete="email"/);
    expect(input).toMatch(/\srequired[\s>]/);
    expect(html).toMatch(/<label for="signin-email">[^<]+<\/label>/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Email me a code<\/button>/);
  });
  it("has the honeypot field website, out of reach and hidden from people by a class", () => {
    const input = tagOf("signin-website");
    expect(input).toMatch(/\sname="website"/);
    expect(input).toMatch(/\stabindex="-1"/);
    expect(input).toMatch(/\sautocomplete="off"/);
    expect(input).toMatch(/\saria-hidden="true"/);
    expect(html).toMatch(
      /<div class="hp-field" aria-hidden="true">\s*<label for="signin-website">[^<]+<\/label>\s*<input\b[^>]*id="signin-website"/,
    );
    expect(text("src/create/create.css")).toMatch(/\.hp-field\s*\{[^}]*visibility:\s*hidden/);
  });
  it("has the code step: a labelled 6-digit code field and its buttons", () => {
    const input = tagOf("signin-code");
    expect(input).toMatch(/\sinputmode="numeric"/);
    expect(input).toMatch(/\sautocomplete="one-time-code"/);
    expect(input).toMatch(/\spattern="\[0-9\]\{6\}"/);
    expect(html).toMatch(/<label for="signin-code">[^<]+<\/label>/);
    for (const name of ["Sign in", "Send a new code", "Use another email"]) expect(html).toContain(`>${name}</button>`);
    expect(html).toMatch(/<div id="signin-error" class="error-box" role="alert"/);
  });
  it("is not indexed", () => {
    expect(html).toMatch(/<meta name="robots" content="noindex">/);
  });
});

describe("public/sw.js", () => {
  it("leaves /sign-in.html to the network (never cached offline)", () => {
    const line = text("public/sw.js")
      .split("\n")
      .find((l) => l.includes('"/signed-out.html"'));
    expect(line, "the network-only line").toBeDefined();
    expect(line).toContain('url.pathname === "/sign-in.html"');
    expect(line).toMatch(/return;\s*$/);
  });
});
