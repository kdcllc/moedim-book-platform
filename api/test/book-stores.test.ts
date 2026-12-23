// The book project store and the `books` file area on the filesystem adapter.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { ConflictError, NotFoundError } from "../src/ports.js";
import { bookRecord, cleanTempRoots, enc, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const fresh = () => {
  const root = tempRoot();
  return { root, s: createFsStores(root) };
};

describe("fs book project store", () => {
  it("create assigns an etag, get returns the record, an unknown book is null", async () => {
    const { s } = fresh();
    const made = await s.books.create(bookRecord("purim"));
    expect(made.etag).toBeTruthy();
    expect(await s.books.get("purim")).toEqual(made);
    expect(await s.books.get("esther")).toBeNull();
  });

  it("a second create with the same id is a ConflictError", async () => {
    const { s } = fresh();
    await s.books.create(bookRecord("purim"));
    await expect(s.books.create(bookRecord("purim"))).rejects.toBeInstanceOf(ConflictError);
  });

  it("put with the current etag replaces; a stale or missing etag is a ConflictError; a gone book is NotFoundError", async () => {
    const { s } = fresh();
    const made = await s.books.create(bookRecord("purim"));
    const next = await s.books.put({ ...made, title: "Purim" });
    expect(next.title).toBe("Purim");
    expect(next.etag).not.toBe(made.etag);
    await expect(s.books.put({ ...made, title: "Stale" })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.books.put({ ...next, etag: undefined })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.books.put(bookRecord("esther", { etag: "x" }))).rejects.toBeInstanceOf(NotFoundError);
    expect((await s.books.get("purim"))?.title).toBe("Purim");
  });

  it("list returns every project; delete removes one and ignores a missing one", async () => {
    const { s } = fresh();
    await s.books.create(bookRecord("purim"));
    await s.books.create(bookRecord("esther"));
    expect((await s.books.list()).map((b) => b.id).sort()).toEqual(["esther", "purim"]);
    await s.books.delete("purim");
    await expect(s.books.delete("purim")).resolves.toBeUndefined();
    expect((await s.books.list()).map((b) => b.id)).toEqual(["esther"]);
  });

  it("a missing books folder lists as empty and never breaks the other stores", async () => {
    const { s } = fresh();
    expect(await s.books.list()).toEqual([]);
    expect(await s.books.get("purim")).toBeNull();
    expect(await s.catalog.list()).toBeNull();
    expect(await s.orders.listByOwner("alice")).toEqual([]);
    expect(await s.files.list("books", "purim")).toEqual([]);
  });

  it("refuses a bad id before any I/O, and skips stray files when listing", async () => {
    const { s, root } = fresh();
    await expect(s.books.get("../x")).rejects.toThrow("bad id");
    await expect(s.books.create(bookRecord("A B"))).rejects.toThrow("bad id");
    mkdirSync(path.join(root, "books"), { recursive: true });
    writeFileSync(path.join(root, "books", "notes.txt"), "x");
    writeFileSync(path.join(root, "books", "Bad Name.json"), "{}");
    expect(await s.books.list()).toEqual([]);
  });
});

describe("area books", () => {
  it("stores files under the book id and reads them back", async () => {
    const { s } = fresh();
    await s.files.put("books", "purim", "v/1.0.0/book.json", enc("{}"), "application/json");
    const got = await s.files.get("books", "purim", "v/1.0.0/book.json");
    expect(got?.file.contentType).toBe("application/json");
    expect((await s.files.list("books", "purim", "v/")).map((f) => f.path)).toEqual(["v/1.0.0/book.json"]);
  });

  it("deleteOrder with the same id keeps the books files and clears the order areas", async () => {
    const { s } = fresh();
    const id = "fam-aaaaaaaa";
    await s.files.put("books", id, "pool/images/p1.jpg", enc("pic"), "image/jpeg");
    await s.files.put("work", id, "state.json", enc("{}"), "application/json");
    await s.files.deleteOrder(id);
    expect(await s.files.get("work", id, "state.json")).toBeNull();
    const kept = await s.files.get("books", id, "pool/images/p1.jpg");
    expect(kept).not.toBeNull();
    expect(new TextDecoder().decode(kept?.bytes)).toBe("pic");
  });

  it("the fs cost ledger takes a 45-character book- id and refuses a 41-character plain id", async () => {
    const { s } = fresh();
    const id = `book-${"a".repeat(40)}`;
    await s.costs.add({ orderId: id, at: "t", kind: "claude", model: null, latencyMs: null, outcome: "ok", usd: 1 });
    expect(await s.costs.sumByOrders([id])).toBe(1);
    await expect(s.costs.listByOrder("a".repeat(41))).rejects.toThrow("bad path");
    await expect(s.files.list("books", id)).rejects.toThrow("bad path");
  });
});
