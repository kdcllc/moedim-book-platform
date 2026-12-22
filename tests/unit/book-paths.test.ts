import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BOOK_ID, DEFAULT_BOOK_ID } from "../../src/create/api-types";

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/book-paths.mjs")) as Record<"DEFAULT_BOOK_ID", string> &
  Record<"BOOK_ID", RegExp> & {
    checkBookId: (id: string) => string;
    bookPaths: (root: string, id?: string) => Record<string, string>;
    listBooks: (root: string) => string[];
    parseBookArg: (v: string) => { id: string } | { path: string };
    builtInCatalogEntry: (root: string) => {
      version: string;
      language: string;
      subtitle?: string;
      coverImage?: string;
      [k: string]: unknown;
    };
  };
const { bookPaths, listBooks, checkBookId, parseBookArg, builtInCatalogEntry } = mod;

const root = resolve(__dirname, "../..");
const temps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "bookpaths-"));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("constants and checkBookId", () => {
  it("match the contract", () => {
    expect(mod.DEFAULT_BOOK_ID).toBe(DEFAULT_BOOK_ID);
    expect(mod.BOOK_ID.source).toBe(BOOK_ID.source);
  });
  it("returns a valid id and throws otherwise", () => {
    expect(checkBookId("sample")).toBe("sample");
    expect(() => checkBookId("../x")).toThrow("bad book id: ../x");
    expect(() => checkBookId("")).toThrow("bad book id: ");
  });
});

describe("bookPaths", () => {
  it("resolves Hanukkah's original paths by default", () => {
    const p = bookPaths("/r");
    expect(p).toEqual({
      id: "hanukkah",
      publicDir: "/r/public",
      bookFile: "/r/public/book/book.json",
      imagesDir: "/r/public/images",
      coloringDir: "/r/public/coloring",
      artDir: "/r/art",
      artImagesDir: "/r/art/images",
      artColoringDir: "/r/art/coloring",
      readerCopiesFile: "/r/art/reader-copies.json",
      storyDir: "/r/story",
      pdfFile: "/r/pdf/foundation.pdf",
    });
    expect(bookPaths("/r", "hanukkah")).toEqual(p);
  });
  it("resolves another book under books/", () => {
    expect(bookPaths("/r", "sample")).toEqual({
      id: "sample",
      publicDir: "/r/public/books/sample",
      bookFile: "/r/public/books/sample/book.json",
      imagesDir: "/r/public/books/sample/images",
      coloringDir: "/r/public/books/sample/coloring",
      artDir: "/r/art/books/sample",
      artImagesDir: "/r/art/books/sample/images",
      artColoringDir: "/r/art/books/sample/coloring",
      readerCopiesFile: "/r/art/books/sample/reader-copies.json",
      storyDir: "/r/story/books/sample",
      pdfFile: "/r/pdf/sample.pdf",
    });
  });
  it("throws on an invalid id", () => {
    expect(() => bookPaths("/r", "Bad/id")).toThrow("bad book id: Bad/id");
  });
});

describe("listBooks", () => {
  it("gives only hanukkah when public/books is missing", () => {
    expect(listBooks(tmp())).toEqual(["hanukkah"]);
  });
  it("lists sorted valid folders with a book.json and skips the rest", () => {
    const d = tmp();
    const mk = (name: string, withBook: boolean) => {
      mkdirSync(join(d, "public", "books", name), { recursive: true });
      if (withBook) writeFileSync(join(d, "public", "books", name, "book.json"), "{}");
    };
    mk("zeta", true);
    mk("alpha", true);
    mk("nobook", false);
    mk("Bad_Name", true);
    writeFileSync(join(d, "public", "books", "file.txt"), "x");
    expect(listBooks(d)).toEqual(["hanukkah", "alpha", "zeta"]);
  });
});

describe("listBooks and the default id", () => {
  it("skips a public/books/hanukkah folder", () => {
    const d = tmp();
    mkdirSync(join(d, "public", "books", "hanukkah"), { recursive: true });
    writeFileSync(join(d, "public", "books", "hanukkah", "book.json"), "{}");
    expect(listBooks(d)).toEqual(["hanukkah"]);
  });
});

describe("parseBookArg", () => {
  it("parses ids and the old path form, and throws otherwise", () => {
    expect(parseBookArg("sample")).toEqual({ id: "sample" });
    expect(parseBookArg("public/book/book.json")).toEqual({ path: "public/book/book.json" });
    expect(() => parseBookArg("Bad Id")).toThrow("bad book id: Bad Id");
  });
});

describe("builtInCatalogEntry", () => {
  it("reads this repo's book.json", () => {
    const e = builtInCatalogEntry(root);
    expect(e).toMatchObject({
      id: "hanukkah",
      title: "The Story of Hanukkah",
      status: "published",
      sortOrder: 0,
      personalizable: true,
      bundle: { kind: "static", bookUrl: "/book/book.json" },
      updatedAt: "1970-01-01T00:00:00.000Z",
    });
    expect(e.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(e.version).not.toBe("0.0.0");
    expect(e.language).toBe("en");
    expect(typeof e.subtitle).toBe("string");
    expect(e.coverImage).toBe("/images/p00.jpg");
  });
  it("falls back when the file is missing", () => {
    const e = builtInCatalogEntry(tmp());
    expect(e).toEqual({
      id: "hanukkah",
      title: "The Story of Hanukkah",
      language: "en",
      version: "0.0.0",
      status: "published",
      sortOrder: 0,
      personalizable: true,
      bundle: { kind: "static", bookUrl: "/book/book.json" },
      updatedAt: "1970-01-01T00:00:00.000Z",
    });
    expect("subtitle" in e).toBe(false);
    expect("coverImage" in e).toBe(false);
  });
});
