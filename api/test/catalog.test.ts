// The catalog store (fs and Cosmos mapping with the SDK mocked) and the anonymous GET /api/catalog.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Doc = { id: string; _etag?: string } & Record<string, unknown>;
const az = vi.hoisted(() => ({
  docs: new Map<string, Map<string, Doc>>(),
  etagN: 0,
  missingContainer: false,
  upserts: 0,
}));
const cerr = (code: number) => Object.assign(new Error(`cosmos ${code}`), { code });

vi.mock("@azure/cosmos", () => {
  class CosmosClient {
    database() {
      return {
        container(cname: string) {
          const d = az.docs.get(cname) ?? new Map<string, Doc>();
          az.docs.set(cname, d);
          return {
            items: {
              query() {
                return {
                  fetchAll: async () => {
                    if (az.missingContainer) throw cerr(404);
                    return { resources: [...d.values()] };
                  },
                };
              },
              async create(doc: Doc) {
                if (d.has(doc.id)) throw cerr(409);
                const saved: Doc = { ...doc, _etag: `e${++az.etagN}`, _rid: "r", _ts: 1 };
                d.set(doc.id, saved);
                return { resource: saved };
              },
              async upsert(doc: Doc) {
                az.upserts++;
                const saved: Doc = { ...doc, _etag: `e${++az.etagN}`, _rid: "r", _ts: 1 };
                d.set(doc.id, saved);
                return { resource: saved };
              },
            },
            item(id: string) {
              return {
                async read() {
                  const x = d.get(id);
                  if (!x) throw cerr(404);
                  return { resource: x };
                },
                async replace(doc: Doc, o: { accessCondition?: { condition: string } }) {
                  const cur = d.get(id);
                  if (!cur) throw cerr(404);
                  if (o.accessCondition && o.accessCondition.condition !== cur._etag) throw cerr(412);
                  const saved: Doc = { ...doc, _etag: `e${++az.etagN}` };
                  d.set(id, saved);
                  return { resource: saved };
                },
                async delete() {
                  if (!d.has(id)) throw cerr(404);
                  d.delete(id);
                },
              };
            },
          };
        },
      };
    }
  }
  return Object.fromEntries([["CosmosClient", CosmosClient]]);
});

import type { TokenCredential } from "@azure/identity";
import * as contract from "../../src/create/api-types.js";
import { createCosmosStores } from "../src/adapters/cosmos.js";
import { createFsStores } from "../src/adapters/fs.js";
import * as rules from "../src/core/catalog.js";
import { type CatalogStore, ConflictError, type Stores } from "../src/ports.js";
import { catalogEntry, cleanTempRoots, makeHarness, seedCatalog, tempRoot } from "./helpers.js";

const cred: TokenCredential = { getToken: async () => null };
const cosmos = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);

beforeEach(() => {
  az.docs.clear();
  az.missingContainer = false;
  az.upserts = 0;
});
afterEach(cleanTempRoots);

describe("catalog rules duplicate the contract", () => {
  it("has the same limits and patterns as src/create/api-types.ts", () => {
    expect(rules.BOOK_ID.source).toBe(contract.BOOK_ID.source);
    expect(rules.DEFAULT_BOOK_JSON).toBe(contract.DEFAULT_BOOK_JSON);
    expect(rules.BOOKS_URL_PREFIX).toBe(contract.BOOKS_URL_PREFIX);
    expect(rules.CATALOG_STATUSES).toEqual([...contract.CATALOG_STATUSES]);
    expect(rules.CATALOG_TITLE_MAX).toBe(contract.CATALOG_TITLE_MAX);
    expect(rules.CATALOG_SUBTITLE_MAX).toBe(contract.CATALOG_SUBTITLE_MAX);
    expect(rules.CATALOG_AGES_MAX).toBe(contract.CATALOG_AGES_MAX);
    expect(rules.CATALOG_MAX_ENTRIES).toBe(contract.CATALOG_MAX_ENTRIES);
    expect(rules.CATALOG_SORT_MAX).toBe(contract.CATALOG_SORT_MAX);
    expect(rules.CATALOG_VERSION.source).toBe(contract.CATALOG_VERSION.source);
    expect(rules.CATALOG_LANGUAGE.source).toBe(contract.CATALOG_LANGUAGE.source);
  });
});

describe("adapter BOOK_ID copies", () => {
  it("equal BOOK_ID in src/create/api-types.ts", () => {
    for (const f of ["fs.ts", "cosmos.ts"]) {
      const text = readFileSync(path.join(__dirname, "..", "src", "adapters", f), "utf8");
      const m = /const BOOK_ID = (\/.*\/);/.exec(text);
      expect(m?.[1]).toBe(String(contract.BOOK_ID));
    }
  });
});

function storeContract(name: string, make: () => CatalogStore) {
  describe(`${name} catalog store`, () => {
    it("puts, gets, lists and deletes entries", async () => {
      const s = make();
      const a = await s.put(catalogEntry("aaa"));
      expect(a.etag).toBeTruthy();
      expect((await s.get("aaa"))?.title).toBe("Book aaa");
      await s.put(catalogEntry("bbb"));
      expect(((await s.list()) ?? []).map((r) => r.id).sort()).toEqual(["aaa", "bbb"]);
      await s.delete("aaa");
      expect(await s.get("aaa")).toBeNull();
      await s.delete("aaa"); // already gone: no error
    });

    it("replaces with a matching etag and refuses a stale one with a ConflictError", async () => {
      const s = make();
      const a = await s.put(catalogEntry("aaa"));
      const b = await s.put({ ...a, title: "New" }, a.etag);
      expect(b.title).toBe("New");
      expect(b.etag).not.toBe(a.etag);
      await expect(s.put({ ...a, title: "Stale" }, a.etag)).rejects.toBeInstanceOf(ConflictError);
      expect((await s.get("aaa"))?.title).toBe("New");
    });

    it("create refuses an id that already exists, so a concurrent create is a conflict", async () => {
      const s = make();
      await s.create(catalogEntry("aaa"));
      await expect(s.create(catalogEntry("aaa", { title: "Other" }))).rejects.toBeInstanceOf(ConflictError);
      expect((await s.get("aaa"))?.title).toBe("Book aaa");
    });

    it("refuses an ifMatch write for an entry that no longer exists", async () => {
      await expect(make().put(catalogEntry("aaa"), "nope")).rejects.toBeInstanceOf(ConflictError);
    });

    it("checks the id before it builds a path or a request", async () => {
      const s = make();
      await expect(s.get("../x")).rejects.toThrow("bad id");
      await expect(s.get("A")).rejects.toThrow("bad id");
      await expect(s.put(catalogEntry("../x"))).rejects.toThrow("bad id");
      await expect(s.delete("a/b")).rejects.toThrow("bad id");
    });
  });
}

storeContract("fs", () => createFsStores(tempRoot()).catalog);
storeContract("cosmos", () => cosmos().catalog);

describe("fs catalog layout", () => {
  it("list() is null while the folder is missing, then reads catalog/<id>.json", async () => {
    const root = tempRoot();
    const s = createFsStores(root).catalog;
    expect(await s.list()).toBeNull();
    await s.put(catalogEntry("aaa"));
    expect(existsSync(path.join(root, "catalog", "aaa.json"))).toBe(true);
    expect((await s.list())?.length).toBe(1);
  });
});

describe("cosmos catalog mapping", () => {
  it("uses container catalog, keeps no etag field and exposes the Cosmos etag", async () => {
    const made = await cosmos().catalog.put(catalogEntry("aaa"));
    expect(made.etag).toMatch(/^e\d+$/);
    expect(az.docs.get("catalog")?.get("aaa")?.etag).toBeUndefined();
    expect(az.upserts).toBe(1);
  });

  it("list() is null on a 404 container", async () => {
    az.missingContainer = true;
    expect(await cosmos().catalog.list()).toBeNull();
  });

  it("maps a 412 to a ConflictError", async () => {
    const s = cosmos().catalog;
    const a = await s.put(catalogEntry("aaa"));
    await s.put({ ...a }, a.etag);
    await expect(s.put({ ...a }, a.etag)).rejects.toBeInstanceOf(ConflictError);
  });
});

const withCatalog =
  (list: () => Promise<never[]>) =>
  (s: Stores): Stores => ({
    ...s,
    catalog: { ...s.catalog, list },
  });

describe("GET /api/catalog", () => {
  const get = (h: ReturnType<typeof makeHarness>) => h.call("GET", "/api/catalog", { who: null });

  it("needs no sign-in and lists published entries sorted by sortOrder then title", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "zzz", { title: "Zed", sortOrder: 1 });
    await seedCatalog(h.stores, "bbb", { title: "Beta", sortOrder: 5 });
    await seedCatalog(h.stores, "aaa", { title: "Alpha", sortOrder: 5 });
    await seedCatalog(h.stores, "ddd", { title: "Draft", status: "draft", sortOrder: 0 });
    await seedCatalog(h.stores, "hid", { title: "Hid", status: "hidden", sortOrder: 0 });
    const r = await get(h);
    expect(r.status).toBe(200);
    expect(r.json.source).toBe("database");
    expect(r.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah", "zzz", "aaa", "bbb"]);
    expect(r.json.books[0].etag).toBeUndefined();
  });

  it("shows Hanukkah beside other books when the store has no hanukkah record", async () => {
    const draftOnly = makeHarness();
    await seedCatalog(draftOnly.stores, "purim", { status: "draft" });
    const d = await get(draftOnly);
    expect(d.json.source).toBe("database");
    expect(d.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah"]);
    const others = makeHarness();
    await seedCatalog(others.stores, "purim", { sortOrder: 5 });
    const o = await get(others);
    expect(o.json.source).toBe("database");
    expect(o.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah", "purim"]);
  });

  it("lets a stored hanukkah record win, so a hidden one stays hidden", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "hanukkah", { status: "hidden" });
    await seedCatalog(h.stores, "purim");
    const r = await get(h);
    expect(r.json.books.map((b: { id: string }) => b.id)).toEqual(["purim"]);
  });

  it("falls back to the built-in Hanukkah entry when the store has no folder, no entries, or fails", async () => {
    const failing = async (): Promise<never[]> => {
      throw new Error("boom");
    };
    const wraps = [(s: Stores) => s, withCatalog(async () => []), withCatalog(failing)];
    for (const wrapStores of wraps) {
      const r = await get(makeHarness({ wrapStores }));
      expect(r.status).toBe(200);
      expect(r.json.source).toBe("built-in");
      expect(r.json.books.map((b: { id: string }) => b.id)).toEqual(["hanukkah"]);
      expect(r.json.books[0].status).toBe("published");
    }
  });

  it("logs a failing store without its message", async () => {
    const h = makeHarness({
      wrapStores: withCatalog(async () => {
        throw new Error("secret detail");
      }),
    });
    await get(h);
    expect(h.errors.length).toBe(1);
    expect(String(h.errors[0] instanceof Error ? h.errors[0].message : "")).not.toContain("secret");
  });

  it("answers only GET, and only to the exact path", async () => {
    const h = makeHarness();
    expect((await h.call("POST", "/api/catalog", { who: null, json: {} })).status).toBe(404);
    expect((await h.call("GET", "/api/catalog/x", { who: null })).status).toBe(401);
  });
});
