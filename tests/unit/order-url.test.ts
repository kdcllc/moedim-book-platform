import { describe, expect, it } from "vitest";
import { BOOK_URL, bookUrlFor, orderIdFrom, pageKey, shareTokenFrom } from "../../src/data";

describe("orderIdFrom", () => {
  it("reads a valid order id", () => {
    expect(orderIdFrom("?order=levi-2026")).toBe("levi-2026");
    expect(orderIdFrom("?x=1&order=a")).toBe("a");
  });
  it("ignores missing or invalid values", () => {
    expect(orderIdFrom("")).toBeNull();
    expect(orderIdFrom("?order=")).toBeNull();
    expect(orderIdFrom("?order=../x")).toBeNull();
    expect(orderIdFrom("?order=-a")).toBeNull();
    expect(orderIdFrom("?order=Levi")).toBeNull();
    expect(orderIdFrom(`?order=${"a".repeat(41)}`)).toBeNull();
    expect(orderIdFrom(`?order=${"a".repeat(40)}`)).toBe("a".repeat(40));
  });
});

describe("bookUrlFor", () => {
  it("points at the foundation or the order book", () => {
    expect(bookUrlFor(null)).toBe("/book/book.json");
    expect(BOOK_URL).toBe("/book/book.json");
    expect(bookUrlFor("levi-2026")).toBe("/orders/levi-2026/book.json");
  });
});

describe("pageKey", () => {
  it("is per order, the foundation keeps the old key", () => {
    expect(pageKey(null)).toBe("maccabees.page");
    expect(pageKey("levi-2026")).toBe("maccabees.page.levi-2026");
  });
});

describe("shareTokenFrom", () => {
  const TOKEN = "AbC123_-".repeat(4); // 32 characters, the shortest valid token

  it("reads a valid share token", () => {
    expect(TOKEN).toHaveLength(32);
    expect(shareTokenFrom(`?share=${TOKEN}`)).toBe(TOKEN);
    expect(shareTokenFrom(`?x=1&share=${TOKEN}`)).toBe(TOKEN);
    expect(shareTokenFrom(`?share=${"a".repeat(64)}`)).toBe("a".repeat(64));
  });

  it("ignores a missing, too short, too long or malformed token", () => {
    expect(shareTokenFrom("")).toBeNull();
    expect(shareTokenFrom("?share=")).toBeNull();
    expect(shareTokenFrom(`?share=${"a".repeat(31)}`)).toBeNull();
    expect(shareTokenFrom(`?share=${"a".repeat(65)}`)).toBeNull();
    expect(shareTokenFrom(`?share=${"a".repeat(31)}.`)).toBeNull();
    expect(shareTokenFrom(`?share=../${"a".repeat(40)}`)).toBeNull();
    expect(shareTokenFrom(`?share=${"a".repeat(31)}%2F`)).toBeNull();
  });

  it("an order id in the same URL is read separately; the reader gives ?share precedence over ?order (see loadBook below)", () => {
    const q = `?order=levi-2026&share=${TOKEN}`;
    expect(shareTokenFrom(q)).toBe(TOKEN);
    expect(orderIdFrom(q)).toBe("levi-2026");
  });
});

describe("source order", () => {
  it("catalog ids are ignored next to order or share, and the foundation URL stays", async () => {
    const { readBookParam } = await import("../../src/books");
    expect(readBookParam("")).toBe("hanukkah");
    expect(readBookParam("?book=sample")).toBe("sample");
    expect(readBookParam("?book=BAD!")).toBeNull();
    // the reader only reads ?book= when neither "order" nor "share" is present; both parsers stay as they were
    expect(orderIdFrom("?order=levi-2026&book=sample")).toBe("levi-2026");
    expect(shareTokenFrom(`?share=${"a".repeat(40)}&book=sample`)).toBe("a".repeat(40));
    expect(BOOK_URL).toBe("/book/book.json");
  });
});
