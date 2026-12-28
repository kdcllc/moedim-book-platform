import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookUrls,
  contentCacheName,
  coverUrl,
  fetchRetrying,
  firstPublished,
  GIVE_UP_MS,
  isBookId,
  LoadGaveUp,
  namesBook,
  RETRY_MS,
  readBookParam,
  TRY_TIMEOUT_MS,
  WAKING_AFTER_MS,
} from "../../src/books";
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
  it("builds every address from the id, Hanukkah included, under /api/books/<id>/", () => {
    expect(bookUrls("hanukkah")).toEqual({
      id: "hanukkah",
      base: "/api/books/hanukkah/",
      bookJson: "/api/books/hanukkah/book.json",
    });
    expect(bookUrls("sample")).toEqual({
      id: "sample",
      base: "/api/books/sample/",
      bookJson: "/api/books/sample/book.json",
    });
  });
  it("throws on an invalid id", () => {
    expect(() => bookUrls("../x")).toThrow("bad book id: ../x");
  });
});

describe("contentCacheName", () => {
  it("names one cache per book, with no app version in it", () => {
    expect(contentCacheName("hanukkah")).toBe("book-hanukkah-content");
    expect(contentCacheName("sample")).toBe("book-sample-content");
  });
  it("throws on an invalid id", () => {
    expect(() => contentCacheName("Bad")).toThrow("bad book id: Bad");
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

describe("coverUrl", () => {
  it("is made from the book id and the picture name, whatever path the record still holds", () => {
    expect(coverUrl("hanukkah", "/images/p00.jpg")).toBe("/api/books/hanukkah/images/p00.jpg");
    expect(coverUrl("sample", "/books/sample/images/p01-85499b.jpg")).toBe("/api/books/sample/images/p01-85499b.jpg");
    expect(coverUrl("sample", "/api/books/sample/images/p00-1a2b3c4d.png")).toBe(
      "/api/books/sample/images/p00-1a2b3c4d.png",
    );
  });
  it("is null without a usable name", () => {
    expect(coverUrl("sample", undefined)).toBeNull();
    expect(coverUrl("sample", "/images/P00.jpg")).toBeNull();
    expect(coverUrl("sample", "/images/p00.gif")).toBeNull();
    expect(coverUrl("Bad", "/images/p00.jpg")).toBeNull();
  });
});

describe("fetchRetrying", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a first 500 is tried again 5 s later, with no click", async () => {
    const calls: number[] = [];
    vi.stubGlobal("fetch", async () => {
      calls.push(Date.now());
      return new Response("x", { status: calls.length === 1 ? 500 : 200 });
    });
    const states: string[] = [];
    const p = fetchRetrying("/x", undefined, (s) => states.push(s));
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    const res = await p;
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect((calls[1] ?? 0) - (calls[0] ?? 0)).toBe(RETRY_MS);
    expect(states).toEqual(["loading", "waking"]);
  });

  it("retries a network error and a 429 too", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      if (n === 1) throw new TypeError("network");
      return new Response("x", { status: n === 2 ? 429 : 200 });
    });
    const p = fetchRetrying("/x");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect((await p).status).toBe(200);
    expect(n).toBe(3);
  });

  it("a 404 (or 401) is returned at once and never retried", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      return new Response("", { status: 404 });
    });
    expect((await fetchRetrying("/x")).status).toBe(404);
    expect(n).toBe(1);
  });

  it("says it is waking after 4 s of waiting, before any failure", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    const states: string[] = [];
    void fetchRetrying("/x", undefined, (s) => states.push(s));
    await vi.advanceTimersByTimeAsync(WAKING_AFTER_MS - 1);
    expect(states).toEqual(["loading"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(states).toEqual(["loading", "waking"]);
  });

  it("gives up after two minutes of failures, naming the last status", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      return new Response("", { status: 503 });
    });
    const p = fetchRetrying("/x");
    const seen = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    const err = await seen;
    expect(err).toBeInstanceOf(LoadGaveUp);
    expect(err.status).toBe(503);
    expect(n).toBe(GIVE_UP_MS / RETRY_MS);
  });

  it("cuts off a request that never answers after about 20 s and tries again like after a 5xx", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    vi.stubGlobal("fetch", (_u: string, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      if (seen.length < 3) return new Promise(() => undefined); // hangs, ignores the signal
      return Promise.resolve(new Response("x", { status: 200 }));
    });
    const p = fetchRetrying("/x");
    await vi.advanceTimersByTimeAsync(TRY_TIMEOUT_MS - 1);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // first try cut off
    expect(seen[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(RETRY_MS); // second try starts
    expect(seen).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(TRY_TIMEOUT_MS + RETRY_MS);
    expect((await p).status).toBe(200);
    expect(seen).toHaveLength(3); // answered at about 50 s: a cold start is ridden through
  });
});

describe("catalog default", () => {
  const entry = (id: string, sortOrder: number, title = id, status = "published") =>
    ({ id, title, sortOrder, status }) as never;
  it("takes the lowest sortOrder among published books, ties by title", () => {
    const books = [entry("c", 2), entry("b", 1, "Zed"), entry("a", 1, "Alef"), entry("d", 0, "d", "draft")];
    expect(firstPublished(books)?.id).toBe("a");
    expect(firstPublished([])).toBeUndefined();
  });
  it("breaks a tie on titles that differ only in letter case as the API orders them (code units)", () => {
    const books = [entry("lower", 1, "ruth"), entry("upper", 1, "Ruth")];
    expect(firstPublished(books)?.id).toBe("upper");
  });
  it("knows whether ?book= was given", () => {
    expect(namesBook("?book=sample")).toBe(true);
    expect(namesBook("?book=BAD!")).toBe(true);
    expect(namesBook("?book=")).toBe(false);
    expect(namesBook("")).toBe(false);
  });
});
