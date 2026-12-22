import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assetUrl } from "../../src/data";
import { referenceUrl } from "../../src/links";
import type { Book } from "../../src/types";

const book = JSON.parse(readFileSync(join(__dirname, "../../public/book/book.json"), "utf8")) as Book;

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
    expect(assetUrl("images/p01.jpg")).toBe("/images/p01.jpg");
    expect(assetUrl("/images/p01.jpg")).toBe("/images/p01.jpg");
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
