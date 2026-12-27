// The anonymous /api/site routes: sitemap, book pages and style sheet. Escaping for every place a book value lands,
// published-only, bad ids and headers, no SITE_URL, ETag, the description cut and the noindex header of private answers.
import { afterAll, describe, expect, it } from "vitest";
import { escapeMarkup, safeJson, shortDescription } from "../src/core/site-render.js";
import { serveSite } from "../src/core/site-serve.js";
import type { FileStore, Stores } from "../src/ports.js";
import { catalogEntry, cleanTempRoots, dec, enc, makeHarness } from "./helpers.js";

afterAll(cleanTempRoots);

const SITE = "https://books.example.test";
const siteEnv = (url: string): Record<string, string> => Object.fromEntries([["SITE_URL", url]]);
const HOSTILE = `</script><script>alert(1)</script>"'&<b>`;
const ANON = { who: null as null };

const book = (over: Record<string, unknown> = {}) => ({
  title: "Purim",
  publisher: { name: HOSTILE, url: "https://example.test" },
  language: "en",
  pages: [
    { number: 0, title: "Cover", text: [], image: { file: "images/p00-1a2b3c4d.jpg", alt: `A ${HOSTILE} cover` } },
    {
      number: 1,
      title: `One ${HOSTILE}`,
      text: [`Esther was brave ${HOSTILE}.`, "She spoke up."],
      image: { file: "images/p01.jpg", alt: "x" },
    },
    { number: 2, title: "Two", text: ["More."], image: { file: "images/p02.jpg", alt: "y" } },
  ],
  ...over,
});

async function setup(
  over: Parameters<typeof catalogEntry>[1] = {},
  b: unknown = book(),
  env: Record<string, string | undefined> = siteEnv(SITE),
) {
  const reads: string[] = [];
  const h = makeHarness({
    seedBaseBook: false,
    env,
    wrapStores: (s: Stores) => {
      const files: FileStore = {
        ...s.files,
        get: (a, id, p) => {
          reads.push(`get ${id}/${p}`);
          return s.files.get(a, id, p);
        },
        list: (a, id, p) => {
          reads.push(`list ${id}/${p ?? ""}`);
          return s.files.list(a, id, p);
        },
      };
      return {
        ...s,
        files,
        catalog: {
          ...s.catalog,
          get: (id) => {
            reads.push(`catalog ${id}`);
            return s.catalog.get(id);
          },
          list: () => {
            reads.push("catalog list");
            return s.catalog.list();
          },
        },
      };
    },
  });
  await h.stores.catalog.put(
    catalogEntry("purim", {
      personalizable: false,
      title: HOSTILE,
      subtitle: `Sub ${HOSTILE}`,
      ages: "5-9",
      coverImage: "/books/purim/images/p00-1a2b3c4d.jpg",
      bundle: { kind: "stored", bookUrl: "/api/books/purim/book.json" },
      ...over,
    }),
  );
  await h.stores.files.put("books", "purim", "v/1.0.0/book.json", enc(JSON.stringify(b)), "application/json");
  return { h, reads };
}
const text = (r: { body: unknown }) => dec(r.body as Uint8Array | string | null);

describe("escaping", () => {
  it("escapeMarkup and safeJson leave no raw markup characters", () => {
    expect(escapeMarkup(HOSTILE)).not.toMatch(/[<>"']/);
    expect(safeJson({ a: HOSTILE, b: "\u2028" })).not.toMatch(/[<>&\u2028]/);
    expect(JSON.parse(safeJson({ a: HOSTILE }))).toEqual({ a: HOSTILE });
  });

  it("a hostile title, subtitle, publisher, alt and page text never reach the book page raw (text, attribute and JSON-LD)", async () => {
    const { h } = await setup();
    const r = await h.call("GET", "/api/site/books/purim", ANON);
    expect(r.status).toBe(200);
    const html = text(r);
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<b>");
    // exactly one script element: the JSON-LD block, closed once
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    expect(JSON.parse(ld).name).toBe(HOSTILE);
    expect(html).toContain("&lt;/script&gt;");
    // every attribute value stays inside its quotes
    for (const m of html.matchAll(/<(?:meta|link|img|a)\b[^>]*>/g)) expect((m[0].match(/"/g) ?? []).length % 2).toBe(0);
  });

  it("a hostile title is escaped in the sitemap (image title) and does not break the XML", async () => {
    const { h } = await setup();
    const r = text(await h.call("GET", "/api/site/sitemap.xml", ANON));
    expect(r).toContain("&lt;/script&gt;");
    expect(r).not.toContain("<b>");
    expect(r).not.toContain("</script>");
  });
});

describe("the sitemap", () => {
  it("lists the library and every published book with lastmod and cover; never a draft or hidden one", async () => {
    const { h } = await setup();
    await h.stores.catalog.put(catalogEntry("secret", { status: "draft" }));
    await h.stores.catalog.put(catalogEntry("quiet", { status: "hidden" }));
    await h.stores.catalog.put(catalogEntry("badtime", { updatedAt: "yesterday" }));
    const r = await h.call("GET", "/api/site/sitemap.xml", ANON);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/xml; charset=utf-8");
    const xml = text(r);
    expect(xml).not.toContain(`<loc>${SITE}/</loc>`);
    expect(xml).toContain(`<loc>${SITE}/library.html</loc>`);
    expect(xml).toContain(`<loc>${SITE}/books/purim</loc>`);
    expect(xml).toContain("<lastmod>2026-12-01T12:00:00.000Z</lastmod>");
    expect(xml).toContain(`<image:loc>${SITE}/api/books/purim/images/p00-1a2b3c4d.jpg</image:loc>`);
    expect(xml).not.toContain("/books/secret");
    expect(xml).not.toContain("/books/quiet");
    // a record whose updatedAt is not a W3C datetime is listed without lastmod
    const bad = xml.slice(xml.indexOf("/books/badtime"));
    expect(bad.slice(0, bad.indexOf("</url>"))).not.toContain("lastmod");
  });

  it("lists only addresses whose own canonical is that address (not the home page, which is the reader)", async () => {
    const { h } = await setup({ title: "Purim" });
    await h.stores.catalog.put(catalogEntry("hanukkah", { personalizable: false }));
    await h.stores.files.put("books", "hanukkah", "v/1.0.0/book.json", enc(JSON.stringify(book())), "application/json");
    const xml = text(await h.call("GET", "/api/site/sitemap.xml", ANON));
    const locs = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).not.toContain(`${SITE}/`);
    const pages = locs.filter((l) => l.startsWith(`${SITE}/books/`));
    expect(pages).toHaveLength(2);
    for (const loc of pages) {
      const page = text(await h.call("GET", `/api/site/books/${loc.slice(`${SITE}/books/`.length)}`, ANON));
      expect(page).toContain(`<link rel="canonical" href="${loc}">`);
    }
  });

  it("costs one catalog read and no book read", async () => {
    const { h, reads } = await setup();
    reads.length = 0;
    await h.call("GET", "/api/site/sitemap.xml", ANON);
    expect(reads).toEqual(["catalog list"]);
  });
});

describe("the book page", () => {
  it("has title, description, canonical, Open Graph, Twitter card, lang, reader link and library link", async () => {
    const { h } = await setup({ title: "Purim", subtitle: "A story", language: "he" });
    const html = text(await h.call("GET", "/api/site/books/purim", ANON));
    expect(html).toContain('<html lang="he">');
    expect(html).toContain("<title>Purim | moedim.dev</title>");
    expect(html).toContain(`<link rel="canonical" href="${SITE}/books/purim">`);
    expect(html).toContain(`<meta property="og:image" content="${SITE}/api/books/purim/images/p00-1a2b3c4d.jpg">`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('href="/?book=purim">Read the book</a>');
    expect(html).toContain('href="/library.html"');
    expect(html).toContain("<li>Two</li>");
    expect(html).toContain("<p>She spoke up.</p>");
    expect(html).toContain('"typicalAgeRange":"5-9"');
    expect(html).toContain('"isAccessibleForFree":true');
    expect(html).not.toMatch(/<script(?![^>]*ld\+json)/);
  });

  // waitlist goal: "/" is the dev-site home, so the first book is linked by id like every other.
  it("the first book links the reader at /?book=hanukkah", async () => {
    const { h } = await setup();
    await h.stores.catalog.put(catalogEntry("hanukkah", { personalizable: false }));
    await h.stores.files.put("books", "hanukkah", "v/1.0.0/book.json", enc(JSON.stringify(book())), "application/json");
    expect(text(await h.call("GET", "/api/site/books/hanukkah", ANON))).toContain(
      'href="/?book=hanukkah">Read the book</a>',
    );
    // waitlist goal: no book page links the home page as "Read the book".
    for (const id of ["hanukkah", "purim"]) {
      const html = text(await h.call("GET", `/api/site/books/${id}`, ANON));
      expect(html).toContain(`href="/?book=${id}">Read the book</a>`);
      expect(html).not.toContain('href="/">Read the book</a>');
    }
  });

  it("its strict CSP has no unsafe-inline and no script source; nosniff; short cache with stale-while-revalidate", async () => {
    const { h } = await setup();
    const r = await h.call("GET", "/api/site/books/purim", ANON);
    expect(r.headers["content-security-policy"]).not.toMatch(/unsafe-inline|script-src/);
    expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["cache-control"]).toMatch(/^public, max-age=\d+, stale-while-revalidate=\d+$/);
    expect(text(r)).not.toMatch(/<style|\sstyle=/);
  });

  it("costs one catalog read and one book read", async () => {
    const { h, reads } = await setup();
    reads.length = 0;
    await h.call("GET", "/api/site/books/purim", ANON);
    expect(reads).toEqual(["catalog purim", "get purim/v/1.0.0/book.json"]);
  });

  it("answers 304 to a matching If-None-Match and nothing for HEAD", async () => {
    const { h } = await setup();
    const a = await h.call("GET", "/api/site/books/purim", ANON);
    expect(a.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);
    const hd = await h.call("HEAD", "/api/site/books/purim", ANON);
    expect(hd.status).toBe(200);
    expect(hd.body).toBeNull();
    expect(hd.headers.etag).toBe(a.headers.etag);
    const direct = (headers: Record<string, string>) =>
      serveSite(
        h.stores,
        { method: "GET", path: "/api/site/books/purim", query: {}, headers, body: null, remoteHost: "" },
        siteEnv(SITE),
      );
    const again = await direct({ "if-none-match": a.headers.etag });
    expect(again.status).toBe(304);
    expect(again.body).toBeNull();
    expect((await direct({ "if-none-match": '"other"' })).status).toBe(200);
  });

  it("the original path comes from x-ms-original-url when the request is rewritten", async () => {
    const { h } = await setup();
    const call = (headers: Record<string, string>) =>
      serveSite(
        h.stores,
        { method: "GET", path: "/api/site/books", query: {}, headers, body: null, remoteHost: "" },
        siteEnv(SITE),
      );
    expect((await call({ "x-ms-original-url": "https://x.test/books/purim?a=1" })).status).toBe(200);
    expect((await call({ "x-ms-original-url": "https://x.test/books/purim/" })).status).toBe(200);
    for (const bad of [
      "https://x.test/books/..%2Fpurim",
      "https://x.test/other/purim",
      "https://x.test/books/PURIM",
      "https://x.test/books/a/b",
      "not a url",
      "x".repeat(3000),
    ])
      expect((await call({ "x-ms-original-url": bad })).status, bad).toBe(404);
    expect((await call({})).status).toBe(404);
  });
});

describe("cache rules for a book named by the original-url header", () => {
  const rewritten = (h: Awaited<ReturnType<typeof setup>>["h"], headers: Record<string, string>, method = "GET") =>
    serveSite(
      h.stores,
      { method, path: "/api/site/books", query: {}, headers, body: null, remoteHost: "" },
      siteEnv(SITE),
    );

  it("200, 404 and HEAD answers are private and vary on the header; the direct address stays public", async () => {
    const { h } = await setup();
    const hdr = { "x-ms-original-url": "https://x.test/books/purim" };
    for (const r of [await rewritten(h, hdr), await rewritten(h, hdr, "HEAD")]) {
      expect(r.status).toBe(200);
      expect(r.headers["cache-control"]).toBe("private, max-age=300");
      expect(r.headers.vary).toBe("X-MS-Original-URL");
    }
    const miss = await rewritten(h, { "x-ms-original-url": "https://x.test/books/nope" });
    expect(miss.status).toBe(404);
    expect(miss.headers["cache-control"]).toBe("private, max-age=60");
    expect(miss.headers.vary).toBe("X-MS-Original-URL");
    expect((await rewritten(h, {})).headers["cache-control"]).toBe("private, max-age=60");
    const direct = await h.call("GET", "/api/site/books/purim", ANON);
    expect(direct.headers["cache-control"]).toMatch(/^public,/);
    expect(direct.headers.vary).toBeUndefined();
  });
});

describe("not found", () => {
  it("a draft, hidden, unknown or badly named book is one plain 404 page with noindex", async () => {
    const { h } = await setup();
    await h.stores.catalog.put(catalogEntry("draft1", { status: "draft" }));
    await h.stores.catalog.put(catalogEntry("hid1", { status: "hidden" }));
    // both have a stored book, so only their status keeps them out
    for (const id of ["draft1", "hid1"])
      await h.stores.files.put("books", id, "v/1.0.0/book.json", enc(JSON.stringify(book())), "application/json");
    const bodies = new Set<string>();
    for (const p of ["draft1", "hid1", "nope", "PURIM", "a%2Fb", "..", "purim%2F..%2Fx", "x".repeat(60)]) {
      const r = await h.call("GET", `/api/site/books/${p}`, ANON);
      expect(r.status, p).toBe(404);
      expect(r.headers["x-robots-tag"]).toBe("noindex");
      expect(text(r)).toContain('<meta name="robots" content="noindex">');
      bodies.add(text(r));
    }
    expect(bodies.size).toBe(1);
  });

  it("a published book with no stored book.json is a 404", async () => {
    const { h } = await setup();
    await h.stores.catalog.put(catalogEntry("empty", { personalizable: false }));
    expect((await h.call("GET", "/api/site/books/empty", ANON)).status).toBe(404);
  });

  it("without SITE_URL the sitemap and the pages are 404 (nothing is guessed from the Host header), the style sheet still works", async () => {
    for (const env of [{}, siteEnv("  "), siteEnv("ftp://x.test"), siteEnv("not a url")]) {
      const { h } = await setup({}, book(), env);
      for (const p of ["/api/site/sitemap.xml", "/api/site/books/purim"]) {
        const r = await h.call("GET", p, { ...ANON });
        expect(r.status, p).toBe(404);
      }
      expect((await h.call("GET", "/api/site/style.css", ANON)).status).toBe(200);
    }
  });

  it("other methods and unknown paths are 404", async () => {
    const { h } = await setup();
    expect((await h.call("POST", "/api/site/sitemap.xml", ANON)).status).toBe(404);
    expect((await h.call("GET", "/api/site/nothing", ANON)).status).toBe(404);
  });
});

describe("shortDescription", () => {
  it("keeps a short text, cuts a long one at a word within the limit and marks the cut", () => {
    expect(shortDescription("A  short\n text.")).toBe("A short text.");
    const long = "word ".repeat(100);
    const d = shortDescription(long);
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith("…")).toBe(true);
    expect(d.slice(0, -1).endsWith("wor")).toBe(false);
    expect(shortDescription("x".repeat(400)).length).toBeLessThanOrEqual(160);
  });
});

describe("private answers", () => {
  it("carry x-robots-tag noindex (orders, admin, auth, support, even a 401); the public routes do not", async () => {
    const { h } = await setup();
    for (const p of [
      "/api/orders/x",
      "/api/admin/orders",
      "/api/auth/session",
      "/api/support",
      "/api/share/nothing",
      "/api/share/x/book/book.json",
    ]) {
      const r = await h.call("GET", p, { who: null });
      expect(r.headers["x-robots-tag"], p).toBe("noindex");
    }
    expect((await h.call("GET", "/api/catalog", ANON)).headers["x-robots-tag"]).toBeUndefined();
    expect((await h.call("GET", "/api/site/sitemap.xml", ANON)).headers["x-robots-tag"]).toBeUndefined();
  });
});
