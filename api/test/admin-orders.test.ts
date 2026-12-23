// GET /api/admin/orders (docs/family-book/ux-api.md § Admin API): every order of every person. Synthetic people only.
import { afterAll, describe, expect, it } from "vitest";
import { cleanTempRoots, enc, type Harness, makeHarness, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
// biome-ignore lint/style/useNamingConvention: environment variable name
const ENV = { OWNER_EMAIL: OWNER.email };

const get = (h: Harness, w: { who: string; email: string | null }) =>
  h.call("GET", "/api/admin/orders", { who: w.who, email: w.email });

async function addAccount(h: Harness, id: string, email: string | null, orderIds: string[]) {
  await h.stores.accounts.put({
    id,
    email,
    firstSeen: "2026-11-01T00:00:00.000Z",
    lastSeen: "2026-11-02T00:00:00.000Z",
    orderIds,
    capOverrideUsd: null,
  });
}

async function seed(h: Harness) {
  await seedOrder(h.stores, {
    id: "fam-aaaaaaaa",
    ownerId: "u-dana",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:30:00.000Z",
  });
  await seedOrder(h.stores, {
    id: "fam-bbbbbbbb",
    ownerId: "u-noa",
    baseBook: "sample",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T11:30:00.000Z",
    step: "delivery",
  });
  await h.stores.files.put("pdf", "fam-bbbbbbbb", "book.pdf", enc("%PDF-1.4"), "application/pdf");
  await h.stores.files.put("orders", "fam-bbbbbbbb", "book.json", enc("{}"), "application/json");
  await h.stores.costs.add({
    orderId: "fam-bbbbbbbb",
    at: "2026-12-01T11:00:00Z",
    kind: "claude",
    model: "m1",
    inputTokens: 1,
    outputTokens: 1,
    latencyMs: 1,
    outcome: "ok",
    usd: 2,
  });
  // dana lists the deleted one and (again) noa's order; noa lists it too: first account wins
  await addAccount(h, "u-dana", "dana@example.com", ["fam-aaaaaaaa", "fam-gone0000", "fam-bbbbbbbb"]);
  await addAccount(h, "u-noa", null, ["fam-bbbbbbbb"]);
}

describe("GET /api/admin/orders", () => {
  it("answers [] when nobody has an order", async () => {
    const h = makeHarness({ env: ENV });
    const r = await get(h, OWNER);
    expect(r.status).toBe(200);
    expect(r.json).toEqual([]);
  });

  it("lists every order once with owner, baseBook, sort and the book fields", async () => {
    const h = makeHarness({ env: ENV });
    await seed(h);
    const r = await get(h, OWNER);
    expect(r.status).toBe(200);
    expect(r.json.map((o: { orderId: string }) => o.orderId)).toEqual(["fam-bbbbbbbb", "fam-aaaaaaaa", "fam-gone0000"]);
    const [b, a, gone] = r.json;
    expect(b).toMatchObject({
      ownerId: "u-dana",
      ownerEmail: "dana@example.com",
      baseBook: "sample",
      step: "delivery",
      spentUsd: 2,
      pdfUrl: "/api/orders/fam-bbbbbbbb/pdf",
      readerUrl: "/?order=fam-bbbbbbbb",
      deleted: false,
    });
    expect(a).toMatchObject({ ownerId: "u-dana", baseBook: "hanukkah", pdfUrl: null, readerUrl: null, deleted: false });
    expect(gone).toMatchObject({
      ownerId: "u-dana",
      ownerEmail: "dana@example.com",
      baseBook: "",
      createdAt: "",
      runState: "deleted",
      capUsd: 0,
      deleted: true,
    });
  });

  it("gives a null ownerEmail for an account without an email, and breaks updatedAt ties by orderId", async () => {
    const h = makeHarness({ env: ENV });
    const same = { createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" };
    await seedOrder(h.stores, { id: "fam-zzzzzzzz", ...same });
    await seedOrder(h.stores, { id: "fam-aaaaaaaa", ...same });
    await addAccount(h, "u-noa", null, ["fam-zzzzzzzz", "fam-yyyygone", "fam-aaaagone", "fam-aaaaaaaa"]);
    const r = await get(h, OWNER);
    expect(r.json.map((o: { orderId: string }) => o.orderId)).toEqual([
      "fam-aaaaaaaa",
      "fam-zzzzzzzz",
      "fam-aaaagone",
      "fam-yyyygone",
    ]);
    expect(r.json[0].ownerEmail).toBeNull();
  });

  it("reads several orders at a time, never more than 8, and loses none", async () => {
    const h = makeHarness({ env: ENV });
    const ids = Array.from({ length: 20 }, (_, i) => `fam-many${String(i).padStart(4, "0")}`);
    for (const id of ids) await seedOrder(h.stores, { id });
    await addAccount(h, "u-dana", "dana@example.com", ids);
    const read = h.stores.orders.get.bind(h.stores.orders);
    let open = 0;
    let most = 0;
    h.stores.orders.get = async (id) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return read(id);
    };
    const r = await get(h, OWNER);
    expect(r.json.map((o: { orderId: string }) => o.orderId).sort()).toEqual(ids);
    expect(most).toBe(8);
  });

  it("is admin-only: 404 for a signed-in non-admin, 401 signed out", async () => {
    const h = makeHarness({ env: ENV });
    await seed(h);
    const n = await get(h, DANA);
    expect(n.status).toBe(404);
    expect(n.json).toEqual({ error: "not found" });
    const s = await h.call("GET", "/api/admin/orders", { who: null });
    expect(s.status).toBe(401);
  });

  it("POST writes nothing", async () => {
    const h = makeHarness({ env: ENV });
    await seed(h);
    const before = JSON.stringify(await h.stores.accounts.list());
    const r = await h.call("POST", "/api/admin/orders", { who: OWNER.who, email: OWNER.email, json: {} });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await h.stores.accounts.list())).toBe(before);
    expect(await h.stores.orders.get("fam-aaaaaaaa")).not.toBeNull();
    expect(h.audits).toEqual([]);
  });
});
