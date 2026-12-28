// Node-side book resolver: where each catalog book's files live. Hanukkah keeps its original paths; the folders are
// git-ignored and filled by `npm run book:pull`.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/** The picture folders of a book in the shape reader-copies.mjs expects. Hanukkah (the default) keeps its original folders. */
export function artPaths(repoRoot, bookId = DEFAULT_BOOK_ID) {
  const b = bookPaths(repoRoot, bookId);
  return {
    imagesDir: b.imagesDir,
    coloringDir: b.coloringDir,
    masterImagesDir: b.artImagesDir,
    masterColoringDir: b.artColoringDir,
    readerCopiesFile: b.readerCopiesFile,
    workDir: b.artDir,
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

/**
 * The book file of a book for the local wizard: the pulled one, else (Hanukkah only) the small test copy in
 * tests/fixtures/books/hanukkah, so the wizard works on a fresh clone with nothing pulled.
 */
export function localBookFile(repoRoot, id = DEFAULT_BOOK_ID) {
  const file = bookPaths(repoRoot, id).bookFile;
  if (id !== DEFAULT_BOOK_ID || existsSync(file)) return file;
  const here = dirname(fileURLToPath(import.meta.url));
  const fixture = join(here, "..", "tests", "fixtures", "books", "hanukkah", "book.json");
  return existsSync(fixture) ? fixture : file;
}
