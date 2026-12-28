import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const ac = (await import("../../scripts/book-paths.mjs")) as {
  artPaths: (root: string, id?: string) => Record<string, string>;
};

describe("artPaths", () => {
  it("keeps Hanukkah's paths and the sample book's come from bookPaths", () => {
    expect(ac.artPaths("/r")).toEqual({
      imagesDir: "/r/public/images",
      coloringDir: "/r/public/coloring",
      masterImagesDir: "/r/art/images",
      masterColoringDir: "/r/art/coloring",
      readerCopiesFile: "/r/art/reader-copies.json",
      workDir: "/r/art",
    });
    expect(ac.artPaths("/r", "hanukkah")).toEqual(ac.artPaths("/r"));
    expect(ac.artPaths("/r", "sample")).toEqual({
      imagesDir: "/r/public/books/sample/images",
      coloringDir: "/r/public/books/sample/coloring",
      masterImagesDir: "/r/art/books/sample/images",
      masterColoringDir: "/r/art/books/sample/coloring",
      readerCopiesFile: "/r/art/books/sample/reader-copies.json",
      workDir: "/r/art/books/sample",
    });
  });
});
