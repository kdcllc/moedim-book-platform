// Pins that Hanukkah's paths, URLs, cache name and validator output did not change when the catalog arrived.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bookUrls, contentCacheName } from "../../src/books";

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/book-paths.mjs")) as {
  bookPaths: (root: string, id?: string) => Record<string, string>;
  listBooks: (root: string) => string[];
  builtInCatalogEntry?: unknown;
};
const { bookPaths, listBooks } = mod;
const FIXTURE = join(process.cwd(), "tests", "fixtures", "books", "hanukkah");

const root = process.cwd();

describe("Hanukkah keeps its original layout", () => {
  it("bookPaths(root, 'hanukkah') equals the pre-catalog paths", () => {
    expect(bookPaths(root, "hanukkah")).toEqual({
      id: "hanukkah",
      publicDir: join(root, "public"),
      bookFile: join(root, "public", "book", "book.json"),
      imagesDir: join(root, "public", "images"),
      coloringDir: join(root, "public", "coloring"),
      artDir: join(root, "art"),
      artImagesDir: join(root, "art", "images"),
      artColoringDir: join(root, "art", "coloring"),
      readerCopiesFile: join(root, "art", "reader-copies.json"),
      storyDir: join(root, "story"),
      pdfFile: join(root, "pdf", "foundation.pdf"),
    });
  });

  it("bookPaths with no id defaults to hanukkah", () => {
    expect(bookPaths(root)).toEqual(bookPaths(root, "hanukkah"));
  });

  it("bookUrls('hanukkah') is served from /api/books/hanukkah/ like every book", () => {
    expect(bookUrls("hanukkah")).toEqual({
      id: "hanukkah",
      base: "/api/books/hanukkah/",
      bookJson: "/api/books/hanukkah/book.json",
    });
  });

  it("another book is served under /api/books/<id>/ (same shape)", () => {
    expect(bookUrls("sample").bookJson).toBe("/api/books/sample/book.json");
  });

  it("contentCacheName(id) is book-<id>-content, with no app version, and public/sw.js builds the same name", () => {
    expect(contentCacheName("hanukkah")).toBe("book-hanukkah-content");
    expect(contentCacheName("sample")).toBe("book-sample-content");
    const sw = readFileSync(join(root, "public", "sw.js"), "utf8");
    expect(sw).toMatch(/const bookCache = id => `book-\$\{id\}-content`/);
    expect(sw).toMatch(/const CONTENT_CACHE = `maccabees-content-\$\{VERSION\}`/);
  });
});

describe("this repository holds no book", () => {
  it("listBooks lists only the default id, whatever is pulled", () => {
    expect(listBooks(root)).toEqual(["hanukkah"]);
  });

  it("the book folders are git-ignored, so a pulled book is never committed", () => {
    const paths = [
      "public/book/book.json",
      "public/books/x/book.json",
      "public/images/p00.jpg",
      "public/coloring/p01.png",
      "art/images/p00.jpg",
      "art/books/x/images/p00.jpg",
    ];
    const r = spawnSync("git", ["check-ignore", "--no-index", ...paths], { cwd: root, encoding: "utf8" });
    expect(r.stdout.split("\n").filter(Boolean)).toEqual(paths);
  });

  it("the test copy of Hanukkah passes validate-book with no [<id>] book prefix", () => {
    const tmp = mkdtempSync(join(tmpdir(), "hk-validate-"));
    try {
      mkdirSync(join(tmp, "public", "book"), { recursive: true });
      cpSync(join(FIXTURE, "book.json"), join(tmp, "public", "book", "book.json"));
      cpSync(join(FIXTURE, "images"), join(tmp, "public", "images"), { recursive: true });
      cpSync(join(FIXTURE, "coloring"), join(tmp, "public", "coloring"), { recursive: true });
      const r = spawnSync(process.execPath, [join(root, "scripts", "validate-book.mjs"), join(tmp, "public")], {
        cwd: root,
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      const out = `${r.stdout}${r.stderr}`;
      expect(out).toMatch(/OK/);
      expect(out).not.toMatch(/^\s*\[[a-z0-9-]+\] /m);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("no built-in catalog entry", () => {
  it("book-paths.mjs and the local API no longer build a Hanukkah entry", () => {
    expect(mod.builtInCatalogEntry).toBeUndefined();
    const server = readFileSync(join(root, "scripts", "create-api", "server.mjs"), "utf8");
    const hosted = readFileSync(join(root, "api", "src", "pipeline.ts"), "utf8");
    expect(server).not.toMatch(/builtInCatalogEntry/);
    expect(hosted).not.toMatch(/builtInCatalogEntry/);
    expect(hosted).toMatch(/export \{[^}]*bookPaths[^}]*\} from "\.\.\/\.\.\/scripts\/book-paths\.mjs"/);
  });
});
