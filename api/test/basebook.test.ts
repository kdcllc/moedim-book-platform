// An order's base book: POST /api/orders { baseBook }, OrderView.baseBook, and the workspace copy of that book's files.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hydrate } from "../src/workflow/workspace.js";
import { cleanTempRoots, makeHarness, seedCatalog, seedOrder, tempRoot } from "./helpers.js";

afterEach(cleanTempRoots);

const create = (h: ReturnType<typeof makeHarness>, json: Record<string, unknown> = {}) =>
  h.call("POST", "/api/orders", { json: { consent: true, adult: true, ...json } });

describe("POST /api/orders baseBook", () => {
  it("defaults to hanukkah, with the empty-catalog fallback", async () => {
    const h = makeHarness();
    const r = await create(h);
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("hanukkah");
    expect((await h.stores.orders.get(r.json.orderId))?.baseBook).toBe("hanukkah");
    expect((await create(h, { baseBook: "hanukkah" })).status).toBe(201);
  });

  it("records a published, personalizable catalog book and shows it on every view", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "sample");
    const r = await create(h, { baseBook: "sample" });
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("sample");
    expect((await h.stores.orders.get(r.json.orderId))?.baseBook).toBe("sample");
    const got = await h.call("GET", `/api/orders/${r.json.orderId}`);
    expect(got.json.baseBook).toBe("sample");
  });

  it("answers 400 for an unknown, draft, hidden, not-personalizable or malformed book", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "draft1", { status: "draft" });
    await seedCatalog(h.stores, "hid", { status: "hidden" });
    await seedCatalog(h.stores, "plain", { personalizable: false });
    for (const baseBook of ["nope", "draft1", "hid", "plain", "Bad Id", 7, ""]) {
      const r = await create(h, { baseBook });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe("this book cannot be personalized");
    }
  });

  it("still accepts hanukkah when the store holds only other books (a draft or published one)", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "sample", { status: "draft" });
    expect((await create(h, { baseBook: "hanukkah" })).status).toBe(201);
    await seedCatalog(h.stores, "other");
    expect((await create(h)).status).toBe(201);
  });

  it("refuses hanukkah when a stored hanukkah record is hidden or not personalizable", async () => {
    const hidden = makeHarness();
    await seedCatalog(hidden.stores, "hanukkah", { status: "hidden" });
    expect((await create(hidden, { baseBook: "hanukkah" })).status).toBe(400);
    const plain = makeHarness();
    await seedCatalog(plain.stores, "hanukkah", { personalizable: false });
    expect((await create(plain)).status).toBe(400);
  });

  it("keeps owner isolation and admin read access", async () => {
    const h = makeHarness({ env: Object.fromEntries([["OWNER_EMAIL", "owner@example.com"]]) });
    await seedCatalog(h.stores, "sample");
    const id = (await create(h, { baseBook: "sample" })).json.orderId;
    expect((await h.call("GET", `/api/orders/${id}`, { who: "bob" })).status).toBe(404);
    const admin = await h.call("GET", `/api/orders/${id}`, { who: "u-owner", email: "owner@example.com" });
    expect(admin.status).toBe(200);
    expect(admin.json.baseBook).toBe("sample");
  });

  it("reports hanukkah for an old record without baseBook", async () => {
    const h = makeHarness();
    await seedOrder(h.stores, { id: "fam-00000001" });
    const r = await h.call("GET", "/api/orders/fam-00000001");
    expect(r.json.baseBook).toBe("hanukkah");
  });
});

function tempRepo(): string {
  const repo = tempRoot("fbrepo-");
  const put = (rel: string, text: string) => {
    const f = path.join(repo, ...rel.split("/"));
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
  };
  put("public/book/book.json", '{"title":"hanukkah-book"}');
  put("public/images/h.png", "h");
  put("public/coloring/h.png", "hc");
  put("art/images/h.png", "ha");
  put("art/coloring/h.png", "hac");
  put("art/reader-copies.json", "{}");
  put("public/books/sample/book.json", '{"title":"sample-book"}');
  put("public/books/sample/images/s.png", "s");
  put("public/books/sample/coloring/s.png", "sc");
  put("art/books/sample/images/s.png", "sa");
  put("art/books/sample/coloring/s.png", "sac");
  put("art/books/sample/reader-copies.json", '{"s":1}');
  return repo;
}

describe("workspace copies the base book", () => {
  it("copies the sample book's files, not Hanukkah's, and tells the pipeline", async () => {
    const h = makeHarness();
    const order = await seedOrder(h.stores, { id: "fam-00000002", baseBook: "sample" });
    const dir = path.join(tempRoot("fbws-"), "ws");
    await hydrate(h.stores, order, dir, { repoRoot: tempRepo() });
    const read = (rel: string) => readFileSync(path.join(dir, ...rel.split("/")), "utf8");
    expect(read("public/books/sample/book.json")).toContain("sample-book");
    expect(read("public/books/sample/images/s.png")).toBe("s");
    expect(read("public/books/sample/coloring/s.png")).toBe("sc");
    expect(read("art/books/sample/images/s.png")).toBe("sa");
    expect(read("art/books/sample/coloring/s.png")).toBe("sac");
    expect(read("art/books/sample/reader-copies.json")).toBe('{"s":1}');
    expect(() => read("public/book/book.json")).toThrow();
    const fam = JSON.parse(read("family-test/fam-00000002/family.json"));
    expect(fam.baseBook).toBe("sample");
  });

  it("copies exactly today's Hanukkah files for an order without baseBook", async () => {
    const h = makeHarness();
    const order = await seedOrder(h.stores, { id: "fam-00000003" });
    const dir = path.join(tempRoot("fbws-"), "ws");
    await hydrate(h.stores, order, dir, { repoRoot: tempRepo() });
    const read = (rel: string) => readFileSync(path.join(dir, ...rel.split("/")), "utf8");
    expect(read("public/book/book.json")).toContain("hanukkah-book");
    expect(read("public/images/h.png")).toBe("h");
    expect(read("art/coloring/h.png")).toBe("hac");
    expect(read("art/reader-copies.json")).toBe("{}");
    expect(JSON.parse(read("family-test/fam-00000003/family.json")).baseBook).toBeUndefined();
  });
});
