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
    localBookFile: (root: string, id?: string) => string;
  };
const { bookPaths, listBooks, checkBookId, parseBookArg, localBookFile } = mod;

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

describe("no built-in catalog entry", () => {
  it("book-paths.mjs no longer builds a Hanukkah entry", () => {
    expect((mod as Record<string, unknown>).builtInCatalogEntry).toBeUndefined();
  });
});

describe("localBookFile", () => {
  it("is the pulled file when it is there", () => {
    const d = tmp();
    mkdirSync(join(d, "public", "book"), { recursive: true });
    writeFileSync(join(d, "public", "book", "book.json"), "{}");
    expect(localBookFile(d)).toBe(join(d, "public", "book", "book.json"));
  });
  it("falls back to the test copy of Hanukkah when nothing is pulled", () => {
    expect(localBookFile(tmp())).toBe(join(root, "tests", "fixtures", "books", "hanukkah", "book.json"));
    expect(localBookFile(tmp(), "hanukkah")).toBe(join(root, "tests", "fixtures", "books", "hanukkah", "book.json"));
  });
  it("never falls back for another book", () => {
    const d = tmp();
    expect(localBookFile(d, "sample")).toBe(join(d, "public", "books", "sample", "book.json"));
  });
});
