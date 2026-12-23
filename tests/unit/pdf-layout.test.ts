import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const layout = (await import("../../scripts/pdf/layout.mjs")) as Record<string, any>;
const { planPages, pageHtml, GLOSSARY_PAGE_BUDGET, escapeHtml } = layout;

const book = JSON.parse(readFileSync("tests/fixtures/books/hanukkah/book.json", "utf8"));
const orderBook = (personalization: any) => ({ ...structuredClone(book), personalization });
const kinds = (pages: any[]) => pages.map((p) => p.kind);

describe("planPages", () => {
  it("lays out the foundation book: cover, blank, title page, spreads, glossary, coloring, padding", () => {
    const pages = planPages(book);
    const k = kinds(pages);
    expect(k.slice(0, 3)).toEqual(["cover", "blank", "title"]);
    const story = book.pages.filter((p: any) => p.number >= 1).length;
    expect(story).toBeGreaterThan(0);
    expect(
      k
        .slice(3, 3 + 2 * story)
        .filter((_, i) => i % 2 === 0)
        .every((x) => x === "picture"),
    ).toBe(true);
    expect(
      k
        .slice(3, 3 + 2 * story)
        .filter((_, i) => i % 2 === 1)
        .every((x) => x === "text"),
    ).toBe(true);
    expect(k.indexOf("glossary")).toBe(3 + 2 * story);
    expect(pages[2].version).toBe(book.version);
    expect(pages.length % 4).toBe(0);
    expect(pages[0].picture.file).toBe(book.pages[0].image.file);
  });

  it("puts the dedication on page 3 only when the order has one", () => {
    const withD = planPages(orderBook({ titleLine: "For the Cohens", dedication: "To Savta" }));
    expect(kinds(withD).slice(0, 3)).toEqual(["cover", "blank", "dedication"]);
    expect(withD[0].titleLine).toBe("For the Cohens");
    expect(withD[2]).toMatchObject({ heading: "Dedication", text: "To Savta" });
    const without = planPages(orderBook({ titleLine: "For the Cohens" }));
    expect(kinds(without)[2]).toBe("title");
    expect(kinds(planPages(orderBook({ dedication: "   " })))[2]).toBe("title");
  });

  it("puts every picture on an even PDF page and its text on the next odd page with the page number as folio", () => {
    const pages = planPages(book);
    pages.forEach((p: any, i: number) => {
      if (p.kind === "picture") {
        expect((i + 1) % 2).toBe(0);
        const next = pages[i + 1];
        expect(next.kind).toBe("text");
        expect(next.number).toBe(p.number);
        expect(next.folio).toBe(p.number);
      }
      if (p.kind === "text") expect((i + 1) % 2).toBe(1);
    });
    expect(pages.filter((p: any) => p.kind === "text").map((p: any) => p.folio)).toEqual(
      book.pages.filter((p: any) => p.number >= 1).map((p: any) => p.number),
    );
  });

  it("carries questions, references and titles on the text page", () => {
    const withQ = book.pages.find((p: any) => p.questions?.length);
    const t = planPages(book).find((p: any) => p.kind === "text" && p.number === withQ.number);
    expect(t.questions).toEqual(withQ.questions);
    expect(t.title).toBe(withQ.title);
    const html = pageHtml(t, 5);
    expect(html).toContain('<ol class="questions">');
    expect(html.match(/<li>/g)).toHaveLength(withQ.questions.length);
    const off = planPages({ ...book, showPageTitles: false }).find((p: any) => p.kind === "text");
    expect(off.title).toBe("");
    const refs = planPages({
      ...book,
      pages: [book.pages[0], { ...book.pages[1], references: ["Genesis 1", "Psalm 2"] }],
    }).find((p: any) => p.kind === "text");
    expect(refs.references).toBe("Genesis 1; Psalm 2");
  });

  it("lists every glossary entry in order within the budget, never splitting one", () => {
    const pages = planPages(book).filter((p: any) => p.kind === "glossary");
    expect(pages[0].heading).toBe("Glossary");
    expect(pages.flatMap((p: any) => p.entries.map((e: any) => e.term))).toEqual(book.glossary.map((g: any) => g.term));
    pages.forEach((p: any, i: number) => {
      const cost = p.entries.reduce(
        (s: number, e: any) => s + e.term.length + e.definition.length + 40,
        i === 0 ? 200 : 0,
      );
      expect(cost).toBeLessThanOrEqual(GLOSSARY_PAGE_BUDGET);
    });
    expect(pages.length).toBeGreaterThan(1);
  });

  it("has coloring pages for exactly the pages that have a coloring file", () => {
    const col = planPages(book).filter((p: any) => p.kind === "coloring");
    const expected = book.pages.filter((p: any) => p.number >= 1 && p.coloring?.file).map((p: any) => p.number);
    expect(col.map((p: any) => p.number)).toEqual(expected);
    expect(col[0].caption).toBe(`Page ${col[0].number} · ${col[0].title}`);
    const fewer = structuredClone(book);
    delete fewer.pages[3].coloring;
    expect(planPages(fewer).filter((p: any) => p.kind === "coloring")).toHaveLength(expected.length - 1);
  });

  it("pads to a multiple of 4 whatever the size", () => {
    for (let n = 1; n <= 5; n++) {
      const b = { ...structuredClone(book), pages: book.pages.slice(0, n + 1), glossary: [] };
      expect(planPages(b).length % 4).toBe(0);
    }
  });
});

describe("escaping", () => {
  it("escapes the family's title line and dedication", () => {
    const pages = planPages(orderBook({ titleLine: "<b>x</b>", dedication: '<b>x</b> & "y"' }));
    const html = pages.map((p: any, i: number) => pageHtml(p, i)).join("\n");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("&amp; &quot;y&quot;");
    expect(html).not.toContain("<b>x</b>");
    expect(escapeHtml("<&>'")).toBe("&lt;&amp;&gt;&#39;");
  });
});
