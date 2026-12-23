import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetUrl, bookAssetUrl, catalogKey, loadBook, pageKey, store } from "../../src/data";
import { referenceUrl } from "../../src/links";
import type { Book } from "../../src/types";

const book = JSON.parse(readFileSync(join(__dirname, "../fixtures/books/hanukkah/book.json"), "utf8")) as Book;

describe("book.json", () => {
  it("has a cover and story pages numbered in order without gaps", () => {
    expect(book.pages.map((p) => p.number)).toEqual(book.pages.map((_, i) => i));
  });

  it("gives every page a picture and every story page some text or questions", () => {
    for (const p of book.pages) {
      expect(p.image.file, `page ${p.number}`).toMatch(/^images\//);
      if (p.number !== 0) expect(p.text.length + (p.questions?.length ?? 0), `page ${p.number}`).toBeGreaterThan(0);
    }
  });

  it("turns every reference in the book into a link", () => {
    for (const p of book.pages) {
      for (const ref of p.references ?? [])
        expect(referenceUrl(ref, book.links), `page ${p.number}: ${ref}`).not.toBeNull();
    }
  });
});

describe("assetUrl", () => {
  it("makes a root-relative URL with one leading slash", () => {
    expect(assetUrl("images/p01.jpg")).toBe("/api/books/hanukkah/images/p01.jpg");
    expect(assetUrl("/images/p01.jpg")).toBe("/api/books/hanukkah/images/p01.jpg");
  });
});

describe("referenceUrl", () => {
  it("links Bible verses to the chosen version", () => {
    expect(referenceUrl("John 10:22-23")).toBe("https://www.bible.com/bible/314/JHN.10.22-23.TLV");
    expect(referenceUrl("Psalm 122")).toBe("https://www.bible.com/bible/314/PSA.122.TLV");
    expect(referenceUrl("Daniel 8:9", { bible: { id: 1, abbr: "KJV" } })).toBe(
      "https://www.bible.com/bible/1/DAN.8.9.KJV",
    );
  });

  it("links Maccabees to a version with the Apocrypha, en dash ranges included", () => {
    expect(referenceUrl("1 Maccabees 4:36–40")).toBe("https://www.bible.com/bible/3523/1MA.4.36-40.NRSVUE");
  });

  it("opens the whole chapter for ranges across chapters and verse lists", () => {
    expect(referenceUrl("1 Maccabees 3:38-4:25")).toBe("https://www.bible.com/bible/3523/1MA.3.NRSVUE");
    expect(referenceUrl("2 Maccabees 6:3, 15")).toBe("https://www.bible.com/bible/3523/2MA.6.NRSVUE");
  });

  it("links Talmud references to Sefaria", () => {
    expect(referenceUrl("b. Shabbat 21b")).toBe("https://www.sefaria.org/Shabbat.21b");
  });

  it("returns null when no link can be made", () => {
    expect(referenceUrl("Josephus, Antiquities 12")).toBeNull();
    expect(referenceUrl("nonsense")).toBeNull();
  });
});

describe("catalog books", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves book-relative files against the book's base", () => {
    expect(bookAssetUrl("images/p01.jpg", "/api/books/sample/")).toBe("/api/books/sample/images/p01.jpg");
    expect(bookAssetUrl("/coloring/p01.png", "/api/books/sample/")).toBe("/api/books/sample/coloring/p01.png");
  });

  it("loadBook fetches the book's file and routes its pictures; the default book is unchanged", async () => {
    const sample = JSON.parse(readFileSync(join(__dirname, "../fixtures/books/sample/book.json"), "utf8"));
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      return new Response(JSON.stringify(sample), { status: 200 });
    });
    const loaded = await loadBook(null, null, "sample");
    expect(fetched).toEqual(["/api/books/sample/book.json"]);
    expect(loaded.files).toContain("/api/books/sample/images/p01.jpg");
    expect(assetUrl("images/p01.jpg")).toBe("/api/books/sample/images/p01.jpg");
    await loadBook(null, null, "hanukkah");
    expect(fetched[1]).toBe("/api/books/hanukkah/book.json");
    expect(assetUrl("images/p01.jpg")).toBe("/api/books/hanukkah/images/p01.jpg");
  });

  it("an order or share wins over a book id", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      return new Response(JSON.stringify({ pages: [], glossary: [] }), { status: 200 });
    });
    await loadBook("levi-2026", null, "sample");
    expect(fetched[0]).toBe("/orders/levi-2026/book.json");
    // pictures the order book does not own come from the pool of its base book (Hanukkah when it names none)
    expect(assetUrl("images/p01.jpg")).toBe("/api/books/hanukkah/images/p01.jpg");
  });

  it("an order or share book takes its base pictures from personalization.baseBook", async () => {
    const T = "aB3_-".repeat(7) + "xyz";
    const body = { pages: [{ number: 0, image: { file: "images/p00.jpg" } }], personalization: { baseBook: "sample" } };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));
    const order = await loadBook("levi-2026");
    expect(order.files).toContain("/api/books/sample/images/p00.jpg");
    const shared = await loadBook(null, T);
    expect(shared.files).toContain("/api/books/sample/images/p00.jpg");
    body.personalization.baseBook = "../x";
    expect((await loadBook("levi-2026")).files).toContain("/api/books/hanukkah/images/p00.jpg");
  });

  it("a stored book whose API keeps failing for two minutes ends with that status", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", async () => new Response("", { status: 502 }));
      const seen = loadBook(null, null, "sample").catch((e) => e);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await seen).toMatchObject({ name: "BookLoadError", status: 502 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a missing or non-JSON catalog book fails with status 404", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 200 }));
    await expect(loadBook(null, null, "nope")).rejects.toMatchObject({ status: 404 });
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    await expect(loadBook(null, null, "nope")).rejects.toMatchObject({ status: 404 });
  });

  it("valid JSON that is not a book fails with status 404 for a catalog book", async () => {
    for (const body of ["{}", "null", "[]", '{"pages":"x"}']) {
      vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));
      await expect(loadBook(null, null, "nope"), body).rejects.toMatchObject({ name: "BookLoadError", status: 404 });
    }
  });

  it("keeps a separate reading position and offline marker per book", () => {
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    });
    expect(catalogKey("hanukkah")).toBeNull();
    expect(pageKey(catalogKey("sample"))).toContain("sample");
    store.setPage(3, catalogKey("sample"));
    store.setPage(5, catalogKey("other"));
    expect(store.getPage(catalogKey("sample"))).toBe(3);
    expect(store.getPage(catalogKey("other"))).toBe(5);
    expect(store.getPage(null)).toBeNull();
    store.setSavedVersion("1.0.0", "sample");
    expect(store.getSavedVersion("sample")).toBe("1.0.0");
    expect(store.getSavedVersion()).toBeNull();
    store.setSavedVersion("2.0.0");
    expect(mem.has("maccabees.offlineSaved")).toBe(true);
  });
});
