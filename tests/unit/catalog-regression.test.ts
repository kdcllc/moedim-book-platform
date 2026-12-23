// Pins that Hanukkah's paths, URLs, cache name and validator output did not change when the catalog arrived.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bookUrls, contentCacheName } from "../../src/books";

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/book-paths.mjs")) as {
  bookPaths: (root: string, id?: string) => Record<string, string>;
  listBooks: (root: string) => string[];
  builtInCatalogEntry: (root: string) => Record<string, unknown>;
};
const { bookPaths, listBooks, builtInCatalogEntry } = mod;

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

describe("this repository holds only Hanukkah", () => {
  it("listBooks is ['hanukkah']", () => {
    expect(listBooks(root)).toEqual(["hanukkah"]);
  });

  it("public/books/ holds no book", () => {
    const dir = join(root, "public", "books");
    const names = existsSync(dir) ? readdirSync(dir) : [];
    expect(names).toEqual([]);
  });

  it("npm run validate output has no [<id>] book prefix", () => {
    const r = spawnSync(process.execPath, ["scripts/validate-book.mjs", "public"], { cwd: root, encoding: "utf8" });
    expect(r.status).toBe(0);
    const out = `${r.stdout}${r.stderr}`;
    expect(out).toMatch(/OK/);
    expect(out).not.toMatch(/^\s*\[[a-z0-9-]+\] /m);
  });
});

describe("built-in catalog entry", () => {
  it("is Hanukkah, published, static, served from /book/book.json", () => {
    const e = builtInCatalogEntry(root);
    expect(e).toMatchObject({
      id: "hanukkah",
      status: "published",
      sortOrder: 0,
      personalizable: true,
      bundle: { kind: "static", bookUrl: "/book/book.json" },
    });
    const book = JSON.parse(readFileSync(join(root, "public", "book", "book.json"), "utf8"));
    expect(e.title).toBe(book.title);
    expect(e.version).toBe(book.version);
  });

  it("local API and hosted API share one implementation, so their entries are deep-equal", () => {
    const server = readFileSync(join(root, "scripts", "create-api", "server.mjs"), "utf8");
    const hosted = readFileSync(join(root, "api", "src", "pipeline.ts"), "utf8");
    expect(server).toMatch(/import \{[^}]*builtInCatalogEntry[^}]*\} from "\.\.\/book-paths\.mjs"/);
    // the hosted pipeline no longer exports the built-in entry (Hanukkah is stored); it still shares book-paths.mjs
    expect(hosted).not.toMatch(/builtInCatalogEntry/);
    expect(hosted).toMatch(/export \{[^}]*bookPaths[^}]*\} from "\.\.\/\.\.\/scripts\/book-paths\.mjs"/);
    const book = JSON.parse(readFileSync(join(root, "public", "book", "book.json"), "utf8"));
    const expected = {
      id: "hanukkah",
      title: book.title,
      ...(book.subtitle ? { subtitle: book.subtitle } : {}),
      language: book.language,
      version: book.version,
      status: "published",
      sortOrder: 0,
      personalizable: true,
      bundle: { kind: "static", bookUrl: "/book/book.json" },
      coverImage: `/${book.pages[0].image.file}`,
      updatedAt: "1970-01-01T00:00:00.000Z",
    };
    expect(builtInCatalogEntry(root)).toEqual(expected);
  });
});
