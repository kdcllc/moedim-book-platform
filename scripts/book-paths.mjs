// Node-side book resolver: where each catalog book's files live. Hanukkah keeps its original paths.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_BOOK_ID = "hanukkah";
export const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function checkBookId(id) {
  if (typeof id !== "string" || !BOOK_ID.test(id)) throw new Error(`bad book id: ${id}`);
  return id;
}

export function bookPaths(repoRoot, id = DEFAULT_BOOK_ID) {
  checkBookId(id);
  if (id === DEFAULT_BOOK_ID) {
    const publicDir = join(repoRoot, "public");
    const artDir = join(repoRoot, "art");
    return {
      id,
      publicDir,
      bookFile: join(publicDir, "book", "book.json"),
      imagesDir: join(publicDir, "images"),
      coloringDir: join(publicDir, "coloring"),
      artDir,
      artImagesDir: join(artDir, "images"),
      artColoringDir: join(artDir, "coloring"),
      readerCopiesFile: join(artDir, "reader-copies.json"),
      storyDir: join(repoRoot, "story"),
      pdfFile: join(repoRoot, "pdf", "foundation.pdf"),
    };
  }
  const publicDir = join(repoRoot, "public", "books", id);
  const artDir = join(repoRoot, "art", "books", id);
  return {
    id,
    publicDir,
    bookFile: join(publicDir, "book.json"),
    imagesDir: join(publicDir, "images"),
    coloringDir: join(publicDir, "coloring"),
    artDir,
    artImagesDir: join(artDir, "images"),
    artColoringDir: join(artDir, "coloring"),
    readerCopiesFile: join(artDir, "reader-copies.json"),
    storyDir: join(repoRoot, "story", "books", id),
    pdfFile: join(repoRoot, "pdf", `${id}.pdf`),
  };
}

export function listBooks(repoRoot) {
  const dir = join(repoRoot, "public", "books");
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && BOOK_ID.test(d.name) && existsSync(join(dir, d.name, "book.json")))
      .map((d) => d.name)
      .filter((n) => n !== DEFAULT_BOOK_ID)
      .sort();
  } catch {
    names = [];
  }
  return [DEFAULT_BOOK_ID, ...names];
}

/** A book argument: an id, or (the old form) a path ending in `.json`. */
export function parseBookArg(value) {
  if (typeof value === "string" && value.endsWith(".json")) return { path: value };
  return { id: checkBookId(value) };
}

export function builtInCatalogEntry(repoRoot) {
  const entry = {
    id: DEFAULT_BOOK_ID,
    title: "The Story of Hanukkah",
    language: "en",
    version: "0.0.0",
    status: "published",
    sortOrder: 0,
    personalizable: true,
    bundle: { kind: "static", bookUrl: "/book/book.json" },
    updatedAt: "1970-01-01T00:00:00.000Z",
  };
  try {
    const book = JSON.parse(readFileSync(bookPaths(repoRoot).bookFile, "utf8"));
    if (typeof book.title === "string") entry.title = book.title;
    if (typeof book.subtitle === "string") entry.subtitle = book.subtitle;
    entry.language = typeof book.language === "string" ? book.language : "en";
    if (typeof book.version === "string") entry.version = book.version;
    const cover = book.pages?.[0]?.image?.file;
    if (typeof cover === "string" && cover) entry.coverImage = `/${cover}`;
  } catch {
    // unreadable: keep the defaults
  }
  return entry;
}
