// The /api/admin/* routes (docs/family-book/ux-api.md § Admin API) and what an admin may read of other people's books.
// Through the core handler over fs stores in a temp dir; synthetic people only.
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { type AccountRecord, ConflictError, NotFoundError, type OrderRecord, type Stores } from "../src/ports.js";
import { cleanTempRoots, dec, enc, type Harness, JPG, makeHarness, PNG, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER_EMAIL = "owner@example.com";
const OWNER = { who: "u-owner", email: OWNER_EMAIL };
const NOA = { who: "u-noa", email: "noa@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
const ENV = { OWNER_EMAIL };

type Who = { who: string; email: string | null };
const as = (h: Harness, w: Who, method: string, path: string, json?: unknown) =>
  h.call(method, path, { who: w.who, email: w.email, ...(json !== undefined ? { json } : {}) });

async function addAccount(
  h: Harness,
  id: string,
  email: string | null,
  over: Partial<AccountRecord> = {},
): Promise<AccountRecord> {
  return h.stores.accounts.put({
    id,
    email,
    firstSeen: "2026-11-01T00:00:00.000Z",
    lastSeen: "2026-11-02T00:00:00.000Z",
    orderIds: [],
    capOverrideUsd: null,
    ...over,
  });
}

async function spend(
  h: Harness,
  orderId: string,
  usd: number,
  at = "2026-12-01T11:00:00Z",
  extra: object = {},
): Promise<void> {
  await h.stores.costs.add({
    orderId,
    at,
    kind: "claude",
    model: "m1",
    inputTokens: 10,
    outputTokens: 5,
    latencyMs: 12,
    outcome: "ok",
    usd,
    ...extra,
  });
}

const ADMIN_ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/api/admin/me"],
  ["GET", "/api/admin/people"],
  ["PUT", "/api/admin/people/u-dana/cap", { capUsd: 5 }],
  ["GET", "/api/admin/people/u-dana/books"],
  ["GET", "/api/admin/books/fam-aaaaaaaa/costs"],
  ["GET", "/api/admin/settings"],
  ["PUT", "/api/admin/settings", { userCapUsd: 5, orderCapUsd: 5 }],
  ["GET", "/api/admin/admins"],
  ["PUT", "/api/admin/admins", { admins: ["noa@example.com"] }],
  ["GET", "/api/admin/nothing"],
  ["GET", "/api/admin/support"],
  ["GET", `/api/admin/support/${"a".repeat(30)}`],
  ["POST", `/api/admin/support/${"a".repeat(30)}/messages`, { body: "x" }],
  ["POST", `/api/admin/support/${"a".repeat(30)}/notes`, { body: "x" }],
  ["PUT", `/api/admin/support/${"a".repeat(30)}`, { status: "closed" }],
];

describe("who may use the admin routes", () => {
  it("every route answers 404 for a signed-in person who is not an admin, and changes nothing", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, "u-dana", "dana@example.com");
    for (const [m, p, json] of ADMIN_ROUTES) {
      const r = await as(h, DANA, m, p, json);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.json, `${m} ${p}`).toEqual({ error: "not found" });
    }
    expect((await h.stores.accounts.get("u-dana"))!.capOverrideUsd).toBeNull();
    expect(await h.stores.settings.get()).toBeNull();
    expect(h.audits).toEqual([]);
  });

  it("every route answers 401 when nobody is signed in", async () => {
    const h = makeHarness({ env: ENV });
    for (const [m, p, json] of ADMIN_ROUTES) {
      const r = await h.call(m, p, { who: null, ...(json !== undefined ? { json } : {}) });
      expect(r.status, `${m} ${p}`).toBe(401);
      expect(r.json).toEqual({ error: "sign in first" });
    }
  });

  it("the owner (OWNER_EMAIL) matches the email case-insensitively", async () => {
    const h = makeHarness({ env: { OWNER_EMAIL: "  Owner@Example.com " } });
    const r = await as(h, { who: "u-any", email: "OWNER@example.COM" }, "GET", "/api/admin/me");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ email: "OWNER@example.COM", userId: "u-any", owner: true });
    expect((await as(h, { who: "u-other", email: "owner@example.org" }, "GET", "/api/admin/me")).status).toBe(404);
  });

  it("the owner also matches by userId, with or without an email", async () => {
    const h = makeHarness({ env: { OWNER_EMAIL: "u-owner-id" } });
    for (const email of [null, "someone@example.com"]) {
      const r = await as(h, { who: "u-owner-id", email }, "GET", "/api/admin/me");
      expect(r.status).toBe(200);
      expect(r.json.owner).toBe(true);
    }
    expect((await as(h, { who: "U-OWNER-ID", email: null }, "GET", "/api/admin/me")).status).toBe(404); // userIds are exact
  });

  it("an empty or missing OWNER_EMAIL makes nobody the owner", async () => {
    for (const env of [{ OWNER_EMAIL: "" }, { OWNER_EMAIL: "   " }, {}]) {
      const h = makeHarness({ env });
      expect((await as(h, { who: "u-x", email: "" }, "GET", "/api/admin/me")).status, JSON.stringify(env)).toBe(404);
      expect((await as(h, { who: "", email: null } as Who, "GET", "/api/admin/me")).status).toBe(401);
      expect((await as(h, { who: "u-y", email: null }, "GET", "/api/admin/me")).status).toBe(404);
    }
  });

  it("a stored admin entry grants access by email (any case) or by userId, and removing it revokes", async () => {
    const h = makeHarness({ env: ENV });
    const byId = { who: "u-id-only", email: null };
    expect((await as(h, NOA, "GET", "/api/admin/me")).status).toBe(404);
    expect((await as(h, byId, "GET", "/api/admin/me")).status).toBe(404);

    expect((await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["Noa@Example.com", "u-id-only"] })).status).toBe(
      200,
    );
    const me = await as(h, { who: "u-noa", email: "NOA@EXAMPLE.COM" }, "GET", "/api/admin/me");
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ email: "NOA@EXAMPLE.COM", userId: "u-noa", owner: false });
    expect((await as(h, byId, "GET", "/api/admin/me")).json.owner).toBe(false);
    expect((await as(h, byId, "GET", "/api/admin/people")).status).toBe(200);

    expect((await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["u-id-only"] })).status).toBe(200);
    expect((await as(h, NOA, "GET", "/api/admin/me")).status).toBe(404);
    expect((await as(h, byId, "GET", "/api/admin/me")).status).toBe(200);

    expect((await as(h, OWNER, "PUT", "/api/admin/admins", { admins: [] })).status).toBe(200);
    expect((await as(h, byId, "GET", "/api/admin/me")).status).toBe(404);
  });

  it("an entry stored with capital letters (written by hand in the database) still matches any case of the email", async () => {
    const h = makeHarness({ env: ENV });
    await h.stores.settings.put({
      id: "global",
      userCapUsd: 20,
      orderCapUsd: 20,
      admins: ["Noa@Example.COM"],
      updatedAt: "t",
      updatedBy: null,
    });
    expect((await as(h, NOA, "GET", "/api/admin/me")).status).toBe(200);
    expect((await as(h, { who: "u-noa", email: "NOA@example.com" }, "GET", "/api/admin/me")).status).toBe(200);
  });

  it("an email entry does not match a person with another email, and a userId entry does not match by email", async () => {
    const h = makeHarness({ env: ENV });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com", "u-dana"] });
    expect((await as(h, { who: "u-noa2", email: "noa@example.org" }, "GET", "/api/admin/me")).status).toBe(404);
    expect((await as(h, { who: "u-x", email: "u-dana" }, "GET", "/api/admin/me")).status).toBe(404);
    expect((await as(h, { who: "u-noa", email: null }, "GET", "/api/admin/me")).status).toBe(404);
    expect((await as(h, DANA, "GET", "/api/admin/me")).status).toBe(200); // by userId
  });

  it("an admin who is not the owner may use the admin routes and is told so by /me", async () => {
    const h = makeHarness({ env: ENV });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com"] });
    expect((await as(h, NOA, "GET", "/api/admin/settings")).status).toBe(200);
    expect(
      (await as(h, NOA, "PUT", "/api/admin/admins", { admins: ["noa@example.com", "dana@example.com"] })).status,
    ).toBe(200);
    expect((await as(h, DANA, "GET", "/api/admin/me")).status).toBe(200);
  });
});

describe("GET /api/admin/people", () => {
  it("lists every person with their books, spend, cap and flags, most recently seen first", async () => {
    const h = makeHarness({ env: { ...ENV, USER_CAP_USD: "25" } });
    await h.stores.settings.put({
      id: "global",
      userCapUsd: 18,
      orderCapUsd: 9,
      admins: ["noa@example.com"],
      updatedAt: "t",
      updatedBy: null,
    });
    await seedOrder(h.stores, { id: "fam-aaaaaaaa", ownerId: "u-dana" });
    await seedOrder(h.stores, { id: "fam-bbbbbbbb", ownerId: "u-dana" });
    await spend(h, "fam-aaaaaaaa", 1.25);
    await spend(h, "fam-bbbbbbbb", 0.5);
    await spend(h, "fam-cccccccc", 4);
    await addAccount(h, "u-dana", "dana@example.com", {
      lastSeen: "2026-11-05T00:00:00.000Z",
      orderIds: ["fam-aaaaaaaa", "fam-bbbbbbbb"],
      capOverrideUsd: 40,
    });
    await addAccount(h, "u-noa", "noa@example.com", {
      lastSeen: "2026-11-09T00:00:00.000Z",
      orderIds: ["fam-cccccccc"],
    });
    await addAccount(h, "u-owner", OWNER_EMAIL, {
      lastSeen: "2026-11-01T00:00:00.000Z",
      firstSeen: "2026-10-01T00:00:00.000Z",
    });

    const r = await as(h, OWNER, "GET", "/api/admin/people");
    expect(r.status).toBe(200);
    expect(r.json.map((p: any) => p.userId)).toEqual(["u-noa", "u-dana", "u-owner"]);
    expect(r.json[1]).toEqual({
      userId: "u-dana",
      email: "dana@example.com",
      firstSeen: "2026-11-01T00:00:00.000Z",
      lastSeen: "2026-11-05T00:00:00.000Z",
      books: 2,
      spentUsd: 1.75,
      capUsd: 40,
      capOverrideUsd: 40,
      admin: false,
      owner: false,
      name: null,
      heardFrom: null,
      place: null,
      updatesOptIn: false,
    });
    expect(r.json[0]).toMatchObject({
      books: 1,
      spentUsd: 4,
      capUsd: 18,
      capOverrideUsd: null,
      admin: true,
      owner: false,
    });
    expect(r.json[2]).toMatchObject({ books: 0, spentUsd: 0, capUsd: 18, admin: true, owner: true });
  });

  it("is an empty list before anybody has signed in, and uses the deploy cap while nothing is saved", async () => {
    const h = makeHarness({ env: { ...ENV, USER_CAP_USD: "25" } });
    expect((await as(h, OWNER, "GET", "/api/admin/people")).json).toEqual([]);
    await addAccount(h, "u-dana", "dana@example.com");
    expect((await as(h, OWNER, "GET", "/api/admin/people")).json[0].capUsd).toBe(25);
  });
});

describe("PUT /api/admin/people/{userId}/cap", () => {
  it("sets a number, clears it with null, and answers the updated person", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, "u-dana", "dana@example.com");
    const set = await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 12.5 });
    expect(set.status).toBe(200);
    expect(set.json).toMatchObject({ userId: "u-dana", capOverrideUsd: 12.5, capUsd: 12.5 });
    expect((await h.stores.accounts.get("u-dana"))!.capOverrideUsd).toBe(12.5);
    const cleared = await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json).toMatchObject({ capOverrideUsd: null, capUsd: 20 });
    expect((await h.stores.accounts.get("u-dana"))!.capOverrideUsd).toBeNull();
  });

  it("accepts 0.01 and 500, and rejects 0, negatives, 501, non-numbers and a missing capUsd (400) without changing the person", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, "u-dana", "dana@example.com", { capOverrideUsd: 7 });
    for (const ok of [0.01, 500]) {
      expect((await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: ok })).status, String(ok)).toBe(200);
    }
    await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 7 });
    for (const bad of [0, -1, 501, 500.01, "5", true, [], {}]) {
      const r = await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", {})).status).toBe(400);
    expect((await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", [5])).status).toBe(400);
    expect((await h.stores.accounts.get("u-dana"))!.capOverrideUsd).toBe(7);
  });

  it("an unknown person is 404, a body that is not JSON is 415 or 400", async () => {
    const h = makeHarness({ env: ENV });
    const r = await as(h, OWNER, "PUT", "/api/admin/people/u-nobody/cap", { capUsd: 5 });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("unknown person");
    await addAccount(h, "u-dana", "dana@example.com");
    expect(
      (await h.call("PUT", "/api/admin/people/u-dana/cap", { ...OWNER, body: enc("{}"), type: "text/plain" })).status,
    ).toBe(415);
    expect(
      (await h.call("PUT", "/api/admin/people/u-dana/cap", { ...OWNER, body: enc("{nope"), type: "application/json" }))
        .status,
    ).toBe(400);
  });

  it("a person's cap raised by the admin lets them run again", async () => {
    const h = makeHarness({ env: ENV });
    await seedOrder(h.stores, { id: "fam-aaaaaaaa", ownerId: "u-dana" });
    await spend(h, "fam-aaaaaaaa", 20);
    const id = await h.makeFamilyOrder("u-dana");
    expect((await h.call("POST", `/api/orders/${id}/run`, { who: "u-dana", json: { until: "book" } })).status).toBe(
      402,
    );
    await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 30 });
    expect((await h.call("POST", `/api/orders/${id}/run`, { who: "u-dana", json: { until: "book" } })).status).toBe(
      202,
    );
  });
});

describe("GET /api/admin/people/{userId}/books", () => {
  async function setup() {
    const h = makeHarness({ env: ENV });
    const run = {
      state: "idle",
      status: null,
      until: null,
      startedAt: null,
      finishedAt: null,
      redoPages: null,
      capUsd: null,
      spentUsd: 0,
      error: null,
      instanceId: null,
    } as OrderRecord["run"];
    await seedOrder(h.stores, {
      id: "fam-aaaaaaaa",
      ownerId: "u-dana",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:30:00.000Z",
      step: "summary",
      run,
    });
    await seedOrder(h.stores, {
      id: "fam-bbbbbbbb",
      ownerId: "u-dana",
      createdAt: "2026-12-01T11:00:00.000Z",
      updatedAt: "2026-12-01T11:30:00.000Z",
      step: "delivery",
      run: { ...run, state: "done", status: "done", capUsd: 7 },
    });
    await h.stores.files.put("pdf", "fam-bbbbbbbb", "book.pdf", enc("%PDF-1.4"), "application/pdf");
    await h.stores.files.put("orders", "fam-bbbbbbbb", "book.json", enc("{}"), "application/json");
    await spend(h, "fam-aaaaaaaa", 0.75);
    await spend(h, "fam-bbbbbbbb", 2);
    await spend(h, "fam-gone0000", 3);
    await addAccount(h, "u-dana", "dana@example.com", {
      orderIds: ["fam-aaaaaaaa", "fam-gone0000", "fam-bbbbbbbb", "fam-aaaaaaaa"],
    });
    return h;
  }

  it("lists the person's books newest first with spend, cap and links, deleted books last", async () => {
    const h = await setup();
    const r = await as(h, OWNER, "GET", "/api/admin/people/u-dana/books");
    expect(r.status).toBe(200);
    expect(r.json.map((b: any) => b.orderId)).toEqual(["fam-bbbbbbbb", "fam-aaaaaaaa", "fam-gone0000"]);
    expect(r.json[0]).toEqual({
      orderId: "fam-bbbbbbbb",
      createdAt: "2026-12-01T11:00:00.000Z",
      updatedAt: "2026-12-01T11:30:00.000Z",
      step: "delivery",
      runState: "done",
      runStatus: "done",
      spentUsd: 2,
      capUsd: 7,
      pdfUrl: "/api/orders/fam-bbbbbbbb/pdf",
      readerUrl: "/?order=fam-bbbbbbbb",
      deleted: false,
    });
    expect(r.json[1]).toMatchObject({
      orderId: "fam-aaaaaaaa",
      step: "summary",
      runState: "idle",
      runStatus: null,
      spentUsd: 0.75,
      capUsd: 20,
      pdfUrl: null,
      readerUrl: null,
      deleted: false,
    });
  });

  it("a deleted book is listed with deleted: true and its spend", async () => {
    const h = await setup();
    const gone = (await as(h, OWNER, "GET", "/api/admin/people/u-dana/books")).json.find(
      (b: any) => b.orderId === "fam-gone0000",
    );
    expect(gone).toMatchObject({ deleted: true, spentUsd: 3, pdfUrl: null, readerUrl: null, runState: "deleted" });
  });

  it("a book that was really deleted through the API shows as deleted", async () => {
    const h = makeHarness({ env: ENV });
    const id = await h.makeFamilyOrder("u-dana");
    await spend(h, id, 1);
    await h.call("DELETE", `/api/orders/${id}`, { who: "u-dana" });
    const r = await as(h, OWNER, "GET", "/api/admin/people/u-dana/books");
    expect(r.json).toHaveLength(1);
    expect(r.json[0]).toMatchObject({ orderId: id, deleted: true, spentUsd: 1 });
  });

  it("uses the saved per-book cap when the run has none, and 404s for an unknown person", async () => {
    const h = await setup();
    await h.stores.settings.put({
      id: "global",
      userCapUsd: 20,
      orderCapUsd: 11,
      admins: [],
      updatedAt: "t",
      updatedBy: null,
    });
    const a = (await as(h, OWNER, "GET", "/api/admin/people/u-dana/books")).json.find(
      (b: any) => b.orderId === "fam-aaaaaaaa",
    );
    expect(a.capUsd).toBe(11);
    const r = await as(h, OWNER, "GET", "/api/admin/people/u-nobody/books");
    expect(r.status).toBe(404);
  });

  it("a person with no books gets an empty list", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, "u-noa", "noa@example.com");
    expect((await as(h, OWNER, "GET", "/api/admin/people/u-noa/books")).json).toEqual([]);
  });
});

describe("GET /api/admin/books/{orderId}/costs", () => {
  it("lists the cost log oldest first with only the fields each entry has", async () => {
    const h = makeHarness({ env: ENV });
    await spend(h, "fam-aaaaaaaa", 0.3, "2026-12-01T12:00:03Z");
    await h.stores.costs.add({
      orderId: "fam-aaaaaaaa",
      at: "2026-12-01T12:00:01Z",
      kind: "image",
      model: null,
      images: 2,
      latencyMs: null,
      outcome: "refused",
      usd: 0.08,
    });
    await spend(h, "fam-aaaaaaaa", 0.1, "2026-12-01T12:00:02Z");
    await spend(h, "fam-bbbbbbbb", 9, "2026-12-01T12:00:00Z");
    const r = await as(h, OWNER, "GET", "/api/admin/books/fam-aaaaaaaa/costs");
    expect(r.status).toBe(200);
    expect(r.json.map((c: any) => c.at)).toEqual([
      "2026-12-01T12:00:01Z",
      "2026-12-01T12:00:02Z",
      "2026-12-01T12:00:03Z",
    ]);
    expect(r.json[0]).toEqual({
      at: "2026-12-01T12:00:01Z",
      kind: "image",
      model: null,
      images: 2,
      latencyMs: null,
      outcome: "refused",
      usd: 0.08,
    });
    expect(r.json[1]).toEqual({
      at: "2026-12-01T12:00:02Z",
      kind: "claude",
      model: "m1",
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 12,
      outcome: "ok",
      usd: 0.1,
    });
    expect(r.json.every((c: any) => c.orderId === undefined)).toBe(true);
  });

  it("is an empty list for a book with no entries and 400 for a bad order id", async () => {
    const h = makeHarness({ env: ENV });
    expect((await as(h, OWNER, "GET", "/api/admin/books/fam-zzzzzzzz/costs")).json).toEqual([]);
    expect((await as(h, OWNER, "GET", "/api/admin/books/BAD_ID/costs")).status).toBe(400);
  });
});

describe("/api/admin/settings", () => {
  it("GET answers the deploy fallbacks until settings are saved, then the saved values", async () => {
    const h = makeHarness({ env: { ...ENV, USER_CAP_USD: "14", FAMILY_ORDER_CAP: "9" } });
    expect((await as(h, OWNER, "GET", "/api/admin/settings")).json).toEqual({
      userCapUsd: 14,
      orderCapUsd: 9,
      updatedAt: null,
      source: "defaults",
    });
    h.clock.t += 1000;
    const put = await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 25, orderCapUsd: 6.5 });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({
      userCapUsd: 25,
      orderCapUsd: 6.5,
      updatedAt: "2026-12-01T12:00:01.000Z",
      source: "database",
    });
    expect((await as(h, OWNER, "GET", "/api/admin/settings")).json).toEqual(put.json);
    expect(await h.stores.settings.get()).toMatchObject({ id: "global", userCapUsd: 25, orderCapUsd: 6.5, admins: [] });
  });

  it("PUT validates both amounts (above 0, at most 500) and saves nothing on a 400", async () => {
    const h = makeHarness({ env: ENV });
    const bodies: unknown[] = [
      { userCapUsd: 0, orderCapUsd: 5 },
      { userCapUsd: 5, orderCapUsd: 0 },
      { userCapUsd: -1, orderCapUsd: 5 },
      { userCapUsd: 501, orderCapUsd: 5 },
      { userCapUsd: 5, orderCapUsd: 501 },
      { userCapUsd: "5", orderCapUsd: 5 },
      { userCapUsd: 5 },
      { orderCapUsd: 5 },
      {},
      [],
      { userCapUsd: null, orderCapUsd: 5 },
    ];
    for (const b of bodies)
      expect((await as(h, OWNER, "PUT", "/api/admin/settings", b)).status, JSON.stringify(b)).toBe(400);
    expect(await h.stores.settings.get()).toBeNull();
    expect((await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 500, orderCapUsd: 0.01 })).status).toBe(200);
  });

  it("saving settings keeps the stored admins, and saving admins keeps the caps", async () => {
    const h = makeHarness({ env: ENV });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com"] });
    await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 8, orderCapUsd: 3 });
    expect(await h.stores.settings.get()).toMatchObject({ userCapUsd: 8, orderCapUsd: 3, admins: ["noa@example.com"] });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: [] });
    expect(await h.stores.settings.get()).toMatchObject({ userCapUsd: 8, orderCapUsd: 3, admins: [] });
  });

  it("the first save starts from the deploy fallbacks for the part it does not set", async () => {
    const h = makeHarness({ env: { ...ENV, USER_CAP_USD: "14", FAMILY_ORDER_CAP: "9" } });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com"] });
    expect((await as(h, OWNER, "GET", "/api/admin/settings")).json).toMatchObject({
      userCapUsd: 14,
      orderCapUsd: 9,
      source: "database",
    });
  });

  it("a concurrent change is retried once, then answers 409", async () => {
    let fails = 1;
    const once = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        settings: {
          get: s.settings.get,
          put: async (rec) => {
            if (fails-- > 0) throw new ConflictError();
            return s.settings.put(rec);
          },
        },
      }),
    });
    expect((await as(once, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 5, orderCapUsd: 5 })).status).toBe(200);

    const always = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        settings: {
          get: s.settings.get,
          put: async () => {
            throw new ConflictError();
          },
        },
      }),
    });
    const r = await as(always, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 5, orderCapUsd: 5 });
    expect(r.status).toBe(409);
    expect(always.audits).toEqual([]);
  });

  it("a cap change retries once on a stale account, then answers 409 and keeps the old cap", async () => {
    const sw = { fails: 0 };
    const h = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        accounts: {
          ...s.accounts,
          put: async (a) => {
            if (sw.fails > 0) {
              sw.fails--;
              throw new ConflictError();
            }
            return s.accounts.put(a);
          },
        },
      }),
    });
    await addAccount(h, "u-dana", "dana@example.com");
    sw.fails = 1;
    expect((await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 9 })).status).toBe(200);
    sw.fails = 2;
    const r = await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 11 });
    expect(r.status).toBe(409);
    expect((await h.stores.accounts.get("u-dana"))!.capOverrideUsd).toBe(9);
  });
});

describe("stores that fail or change under an admin write", () => {
  it("a person who vanishes during a cap change answers 404, never 500", async () => {
    const gone = { v: false, armed: false };
    const h = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        accounts: {
          ...s.accounts,
          get: async (id) => (gone.v ? null : s.accounts.get(id)),
          put: async (a) => {
            if (!gone.armed) return s.accounts.put(a);
            gone.v = true;
            throw new NotFoundError();
          },
        },
      }),
    });
    await addAccount(h, "u-dana", "dana@example.com");
    gone.armed = true;
    const r = await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 9 });
    expect(r.status).toBe(404);
    expect(h.errors).toEqual([]);
  });

  it("settings that vanish during a save are created again (200)", async () => {
    let first = true;
    const h = makeHarness({
      env: ENV,
      wrapStores: (s) => ({
        ...s,
        settings: {
          get: s.settings.get,
          put: async (rec) => {
            if (first) {
              first = false;
              throw new NotFoundError();
            }
            return s.settings.put(rec);
          },
        },
      }),
    });
    expect((await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 7, orderCapUsd: 4 })).status).toBe(200);
    expect(await h.stores.settings.get()).toMatchObject({ userCapUsd: 7, orderCapUsd: 4 });
  });

  it("a settings store that is down does not lock the owner out of the admin routes (env defaults are used)", async () => {
    const boom = new Error("settings store is down");
    const h = makeHarness({
      env: { ...ENV, USER_CAP_USD: "14", FAMILY_ORDER_CAP: "9" },
      wrapStores: (s) => ({
        ...s,
        settings: {
          get: async () => {
            throw boom;
          },
          put: async () => {
            throw boom;
          },
        },
      }),
    });
    const me = await as(h, OWNER, "GET", "/api/admin/me");
    expect(me.status).toBe(200);
    expect(me.json.owner).toBe(true);
    const settings = await as(h, OWNER, "GET", "/api/admin/settings");
    expect(settings.json).toEqual({ userCapUsd: 14, orderCapUsd: 9, updatedAt: null, source: "defaults" });
    expect(h.errors).toContain(boom);
    expect((await as(h, DANA, "GET", "/api/admin/me")).status).toBe(404);
  });
});

describe("/api/admin/admins", () => {
  it("GET answers the owner as set and the stored entries", async () => {
    const h = makeHarness({ env: ENV });
    expect((await as(h, OWNER, "GET", "/api/admin/admins")).json).toEqual({ owner: OWNER_EMAIL, admins: [] });
    const none = makeHarness({ env: { OWNER_EMAIL: "u-owner" } });
    expect((await as(none, OWNER, "GET", "/api/admin/admins")).json).toEqual({ owner: "u-owner", admins: [] });
  });

  it("PUT lower-cases emails, keeps userIds exact, trims, drops repeats and never stores the owner", async () => {
    const h = makeHarness({ env: ENV });
    const r = await as(h, OWNER, "PUT", "/api/admin/admins", {
      admins: [
        "  Noa@Example.COM ",
        "noa@example.com",
        "User-ID-Mixed",
        "User-ID-Mixed",
        "OWNER@example.com",
        OWNER_EMAIL,
        "dana@example.com",
      ],
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ owner: OWNER_EMAIL, admins: ["noa@example.com", "User-ID-Mixed", "dana@example.com"] });
    expect((await as(h, OWNER, "GET", "/api/admin/admins")).json.admins).toEqual([
      "noa@example.com",
      "User-ID-Mixed",
      "dana@example.com",
    ]);
    expect((await h.stores.settings.get())!.admins).toEqual(["noa@example.com", "User-ID-Mixed", "dana@example.com"]);
  });

  it("an owner given as a userId is not stored either, and the owner stays admin after an empty list", async () => {
    const h = makeHarness({ env: { OWNER_EMAIL: "u-owner" } });
    const r = await as(h, { who: "u-owner", email: null }, "PUT", "/api/admin/admins", {
      admins: ["u-owner", "x@example.com"],
    });
    expect(r.json.admins).toEqual(["x@example.com"]);
    await as(h, { who: "u-owner", email: null }, "PUT", "/api/admin/admins", { admins: [] });
    expect((await as(h, { who: "u-owner", email: null }, "GET", "/api/admin/me")).status).toBe(200);
  });

  it("PUT takes 50 entries but not 51 (400)", async () => {
    const h = makeHarness({ env: ENV });
    const many = (n: number) => Array.from({ length: n }, (_, i) => `person${i}@example.com`);
    expect((await as(h, OWNER, "PUT", "/api/admin/admins", { admins: many(50) })).json.admins).toHaveLength(50);
    const r = await as(h, OWNER, "PUT", "/api/admin/admins", { admins: many(51) });
    expect(r.status).toBe(400);
    expect((await as(h, OWNER, "GET", "/api/admin/admins")).json.admins).toHaveLength(50);
  });

  it("PUT rejects a body that is not a list of 1 to 200 character strings (400) and saves nothing", async () => {
    const h = makeHarness({ env: ENV });
    const bad: unknown[] = [
      {},
      { admins: "noa@example.com" },
      { admins: [""] },
      { admins: ["  "] },
      { admins: [5] },
      { admins: [null] },
      { admins: ["a".repeat(201)] },
      [],
    ];
    for (const b of bad)
      expect((await as(h, OWNER, "PUT", "/api/admin/admins", b)).status, JSON.stringify(b)).toBe(400);
    expect(await h.stores.settings.get()).toBeNull();
    expect((await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["a".repeat(200)] })).status).toBe(200);
  });
});

describe("what an admin may read of another person's book", () => {
  async function setup() {
    const h = makeHarness({ env: ENV });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com"] });
    const id = await h.makeFamilyOrder("u-dana");
    await h.stores.files.put("pdf", id, "book.pdf", enc("%PDF-1.4 test"), "application/pdf");
    await h.stores.files.put("orders", id, "book.json", enc('{"title":"The Test Family"}'), "application/json");
    await h.stores.files.put("orders", id, "images/p01.png", PNG, "image/png");
    await h.stores.files.put("orders", id, "coloring/c01.png", PNG, "image/png");
    await h.stores.files.put("work", id, "sheets/ima.png", PNG, "image/png");
    await h.stores.files.put("work", id, "images/p02.png", PNG, "image/png");
    await h.stores.files.put("photos", id, "ima/1.jpg", JPG, "image/jpeg");
    return { h, id };
  }
  const DANA_ID = { who: "u-dana", email: "dana@example.com" };
  const READS = (id: string): Array<[string, string]> => [
    ["order view", `/api/orders/${id}`],
    ["pdf", `/api/orders/${id}/pdf`],
    ["book json", `/api/orders/${id}/book/book.json`],
    ["book image", `/api/orders/${id}/book/images/p01.png`],
    ["images", `/api/orders/${id}/files/images/p01.png`],
    ["coloring", `/api/orders/${id}/files/coloring/c01.png`],
    ["sheets", `/api/orders/${id}/files/sheets/ima.png`],
    ["masters", `/api/orders/${id}/files/masters/p02.png`],
  ];

  it("an admin reads the order view, the PDF, the book and the drawn pictures", async () => {
    const { h, id } = await setup();
    const view = await as(h, NOA, "GET", `/api/orders/${id}`);
    expect(view.status).toBe(200);
    expect(view.json.orderId).toBe(id);
    expect(view.json.pdfUrl).toBe(`/api/orders/${id}/pdf`);
    expect(view.json.readerUrl).toBe(`/?order=${id}`);
    const pdf = await as(h, NOA, "GET", `/api/orders/${id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(dec(pdf.body)).toBe("%PDF-1.4 test");
    for (const [what, p] of READS(id)) expect((await as(h, NOA, "GET", p)).status, what).toBe(200);
    expect((await as(h, NOA, "GET", `/api/orders/${id}/files/images/p01.png`)).headers["content-type"]).toBe(
      "image/png",
    );
  });

  it("the book's owner reads all of it, and another signed-in person who is not an admin gets 404 for all of it", async () => {
    const { h, id } = await setup();
    for (const [what, p] of READS(id)) {
      expect((await as(h, DANA_ID, "GET", p)).status, `owner ${what}`).toBe(200);
      const other = await as(h, { who: "u-carol", email: "carol@example.com" }, "GET", p);
      expect(other.status, `other ${what}`).toBe(404);
    }
  });

  it("an admin does not get the family photos (404) while the owner does", async () => {
    const { h, id } = await setup();
    const p = `/api/orders/${id}/files/photos/ima-1.jpg`;
    expect((await as(h, NOA, "GET", p)).status).toBe(404);
    expect((await as(h, OWNER, "GET", p)).status).toBe(404);
    const mine = await as(h, DANA_ID, "GET", p);
    expect(mine.status).toBe(200);
    expect(mine.headers["content-type"]).toBe("image/jpeg");
  });

  it("every write on another person's book is refused for an admin and leaves the book untouched", async () => {
    const { h, id } = await setup();
    const before = await h.stores.orders.get(id);
    const writes: Array<[string, string, string, Record<string, unknown>, number]> = [
      [
        "PUT family",
        "PUT",
        `/api/orders/${id}/family`,
        { json: { people: [{ id: "x", name: "X", role: "child", ageGroup: "child-6-9", mode: "described" }] } },
        404,
      ],
      ["PUT photo", "PUT", `/api/orders/${id}/photos/ima/2`, { type: "image/png", body: PNG }, 404],
      ["DELETE photo", "DELETE", `/api/orders/${id}/photos/ima/1`, {}, 404],
      ["PUT step", "PUT", `/api/orders/${id}/step`, { json: { step: "summary" } }, 404],
      ["PUT description", "PUT", `/api/orders/${id}/descriptions/ima`, { json: { description: "kind eyes" } }, 404],
      ["POST run", "POST", `/api/orders/${id}/run`, { json: { until: "book" } }, 404],
      ["DELETE order", "DELETE", `/api/orders/${id}`, {}, 403],
    ];
    for (const [what, m, p, opts, status] of writes) {
      const r = await h.call(m, p, { who: NOA.who, email: NOA.email, ...opts });
      expect(r.status, what).toBe(status);
    }
    expect(await h.stores.orders.get(id)).toEqual(before);
    expect(h.workflow.started).toEqual([]);
    expect(await h.stores.files.get("photos", id, "ima/1.jpg")).not.toBeNull();
    expect(await h.stores.files.get("photos", id, "ima/2.png")).toBeNull();
  });

  it("the admin's own books are still theirs: an admin can write to their own order", async () => {
    const { h } = await setup();
    const mine = await h.makeFamilyOrder(NOA.who);
    const r = await as(h, NOA, "PUT", `/api/orders/${mine}/step`, { step: "photos" });
    expect(r.status).toBe(204);
  });
});

describe("audit entries of admin writes", () => {
  it("record the action, no order, a hashed userId and no email", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, "u-dana", "dana@example.com");
    await as(h, OWNER, "PUT", "/api/admin/people/u-dana/cap", { capUsd: 9 });
    await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 9, orderCapUsd: 9 });
    await as(h, OWNER, "PUT", "/api/admin/admins", { admins: ["noa@example.com"] });
    expect(h.audits.map((a) => a.action)).toEqual(["admin.cap", "admin.settings", "admin.admins"]);
    const hash = createHash("sha256").update(OWNER.who).digest("hex");
    for (const a of h.audits) {
      expect(a.orderId).toBeNull();
      expect(a.userHash).toBe(hash);
      expect(Object.keys(a).sort()).toEqual(["action", "at", "orderId", "userHash"]);
    }
    const text = JSON.stringify(h.audits);
    for (const secret of ["example.com", "noa@", "dana", OWNER.who]) expect(text).not.toContain(secret);
  });

  it("reads and refused writes leave no audit entry", async () => {
    const h = makeHarness({ env: ENV });
    await as(h, OWNER, "GET", "/api/admin/people");
    await as(h, OWNER, "GET", "/api/admin/settings");
    await as(h, OWNER, "PUT", "/api/admin/settings", { userCapUsd: 0, orderCapUsd: 5 });
    await as(h, DANA, "PUT", "/api/admin/admins", { admins: ["dana@example.com"] });
    expect(h.audits).toEqual([]);
  });
});
