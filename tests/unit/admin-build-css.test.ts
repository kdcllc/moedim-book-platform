// The published admin page must keep its own colors: the wizard's styles once loaded last and put dark-mode text on a
// light page. The dev server orders styles differently, so this reads the real build.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const out = mkdtempSync(join(tmpdir(), "admin-css-"));

beforeAll(async () => {
  vi.stubEnv("VITE_CREATE", "1");
  await build({ logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(out, { recursive: true, force: true });
});

/** The page's stylesheets in load order, as one text. */
function stylesOf(page: string): string {
  const html = readFileSync(join(out, page), "utf8");
  const hrefs = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1] ?? "");
  const css = hrefs.map((href) => readFileSync(join(out, href), "utf8")).join("");
  return css.replace(/\s+/g, ""); // the same text whether or not the build shortens it
}

/** The styles outside the wizard's cascade layer (create.css's @imports build into several layer blocks). */
function withoutLayer(css: string): string {
  const at = css.indexOf("@layerwizard{");
  if (at < 0) return css;
  let depth = 0;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return withoutLayer(css.slice(0, at) + css.slice(i + 1));
  }
  return css;
}

describe("the published admin styles", () => {
  it("hold the wizard's styles in a layer, so the admin colors win", () => {
    const css = stylesOf("admin.html");
    expect(css).toContain("@layerwizard{");
    const own = withoutLayer(css);
    const bodies = [...own.matchAll(/(?:^|\})body\{([^}]*)\}/g)].map((m) => m[1] ?? "");
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) if (body.includes("background")) expect(body).toContain("var(--surface)");
    expect(own).not.toContain("--paper:#f7efdc");
  });

  it("leave the wizard page's own styles as they were", () => {
    const css = stylesOf("create.html");
    expect(css).not.toContain("@layerwizard");
    expect(css).toContain("--paper:#f7efdc");
  });
});
