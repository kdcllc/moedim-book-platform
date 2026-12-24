// What search engines get from the hosted site: robots.txt, the sitemap and book-page routes, the deploy step that adds the
// Sitemap line, and the reader's search tags. Read as text/JSON, no build.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shortDescription as apiShort } from "../../api/src/core/site-render";
import { bookDescription, markNoindex, setSearchTags, shortDescription } from "../../src/books";

const text = (p: string) => readFileSync(p, "utf8");
const swa = JSON.parse(text("infra/swa-dev/staticwebapp.config.json")) as {
  navigationFallback: { exclude: string[] };
  routes: { route: string; rewrite?: string }[];
};

describe("infra/swa-dev: robots.txt", () => {
  const robots = text("infra/swa-dev/robots.txt");
  const lines = robots.split("\n").map((l) => l.trim());
  it("allows the public book, catalog and site addresses and blocks the rest of /api/, admin, create and sign-in", () => {
    for (const l of [
      "Allow: /",
      "Allow: /api/books/",
      "Allow: /api/catalog",
      "Allow: /api/site/",
      "Disallow: /api/",
      "Disallow: /admin",
      "Disallow: /create",
      "Disallow: /sign-in",
      "Disallow: /signed-out",
    ])
      expect(lines, l).toContain(l);
  });
  it("does not block ?order= or ?share= (a blocked page cannot show its noindex) and holds no address", () => {
    expect(robots).not.toMatch(/order=|share=/);
    expect(robots).not.toMatch(/https?:\/\/|^Sitemap:/m);
  });
});

describe("infra/swa-dev: routes", () => {
  it("rewrites /sitemap.xml and /books/* to the API and never falls back to index.html for them or robots.txt", () => {
    expect(swa.routes.find((r) => r.route === "/sitemap.xml")?.rewrite).toBe("/api/site/sitemap.xml");
    expect(swa.routes.find((r) => r.route === "/books/*")?.rewrite).toMatch(/^\/api\/site\/books/);
    for (const p of ["/sitemap.xml", "/robots.txt"]) expect(swa.navigationFallback.exclude).toContain(p);
  });
  it("leaves the frozen Hanukkah site's config alone", () => {
    expect(text("public/staticwebapp.config.json")).not.toMatch(/sitemap|robots|api\/site/);
  });
});

describe("deploy-dev.yml: the Sitemap line", () => {
  const wf = text(".github/workflows/deploy-dev.yml");
  it("copies robots.txt into the build and adds the Sitemap line only when SITE_URL is set", () => {
    expect(wf).toContain("cp infra/swa-dev/robots.txt dist/robots.txt");
    expect(wf).toContain('if [ -n "$site" ]; then printf');
    expect(wf).toContain(["SITE_URL: $", "{{ vars.SITE_URL }}"].join(""));
    expect(wf).toMatch(/Sitemap: %s\/sitemap\.xml/);
  });
});

describe("the reader's search tags", () => {
  // A tiny stand-in for the parts of a document the helpers touch (no DOM library in the unit tests).
  class Node {
    attrs: Record<string, string> = {};
    constructor(readonly tag: string) {}
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    }
    getAttribute(k: string) {
      return this.attrs[k] ?? null;
    }
  }
  const doc = () => {
    const nodes: Node[] = [];
    const matches = (n: Node, sel: string) => {
      const m = /^(\w+)\[(\w+)="([^"]*)"\]$/.exec(sel);
      return !!m && n.tag === m[1] && (n as unknown as Record<string, string>)[m[2] as string] === m[3];
    };
    return {
      location: { origin: "https://site.example.test" },
      createElement: (tag: string) => new Node(tag),
      head: {
        querySelector: (sel: string) => nodes.find((n) => matches(n, sel)) ?? null,
        querySelectorAll: (sel: string) => nodes.filter((n) => matches(n, sel)),
        appendChild: (n: Node) => {
          nodes.push(n);
          return n;
        },
      },
    } as unknown as Document;
  };
  const book = { title: "Purim", pages: [{ text: [] }, { text: ["Esther was brave.", "She spoke."] }] } as never;
  it("a family or shared page gets a robots noindex tag, once", () => {
    const d = doc();
    markNoindex(d);
    markNoindex(d);
    expect(d.head.querySelectorAll('meta[name="robots"]')).toHaveLength(1);
    expect(d.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex");
  });
  it("a catalog book gets its canonical /books/<id> link and its description", () => {
    const d = doc();
    setSearchTags("purim", book, d);
    expect(d.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      "https://site.example.test/books/purim",
    );
    expect(d.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "Esther was brave. She spoke.",
    );
  });
  it("the description is cut at a word within 160 characters, like the API's", () => {
    const long = "word ".repeat(100);
    expect(shortDescription(long).length).toBeLessThanOrEqual(160);
    for (const t of [long, "short text", "x".repeat(400), "a, b; c. ".repeat(40)])
      expect(shortDescription(t)).toBe(apiShort(t));
    expect(bookDescription({ title: "T", subtitle: "S", pages: [] } as never)).toBe("S");
  });
});
