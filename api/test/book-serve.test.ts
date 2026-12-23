// The anonymous /api/books routes: exact paths only, pool and versions only, cache headers, 304, 404 for everything else.
import { afterAll, describe, expect, it } from "vitest";
import { serveBook } from "../src/core/book-serve.js";
import { pagesTotalOf } from "../src/core/order-view.js";
import { validateBook } from "../src/pipeline.js";
import type { FileStore, Stores } from "../src/ports.js";
import {
  catalogEntry,
  cleanTempRoots,
  dec,
  enc,
  FOUNDATION_VERSION,
  foundation,
  JPG,
  makeHarness,
  PNG,
  seedCatalog,
  seedOrder,
} from "./helpers.js";

afterAll(cleanTempRoots);

const ANON = { who: null };
const reads: string[] = [];

async function setup(over: Parameters<typeof catalogEntry>[1] = {}) {
  reads.length = 0;
  const h = makeHarness({
    wrapStores: (s: Stores) => {
      const files: FileStore = {
        ...s.files,
        get: (a, id, p) => {
          reads.push(`${id}/${p}`);
          return s.files.get(a, id, p);
        },
        list: (a, id, p) => {
          reads.push(`${id}/${p ?? ""}`);
          return s.files.list(a, id, p);
        },
      };
      return { ...s, files };
    },
  });
  await h.stores.catalog.put(
    catalogEntry("purim", { bundle: { kind: "stored", bookUrl: "/api/books/purim/book.json" }, ...over }),
  );
  const put = (p: string, b: Uint8Array, t: string) => h.stores.files.put("books", "purim", p, b, t);
  await put("v/1.0.0/book.json", enc('{"v":"1.0.0"}'), "application/json");
  await put("v/1.0.1/book.json", enc('{"v":"1.0.1"}'), "application/json");
  await put("pool/images/p01-1a2b3c4d.jpg", JPG, "image/jpeg");
  await put("pool/coloring/p01-1a2b3c4d.png", PNG, "image/png");
  await put("pool/images/P02-1A2B3C4D.jpg", JPG, "image/jpeg"); // stored, but not a name the pool uses
  await put("pool/images/p03-1a2b3c4d.gif", PNG, "image/gif");
  await put("pool/art/images/p01-1a2b3c4d.png", PNG, "image/png");
  await put("draft/images/p01-1a2b3c4d.jpg", JPG, "image/jpeg");
  return h;
}
const get = (h: Awaited<ReturnType<typeof setup>>, p: string) => h.call("GET", p, ANON);

describe("GET /api/books/{id}/...", () => {
  it("serves book.json of the entry's version with no-cache and an etag, and 304 on a match", async () => {
    const h = await setup();
    const r = await get(h, "/api/books/purim/book.json");
    expect(r.status).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-cache");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(dec(r.body)).toBe('{"v":"1.0.0"}');
    const again = await serveBook(h.stores, {
      method: "GET",
      path: "/api/books/purim/book.json",
      query: {},
      headers: { "if-none-match": r.headers.etag },
      body: null,
      remoteHost: "",
    });
    expect(again.status).toBe(304);
    expect(again.body).toBeNull();
  });

  it("serves a version and pool pictures as immutable, with no sign-in lookup", async () => {
    const h = await setup();
    for (const p of [
      "/api/books/purim/v/1.0.1/book.json",
      "/api/books/purim/images/p01-1a2b3c4d.jpg",
      "/api/books/purim/coloring/p01-1a2b3c4d.png",
    ]) {
      const r = await get(h, p);
      expect(r.status).toBe(200);
      expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    }
  });

  it("a static record serves its version, else the newest stored one", async () => {
    const h = await setup({ bundle: { kind: "static", bookUrl: "/books/purim/book.json" }, version: "9.9.9" });
    expect(dec((await get(h, "/api/books/purim/book.json")).body)).toBe('{"v":"1.0.1"}');
  });

  it("hidden: book.json is 404 but versions and pictures stay readable; draft and unknown books are 404", async () => {
    const h = await setup({ status: "hidden" });
    expect((await get(h, "/api/books/purim/book.json")).status).toBe(404);
    expect((await get(h, "/api/books/purim/v/1.0.0/book.json")).status).toBe(200);
    expect((await get(h, "/api/books/purim/images/p01-1a2b3c4d.jpg")).status).toBe(200);
    const d = await setup({ status: "draft" });
    expect((await get(d, "/api/books/purim/v/1.0.0/book.json")).status).toBe(404);
    expect((await get(d, "/api/books/nope/book.json")).status).toBe(404);
  });

  it("table: traversal, encoded slashes, draft and pool/art names are 404 and reach no store file", async () => {
    const h = await setup();
    reads.length = 0;
    const bad = [
      "/api/books/purim/images/..%2Fdraft%2Fimages%2Fp01-1a2b3c4d.jpg",
      "/api/books/purim/images/%2e%2e",
      "/api/books/purim/images/../draft/images/p01-1a2b3c4d.jpg",
      "/api/books/purim/draft/images/p01-1a2b3c4d.jpg",
      "/api/books/purim/pool/art/images/p01-1a2b3c4d.png",
      "/api/books/purim/images/art/p01-1a2b3c4d.png",
      "/api/books/purim/images/P01.jpg",
      "/api/books/purim/images/P02-1A2B3C4D.jpg",
      "/api/books/purim/images/p03-1a2b3c4d.gif",
      "/api/books/purim/images/..",
      "/api/books/purim/images/p01-1a2b3c4d%2ejpg",
      "/api/books/purim/v/1%2e0%2e0/book.json",
      "/api/books/purim/v/1.0.0%2fbook.json",
      "/api/books/purim/images/p01-1a2b3c4d.gif",
      "/api/books/purim/images/",
      "/api/books/purim/images",
      "/api/books/purim/v/1.0/book.json",
      "/api/books/purim/v/..%2Fdraft/book.json",
      "/api/books/purim/v/1.0.0/draft.json",
      "/api/books/purim/draft/manuscript.docx",
      "/api/books/purim/costs.jsonl",
      "/api/books/purim",
      "/api/books/..%2Fx/book.json",
      "/api/books/",
    ];
    for (const p of bad) expect((await get(h, p)).status, p).toBe(404);
    for (const p of reads) expect(p, p).toMatch(/^purim\/(pool\/(images|coloring)\/|v\/)/);
  });

  it("only GET is answered", async () => {
    const h = await setup();
    expect((await h.call("POST", "/api/books/purim/book.json", ANON)).status).toBe(404);
  });
});

describe("orders and their stored base book", () => {
  const estimatePath = (id: string) => `/api/orders/${id}/estimate`;

  it("exports the validate-book rules through pipeline.ts", () => {
    expect(validateBook({}, { has: () => false }).problems.length).toBeGreaterThan(0);
  });

  it("pins baseBookVersion at creation", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    expect((await h.stores.orders.get(id))?.baseBookVersion).toBe(FOUNDATION_VERSION);
  });

  it("counts pages and estimates from the order's own base book at its pinned version", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "tiny", { version: "2.0.0" });
    const small = { ...foundation, pages: foundation.pages.slice(0, 3) };
    await h.stores.files.put("books", "tiny", "v/2.0.0/book.json", enc(JSON.stringify(small)), "application/json");
    const r = await h.call("POST", "/api/orders", { json: { consent: true, adult: true, baseBook: "tiny" } });
    expect(r.status).toBe(201);
    expect(r.json.pagesTotal).toBe(pagesTotalOf(small));
    expect(r.json.pagesTotal).toBeLessThan(pagesTotalOf(foundation) ?? 0);
    // A newer version is stored later: the order keeps its pin.
    await h.stores.files.put("books", "tiny", "v/2.0.1/book.json", enc(JSON.stringify(foundation)), "application/json");
    await h.stores.catalog.put({ ...catalogEntry("tiny", { version: "2.0.1" }), etag: undefined });
    const again = await h.call("GET", `/api/orders/${r.json.orderId}`);
    expect(again.json.pagesTotal).toBe(pagesTotalOf(small));
  });

  it("answers 503 on order routes when the base book is not stored, and only there", async () => {
    const h = makeHarness();
    await h.stores.catalog.put(catalogEntry("ghost")); // published, personalizable, no stored book
    const made = await h.call("POST", "/api/orders", { json: { consent: true, adult: true, baseBook: "ghost" } });
    expect(made.status).toBe(503);
    expect(await h.stores.orders.listByOwner("alice")).toEqual([]);
    const id = await h.makeFamilyOrder();
    await h.stores.files.delete("books", "hanukkah", `v/${FOUNDATION_VERSION}/book.json`);
    const est = await h.call("GET", estimatePath(id));
    expect(est.status).toBe(503);
    expect(est.json.error).toMatch(/base book/);
    expect((await h.call("GET", `/api/orders/${id}`)).status).toBe(200);
    expect((await h.call("GET", "/api/catalog", ANON)).status).toBe(200);
    expect((await h.call("GET", "/api/books/purim/book.json", ANON)).status).toBe(404);
  });

  it("gives an order made before pinning the order's foundationVersion, else the current version", async () => {
    const h = makeHarness();
    const old = "0.9.0";
    const small = { ...foundation, pages: foundation.pages.slice(0, 2) };
    await seedOrder(h.stores, {
      id: "fam-old00001",
      family: { people: [{ id: "a", name: "A", role: "ima", ageGroup: "adult", mode: "described" }] },
    });
    await seedOrder(h.stores, {
      id: "fam-old00002",
      family: { people: [{ id: "a", name: "A", role: "ima", ageGroup: "adult", mode: "described" }] },
    });
    await h.stores.files.put("books", "hanukkah", `v/${old}/book.json`, enc(JSON.stringify(small)), "application/json");
    await h.stores.files.put(
      "orders",
      "fam-old00001",
      "book.json",
      enc(JSON.stringify({ personalization: { foundationVersion: old } })),
      "application/json",
    );
    const own = await h.call("GET", "/api/orders/fam-old00001");
    const cur = await h.call("GET", "/api/orders/fam-old00002");
    expect(own.json.pagesTotal).toBe(pagesTotalOf(small));
    expect(cur.json.pagesTotal).toBe(pagesTotalOf(foundation));
  });
});
