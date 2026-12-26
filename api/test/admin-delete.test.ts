// DELETE /api/admin/orders/{id} and DELETE /api/admin/people/{userId} (docs/family-book/ux-api.md § Admin API), and the
// sign-in that follows a filled profile. Synthetic people only.
import { afterAll, describe, expect, it } from "vitest";
import { codeIdOf, emailRateIdOf } from "../src/auth/codes.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import type { Stores } from "../src/ports.js";
import { cleanTempRoots, enc, type Harness, makeHarness, must, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.test" };
const BOSS = { who: "u-boss", email: "boss@example.test" };
const ADA = { who: "u-ada", email: "ada@example.test" };
// biome-ignore lint/style/useNamingConvention: environment variable name
const ENV = { OWNER_EMAIL: OWNER.email };
const ORDER = "fam-aaaaaaaa";
const ORDER2 = "fam-bbbbbbbb";
const AREAS = ["photos", "work", "orders", "pdf"] as const;

type Who = { who: string; email: string | null };
const delOrder = (h: Harness, id: string, w: Who = OWNER) =>
  h.call("DELETE", `/api/admin/orders/${id}`, { who: w.who, email: w.email });
const delPerson = (h: Harness, userId: string, confirmEmail: unknown, w: Who = OWNER) =>
  h.call("DELETE", `/api/admin/people/${userId}`, { who: w.who, email: w.email, json: { confirmEmail } });

async function addAccount(h: Harness, id: string, email: string | null, orderIds: string[] = []) {
  await h.stores.accounts.put({
    id,
    email,
    firstSeen: "2026-11-01T00:00:00.000Z",
    lastSeen: "2026-11-02T00:00:00.000Z",
    orderIds,
    capOverrideUsd: null,
  });
}

async function addOrder(h: Harness, id: string, ownerId: string) {
  await seedOrder(h.stores, { id, ownerId });
  for (const area of AREAS) await h.stores.files.put(area, id, "f.txt", enc("x"), "text/plain");
  await h.stores.costs.add({
    orderId: id,
    at: "2026-12-01T11:00:00Z",
    kind: "claude",
    model: "m",
    latencyMs: 1,
    outcome: "ok",
    usd: 2,
  });
}

const filesOf = async (h: Harness, id: string) =>
  (await Promise.all(AREAS.map((a) => h.stores.files.list(a, id)))).flat().length;

async function addThread(h: Harness, id: string, ownerId: string) {
  await h.stores.support.create({
    id,
    ownerId,
    ownerEmail: ADA.email,
    subject: "Help",
    orderId: null,
    status: "open",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    entries: [],
    customerReadAt: null,
    adminReadAt: null,
    assignee: null,
  });
}

const soon = () => new Date(Date.now() + 600_000).toISOString();

/** Ada with two orders, two threads, a session, a login code and a send-rate window; a bystander with one of each. */
async function seedAda(h: Harness) {
  await addAccount(h, ADA.who, "Ada@Example.test", [ORDER]);
  await addOrder(h, ORDER, ADA.who);
  await addOrder(h, ORDER2, ADA.who); // not in orderIds: found by owner
  await addThread(h, "a".repeat(30), ADA.who);
  await addThread(h, "b".repeat(30), ADA.who);
  await addAccount(h, "u-bo", "bo@example.test", ["fam-cccccccc"]);
  await addOrder(h, "fam-cccccccc", "u-bo");
  await addThread(h, "c".repeat(30), "u-bo");
  for (const [id, userId] of [
    ["1".repeat(64), ADA.who],
    ["2".repeat(64), "u-bo"],
  ] as const)
    await must(h.stores.sessions).create({
      id,
      userId,
      email: ADA.email,
      createdAt: "2026-12-01T00:00:00.000Z",
      expiresAt: soon(),
      ttl: 600,
    });
  for (const email of [ADA.email, "bo@example.test"]) {
    await must(h.stores.codes).put({
      id: codeIdOf(email),
      codeHash: "h",
      salt: "s",
      expiresAt: soon(),
      tries: 0,
      ttl: 600,
    });
    await must(h.stores.codes).put({
      id: emailRateIdOf(email),
      windowStart: new Date().toISOString(),
      count: 1,
      lastAt: new Date().toISOString(),
      expiresAt: soon(),
      ttl: 600,
    } as never);
  }
}

async function expectAdaGone(h: Harness) {
  expect(await h.stores.accounts.get(ADA.who)).toBeNull();
  for (const id of [ORDER, ORDER2]) {
    expect(await h.stores.orders.get(id), id).toBeNull();
    expect(await filesOf(h, id), id).toBe(0);
    expect(await h.stores.costs.listByOrder(id), id).toEqual([]);
  }
  expect(await h.stores.support.listByOwner(ADA.who)).toEqual([]);
  expect(await must(h.stores.sessions).get("1".repeat(64))).toBeNull();
  expect(await must(h.stores.codes).get(codeIdOf(ADA.email))).toBeNull();
  expect(await must(h.stores.codes).get(emailRateIdOf(ADA.email))).toBeNull();
}

async function expectAdaKept(h: Harness) {
  expect(await h.stores.accounts.get(ADA.who)).not.toBeNull();
  expect(await h.stores.orders.get(ORDER)).not.toBeNull();
  expect(await filesOf(h, ORDER)).toBe(4);
  expect(await h.stores.costs.listByOrder(ORDER)).toHaveLength(1);
  expect(await h.stores.support.listByOwner(ADA.who)).toHaveLength(2);
  expect(await must(h.stores.sessions).get("1".repeat(64))).not.toBeNull();
  expect(await must(h.stores.codes).get(codeIdOf(ADA.email))).not.toBeNull();
}

describe("DELETE /api/admin/orders/{orderId}", () => {
  it("204: removes the record and files, keeps the cost entries and the owner's orderIds, and audits", async () => {
    const h = makeHarness({ env: ENV });
    await addAccount(h, ADA.who, ADA.email, [ORDER]);
    await addOrder(h, ORDER, ADA.who);
    await addOrder(h, ORDER2, ADA.who);
    expect(await filesOf(h, ORDER)).toBe(4);
    const r = await delOrder(h, ORDER);
    expect(r.status).toBe(204);
    expect(await h.stores.orders.get(ORDER)).toBeNull();
    expect(await filesOf(h, ORDER)).toBe(0);
    expect(await filesOf(h, ORDER2)).toBe(4);
    expect(await h.stores.costs.listByOrder(ORDER)).toHaveLength(1);
    expect(must(await h.stores.accounts.get(ADA.who)).orderIds).toEqual([ORDER]);
    expect(h.audits.map((a) => [a.action, a.orderId])).toEqual([["admin.order.delete", ORDER]]);
  });

  it("404 for an unknown or malformed id, and a second delete is 404", async () => {
    const h = makeHarness({ env: ENV });
    await addOrder(h, ORDER, ADA.who);
    for (const id of ["fam-zzzzzzzz", "BAD_ID"]) expect((await delOrder(h, id)).status, id).toBe(404);
    expect((await delOrder(h, ORDER)).status).toBe(204);
    expect((await delOrder(h, ORDER)).status).toBe(404);
  });

  it("409 while a run is running, removing nothing", async () => {
    const h = makeHarness({ env: ENV });
    await addOrder(h, ORDER, ADA.who);
    const o = must(await h.stores.orders.get(ORDER));
    await h.stores.orders.put({ ...o, run: { ...o.run, state: "running", instanceId: "inst-1" } });
    const r = await delOrder(h, ORDER);
    expect(r.status).toBe(409);
    expect(await h.stores.orders.get(ORDER)).not.toBeNull();
    expect(await filesOf(h, ORDER)).toBe(4);
    expect(h.audits).toEqual([]);
  });

  it("a run whose workflow has ended does not block the order delete or the person erase", async () => {
    const h = makeHarness({ env: ENV });
    await seedAda(h);
    for (const id of [ORDER, ORDER2]) {
      const o = must(await h.stores.orders.get(id));
      await h.stores.orders.put({ ...o, run: { ...o.run, state: "running", instanceId: "inst-1" } });
    }
    h.workflow.statusValue = "done";
    expect((await delOrder(h, ORDER)).status).toBe(204);
    expect((await delPerson(h, ADA.who, ADA.email)).status).toBe(200);
  });

  it("404 for a signed-in non-admin (even the order's owner), 401 signed out; nothing removed", async () => {
    const h = makeHarness({ env: ENV });
    await addOrder(h, ORDER, ADA.who);
    expect((await delOrder(h, ORDER, ADA)).status).toBe(404);
    expect((await h.call("DELETE", `/api/admin/orders/${ORDER}`, { who: null })).status).toBe(401);
    expect(await filesOf(h, ORDER)).toBe(4);
    expect(await h.stores.orders.get(ORDER)).not.toBeNull();
  });
});

describe("DELETE /api/admin/people/{userId}", () => {
  it("200 with the counts, and removes only that person's orders, files, costs, threads, sessions, code, rate and account", async () => {
    const h = makeHarness({ env: ENV });
    await seedAda(h);
    const r = await delPerson(h, ADA.who, "  ADA@example.TEST ");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ userId: ADA.who, orders: 2, threads: 2 });
    await expectAdaGone(h);
    expect(await h.stores.accounts.get("u-bo")).not.toBeNull();
    expect(await filesOf(h, "fam-cccccccc")).toBe(4);
    expect(await h.stores.costs.listByOrder("fam-cccccccc")).toHaveLength(1);
    expect(await h.stores.support.listByOwner("u-bo")).toHaveLength(1);
    expect(await must(h.stores.sessions).get("2".repeat(64))).not.toBeNull();
    expect(await must(h.stores.codes).get(codeIdOf("bo@example.test"))).not.toBeNull();
    expect(await must(h.stores.codes).get(emailRateIdOf("bo@example.test"))).not.toBeNull();
    expect(h.audits.map((a) => a.action)).toEqual(["admin.person.delete"]);
    expect(JSON.stringify(h.audits)).not.toContain("example.test");
  });

  it("400 for a wrong, missing or non-string confirmEmail; nothing is removed", async () => {
    const h = makeHarness({ env: ENV });
    await seedAda(h);
    for (const bad of ["bo@example.test", "", undefined, 7, ["ada@example.test"], { email: ADA.email }, null]) {
      const r = await delPerson(h, ADA.who, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    await expectAdaKept(h);
    expect(h.audits).toEqual([]);
  });

  it("403 for the owner, a stored admin and oneself, before the email is checked", async () => {
    const h = makeHarness({ env: ENV });
    await h.stores.settings.put({
      id: "global",
      userCapUsd: 20,
      orderCapUsd: 20,
      admins: [BOSS.email, "admin2@example.test"],
      updatedAt: "2026-12-01T00:00:00.000Z",
      updatedBy: null,
    });
    await addAccount(h, OWNER.who, OWNER.email);
    await addAccount(h, "u-admin2", "admin2@example.test");
    // signed in as an admin under another address than the stored account: only the "yourself" rule covers it
    await addAccount(h, BOSS.who, "old-boss@example.test");
    for (const [id, email, caller] of [
      [OWNER.who, OWNER.email, BOSS],
      ["u-admin2", "admin2@example.test", OWNER],
      [BOSS.who, "old-boss@example.test", BOSS],
    ] as const) {
      const r = await delPerson(h, id, email, caller);
      expect(r.status, id).toBe(403);
      expect(await h.stores.accounts.get(id), id).not.toBeNull();
    }
    expect((await delPerson(h, "u-admin2", "wrong@example.test")).status).toBe(403);
  });

  it("404 for an unknown person and for a non-admin caller", async () => {
    const h = makeHarness({ env: ENV });
    await seedAda(h);
    expect((await delPerson(h, "u-nobody", ADA.email)).status).toBe(404);
    expect((await delPerson(h, ADA.who, ADA.email, ADA)).status).toBe(404);
    await expectAdaKept(h);
  });

  it("409 while one of the orders is running, removing nothing", async () => {
    const h = makeHarness({ env: ENV });
    await seedAda(h);
    const o = must(await h.stores.orders.get(ORDER2));
    await h.stores.orders.put({ ...o, run: { ...o.run, state: "running", instanceId: "inst-1" } });
    const r = await delPerson(h, ADA.who, ADA.email);
    expect(r.status).toBe(409);
    await expectAdaKept(h);
    expect(await filesOf(h, ORDER2)).toBe(4);
    expect(h.audits).toEqual([]);
  });

  it("a second run after a failure part way finishes the erase", async () => {
    let fail = true;
    const h = makeHarness({
      env: ENV,
      wrapStores: (s: Stores) => ({
        ...s,
        sessions: {
          ...must(s.sessions),
          deleteByUser: (id: string) => {
            if (fail) throw new Error("store down");
            return must(s.sessions).deleteByUser(id);
          },
        },
      }),
    });
    await seedAda(h);
    const first = await delPerson(h, ADA.who, ADA.email);
    expect(first.status).toBe(500);
    // part way: the orders are gone, the account is still there to run it again
    expect(await h.stores.orders.get(ORDER)).toBeNull();
    expect(await h.stores.accounts.get(ADA.who)).not.toBeNull();
    fail = false;
    const second = await delPerson(h, ADA.who, ADA.email);
    expect(second.status).toBe(200);
    expect(second.json).toEqual({ userId: ADA.who, orders: 0, threads: 0 });
    await expectAdaGone(h);
  });
});

describe("POST /api/auth/verify with a saved profile", () => {
  it("answers needsProfile true before the profile and false after it", async () => {
    const email = createFakeEmailSender();
    const h = makeHarness({ env: ENV, email });
    h.clock.t = Date.now(); // the fs stores expire codes against the real clock
    const signIn = async () => {
      h.clock.t += 31_000;
      expect((await h.call("POST", "/api/auth/start", { who: null, json: { email: ADA.email } })).status).toBe(202);
      const code = must(/\b(\d{6})\b/.exec(must(email.sent.at(-1)).text))[1];
      return h.call("POST", "/api/auth/verify", { who: null, json: { email: ADA.email, code } });
    };
    const first = await signIn();
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ profile: null, needsProfile: true });
    const userId = must(await must(h.stores.accounts.findByEmail).call(h.stores.accounts, ADA.email)).id;
    expect((await h.call("PUT", "/api/auth/profile", { who: userId, json: { name: "Ada" } })).status).toBe(200);
    const again = await signIn();
    expect(again.status).toBe(200);
    expect(again.json.needsProfile).toBe(false);
    expect(again.json.profile.name).toBe("Ada");
  });
});
