import { describe, expect, it } from "vitest";
import { bookUrls, contentCacheName, isBookId, readBookParam } from "../../src/books";
import * as types from "../../src/create/api-types";

describe("catalog constants", () => {
  it("have the contract values", () => {
    expect(types.DEFAULT_BOOK_JSON).toBe("/book/book.json");
    expect(types.BOOKS_URL_PREFIX).toBe("/books/");
    expect([...types.CATALOG_STATUSES]).toEqual(["draft", "published", "hidden"]);
    expect(types.CATALOG_TITLE_MAX).toBe(120);
    expect(types.CATALOG_SUBTITLE_MAX).toBe(200);
    expect(types.CATALOG_AGES_MAX).toBe(40);
    expect(types.CATALOG_MAX_ENTRIES).toBe(200);
    expect(types.CATALOG_SORT_MAX).toBe(9999);
    expect(types.CATALOG_VERSION.test("1.2.3")).toBe(true);
    expect(types.CATALOG_VERSION.test("1.2")).toBe(false);
    expect(types.CATALOG_LANGUAGE.test("en")).toBe(true);
    expect(types.CATALOG_LANGUAGE.test("en-US")).toBe(true);
    expect(types.CATALOG_LANGUAGE.test("EN")).toBe(false);
  });
});

describe("isBookId", () => {
  it("accepts ids and rejects bad values", () => {
    expect(isBookId("hanukkah")).toBe(true);
    expect(isBookId("a")).toBe(true);
    expect(isBookId("x".repeat(40))).toBe(true);
    expect(isBookId("x".repeat(41))).toBe(false);
    expect(isBookId("-a")).toBe(false);
    expect(isBookId("A")).toBe(false);
    expect(isBookId("a/b")).toBe(false);
    expect(isBookId("")).toBe(false);
    expect(isBookId(5)).toBe(false);
    expect(isBookId(null)).toBe(false);
  });
});

describe("bookUrls", () => {
  it("keeps Hanukkah's original URLs", () => {
    expect(bookUrls("hanukkah")).toEqual({ id: "hanukkah", base: "/", bookJson: "/book/book.json" });
  });
  it("puts another book under /books/<id>/", () => {
    expect(bookUrls("sample")).toEqual({ id: "sample", base: "/books/sample/", bookJson: "/books/sample/book.json" });
  });
  it("throws on an invalid id", () => {
    expect(() => bookUrls("../x")).toThrow("bad book id: ../x");
  });
});

describe("contentCacheName", () => {
  it("names the caches", () => {
    expect(contentCacheName("hanukkah", "1.3.16")).toBe("maccabees-content-1.3.16");
    expect(contentCacheName("sample", "2.0.0")).toBe("book-sample-content-2.0.0");
  });
  it("throws on an invalid id", () => {
    expect(() => contentCacheName("Bad", "1.0.0")).toThrow("bad book id: Bad");
  });
});

describe("readBookParam", () => {
  it("defaults when absent or empty", () => {
    expect(readBookParam("")).toBe("hanukkah");
    expect(readBookParam("?order=x")).toBe("hanukkah");
    expect(readBookParam("?book=")).toBe("hanukkah");
  });
  it("returns a valid id", () => {
    expect(readBookParam("?book=sample")).toBe("sample");
  });
  it("returns null when present and invalid", () => {
    expect(readBookParam("?book=Bad")).toBeNull();
    expect(readBookParam("?book=a/b")).toBeNull();
  });
});
