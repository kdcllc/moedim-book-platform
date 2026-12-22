// /api/admin/catalog (docs/family-book/ux-api.md "Catalog"): admin-only CRUD with validation, 409 rules and audit.
import { afterEach, describe, expect, it } from "vitest";
import { CATALOG_MAX_ENTRIES } from "../src/core/catalog.js";
import { ConflictError } from "../src/ports.js";
import { catalogEntry, cleanTempRoots, makeHarness, seedCatalog } from "./helpers.js";

const OWNER_EMAIL = "owner@example.com";
const OWNER = { who: "u-owner", email: OWNER_EMAIL };
const DANA = { who: "u-dana", email: "dana@example.com" };
const ENV = Object.fromEntries([["OWNER_EMAIL", OWNER_EMAIL]]);

afterEach(cleanTempRoots);

/** A valid PUT body for `id` (no id, no updatedAt). */
function input(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const { id: _id, updatedAt: _at, ...rest } = catalogEntry(id);
  void _id;
  void _at;
  return { ...rest, ...over };
}

function setup() {
  const h = makeHarness({ env: ENV });
  const put = (id: string, json: unknown, w = OWNER) =>
    h.call("PUT", `/api/admin/catalog/${id}`, { who: w.who, email: w.email, json });
  const list = (w = OWNER) => h.call("GET", "/api/admin/catalog", { who: w.who, email: w.email });
  const del = (id: string, w = OWNER) => h.call("DELETE", `/api/admin/catalog/${id}`, { who: w.who, email: w.email });
  return { h, put, list, del };
}

describe("admin catalog routes", () => {
  it("creates, lists every status, updates and deletes", async () => {
    const { h, put, list, del } = setup();
    const made = await put("sample", input("sample", { title: "Sample" }));
    expect(made.status).toBe(200);
    expect(made.json.id).toBe("sample");
    expect(made.json.updatedAt).toBe(new Date(h.clock.t).toISOString());
    expect(made.json.etag).toBeUndefined();
    await put("draft1", input("draft1", { status: "draft" }));
    const all = await list();
    expect(all.status).toBe(200);
    expect(all.json.source).toBe("database");
    expect(all.json.books.map((b: { id: string }) => b.id).sort()).toEqual(["draft1", "hanukkah", "sample"]);
    h.clock.t += 1000;
    const again = await put("sample", input("sample", { title: "Renamed", expectedUpdatedAt: made.json.updatedAt }));
    expect(again.status).toBe(200);
    expect(again.json.title).toBe("Renamed");
    expect(again.json.updatedAt).not.toBe(made.json.updatedAt);
    expect((await del("sample")).status).toBe(204);
    expect(await h.stores.catalog.get("sample")).toBeNull();
  });

  it("lists the built-in entry when the store is empty", async () => {
    const { list } = setup();
    const r = await list();
    expect(r.json.source).toBe("built-in");
    expect(r.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah"]);
  });

  it("shows the built-in Hanukkah row beside stored books, unless a stored hanukkah exists", async () => {
    const { h, list } = setup();
    await seedCatalog(h.stores, "purim", { status: "draft" });
    const r = await list();
    expect(r.json.source).toBe("database");
    expect(r.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah", "purim"]);
    await seedCatalog(h.stores, "hanukkah", { status: "hidden" });
    const again = await list();
    expect(again.json.books.filter((b: { id: string }) => b.id === "hanukkah").length).toBe(1);
    expect(again.json.books.find((b: { id: string }) => b.id === "hanukkah").status).toBe("hidden");
  });

  it("lets an admin edit the built-in Hanukkah row with its listed updatedAt", async () => {
    const { h, put, list } = setup();
    await seedCatalog(h.stores, "purim", { status: "draft" });
    const row = (await list()).json.books.find((b: { id: string }) => b.id === "hanukkah");
    const r = await put("hanukkah", input("hanukkah", { expectedUpdatedAt: row.updatedAt, status: "hidden" }));
    expect(r.status).toBe(200);
    expect((await put("hanukkah", input("hanukkah", { expectedUpdatedAt: row.updatedAt }))).status).toBe(409);
  });

  it("answers 404 to non-admins and 401 to signed-out callers on every catalog route", async () => {
    const { h, put, list, del } = setup();
    await seedCatalog(h.stores, "sample");
    for (const r of [await list(DANA), await put("sample", input("sample"), DANA), await del("sample", DANA)]) {
      expect(r.status).toBe(404);
    }
    for (const [m, p] of [
      ["GET", "/api/admin/catalog"],
      ["PUT", "/api/admin/catalog/sample"],
      ["DELETE", "/api/admin/catalog/sample"],
    ] as const) {
      expect((await h.call(m, p, { who: null })).status).toBe(401);
    }
    expect((await h.stores.catalog.get("sample"))?.title).toBe("Book sample");
  });

  it("writes one audit entry per write with the actor hash and the book id only", async () => {
    const { h, put, del } = setup();
    await put("sample", input("sample"));
    await del("sample");
    const entries = h.audits.filter((a) => a.action.startsWith("catalog."));
    expect(entries.map((a) => [a.action, a.bookId, a.orderId])).toEqual([
      ["catalog.put", "sample", null],
      ["catalog.delete", "sample", null],
    ]);
    expect(entries[0]?.userHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(["action", "at", "bookId", "orderId", "userHash"]);
  });
});

describe("admin catalog validation (400)", () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ["empty title", { title: "  " }],
    ["long title", { title: "t".repeat(121) }],
    ["control character in title", { title: "a\u0007b" }],
    ["long subtitle", { subtitle: "s".repeat(201) }],
    ["long ages", { ages: "a".repeat(41) }],
    ["bad language", { language: "english" }],
    ["bad version", { version: "1.0" }],
    ["bad status", { status: "live" }],
    ["negative sortOrder", { sortOrder: -1 }],
    ["too big sortOrder", { sortOrder: 10000 }],
    ["fractional sortOrder", { sortOrder: 1.5 }],
    ["text sortOrder", { sortOrder: "3" }],
    ["personalizable not boolean", { personalizable: "yes" }],
    ["bundle kind not static", { bundle: { kind: "zip", bookUrl: "/books/sample/book.json" } }],
    ["bundle url of another book", { bundle: { kind: "static", bookUrl: "/books/other/book.json" } }],
    ["no bundle", { bundle: undefined }],
  ];
  for (const [name, over] of bad) {
    it(`rejects ${name}`, async () => {
      const { h, put } = setup();
      const r = await put("sample", input("sample", over));
      expect(r.status).toBe(400);
      expect(await h.stores.catalog.get("sample")).toBeNull();
    });
  }

  it("accepts the limits exactly", async () => {
    const { put } = setup();
    const r = await put(
      "sample",
      input("sample", { title: "t".repeat(120), subtitle: "s".repeat(200), ages: "a".repeat(40), sortOrder: 9999 }),
    );
    expect(r.status).toBe(200);
  });

  it("rejects an invalid id, a non-object body and hanukkah with a wrong url", async () => {
    const { put } = setup();
    expect((await put("Bad_Id", input("sample"))).status).toBe(400);
    expect((await put("sample", [1])).status).toBe(400);
    expect(
      (await put("hanukkah", input("hanukkah", { bundle: { kind: "static", bookUrl: "/books/hanukkah/book.json" } })))
        .status,
    ).toBe(400);
    expect((await put("hanukkah", input("hanukkah"))).status).toBe(200);
  });

  it("requires the Hanukkah-style url only for hanukkah", async () => {
    const { put } = setup();
    const r = await put("sample", input("sample", { bundle: { kind: "static", bookUrl: "/book/book.json" } }));
    expect(r.status).toBe(400);
  });
});

describe("admin catalog 409 rules", () => {
  it("refuses a stale expectedUpdatedAt", async () => {
    const { h, put } = setup();
    await seedCatalog(h.stores, "sample");
    const r = await put("sample", input("sample", { expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }));
    expect(r.status).toBe(409);
    expect((await h.stores.catalog.get("sample"))?.title).toBe("Book sample");
  });

  it("refuses a concurrent create of the same new id", async () => {
    const { put } = setup();
    const first = put("sample", input("sample"));
    const second = put("sample", input("sample"));
    const codes = (await Promise.all([first, second])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
  });

  it("refuses a concurrent write", async () => {
    const h = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        catalog: {
          ...s.catalog,
          put: async () => {
            throw new ConflictError();
          },
          create: async () => {
            throw new ConflictError();
          },
        },
      }),
    });
    const r = await h.call("PUT", "/api/admin/catalog/sample", { ...OWNER, json: input("sample") });
    expect(r.status).toBe(409);
  });

  it("refuses a new entry past the maximum but still updates an existing one", async () => {
    const { h, put } = setup();
    for (let i = 0; i < CATALOG_MAX_ENTRIES; i++) await seedCatalog(h.stores, `b${i}`);
    expect((await put("extra", input("extra"))).status).toBe(409);
    expect(await h.stores.catalog.get("extra")).toBeNull();
    expect((await put("b0", input("b0", { title: "Changed" }))).status).toBe(200);
  });

  it("refuses to delete hanukkah", async () => {
    const { h, del } = setup();
    await seedCatalog(h.stores, "hanukkah");
    expect((await del("hanukkah")).status).toBe(409);
    expect(await h.stores.catalog.get("hanukkah")).not.toBeNull();
  });
});
