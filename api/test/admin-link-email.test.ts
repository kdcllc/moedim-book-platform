// PUT /api/admin/people/{userId}/email (docs/family-book/ux-api.md § Admin API): the owner links a sign-in email to an
// account whose stored email is not an address, and that person's next code sign-in finds the account.
// Through the core handler over fs stores in a temp dir; synthetic people only.
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { AUTH_COOKIE } from "../src/auth/ports.js";
import { newUserIdOf } from "../src/auth/routes.js";
import { selectPrincipalReader } from "../src/core/auth.js";
import { createCoreHandler } from "../src/core/handler.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import {
  type AccountRecord,
  type AuditEntry,
  ConflictError,
  type CoreRequest,
  type Stores,
  type Workflow,
} from "../src/ports.js";
import { cleanTempRoots, enc, type Harness, makeHarness, seedHanukkah, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const OWNER_EMAIL = "owner@example.com";
const OWNER = { who: "u-owner", email: OWNER_EMAIL };
const NOA = { who: "u-noa", email: "noa@example.com" }; // an admin who is not the owner
const DANA = { who: "u-dana", email: "dana@example.com" }; // signed in, not an admin
const ENV = { OWNER_EMAIL };
const OLD = "entra-old-1";
const LINK = (id: string) => `/api/admin/people/${id}/email`;
const BAD_EMAIL = "enter a valid email address";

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

/** A harness with NOA stored as an admin and the old account (no email, one book). */
async function setup(
  over: Partial<AccountRecord> = {},
  opts: Parameters<typeof makeHarness>[0] = {},
): Promise<Harness> {
  const h = makeHarness({ env: ENV, ...opts });
  await h.stores.settings.put({
    id: "global",
    userCapUsd: 20,
    orderCapUsd: 20,
    admins: ["noa@example.com"],
    updatedAt: "t",
    updatedBy: null,
  });
  await addAccount(h, OLD, null, { orderIds: ["fam-old00001"], ...over });
  return h;
}

const emailOf = async (h: Harness, id: string) => (await h.stores.accounts.get(id))!.email;

describe("PUT /api/admin/people/{userId}/email: the owner links", () => {
  it("stores the trimmed, lower-cased email, adds an admin.email audit and answers the person view", async () => {
    const h = await setup();
    const r = await as(h, OWNER, "PUT", LINK(OLD), { email: "  Dana.Levi@Example.TEST " });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      userId: OLD,
      email: "dana.levi@example.test",
      firstSeen: "2026-11-01T00:00:00.000Z",
      lastSeen: "2026-11-02T00:00:00.000Z",
      books: 1,
      spentUsd: 0,
      capUsd: 20,
      capOverrideUsd: null,
      admin: false,
      owner: false,
      name: null,
      heardFrom: null,
      place: null,
      updatesOptIn: false,
    });
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
    expect(h.audits).toEqual([
      { at: "2026-12-01T12:00:00.000Z", action: "admin.email", orderId: null, userHash: sha(OWNER.who) },
    ]);
    // the people list shows it too
    const list = (await as(h, OWNER, "GET", "/api/admin/people")).json;
    expect(list.find((p: any) => p.userId === OLD).email).toBe("dana.levi@example.test");
  });

  it("an account whose stored email is a display name (no @) can be linked", async () => {
    const h = await setup({ email: "Dana Levi" });
    const r = await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(200);
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
  });

  it("a stored account without email and orderIds is listed and can be linked (never a 500)", async () => {
    const h = await setup();
    await h.stores.accounts.put({
      id: "entra-bare",
      firstSeen: "2026-11-01T00:00:00.000Z",
      lastSeen: "2026-11-02T00:00:00.000Z",
      capOverrideUsd: null,
    } as unknown as AccountRecord);
    const list = await as(h, OWNER, "GET", "/api/admin/people");
    expect(list.status).toBe(200);
    expect(list.json.find((p: any) => p.userId === "entra-bare")).toMatchObject({ email: null, books: 0, spentUsd: 0 });
    const r = await as(h, OWNER, "PUT", LINK("entra-bare"), { email: "bare@example.test" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ userId: "entra-bare", email: "bare@example.test", books: 0 });
    // the same record as "the other account" counts as one without books
    await h.stores.accounts.put({
      id: "entra-bare-2",
      email: "dana.levi@example.test",
      firstSeen: "t",
      lastSeen: "t",
      capOverrideUsd: null,
    } as unknown as AccountRecord);
    expect((await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" })).status).toBe(200);
    expect(h.errors).toEqual([]);
  });

  it("the owner matched by userId (OWNER_EMAIL is a userId) may link too", async () => {
    const h = await setup({}, { env: { OWNER_EMAIL: "u-owner" } });
    expect(
      (await as(h, { who: "u-owner", email: null }, "PUT", LINK(OLD), { email: "dana.levi@example.test" })).status,
    ).toBe(200);
  });
});

describe("PUT /api/admin/people/{userId}/email: who may link", () => {
  it("an admin who is not the owner gets 403 and nothing changes", async () => {
    const h = await setup();
    expect((await as(h, NOA, "GET", "/api/admin/me")).status).toBe(200); // NOA really is an admin
    const r = await as(h, NOA, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: "only the owner can link a sign-in email" });
    // 403 comes before the body and the person are checked
    expect((await as(h, NOA, "PUT", LINK(OLD), { email: "nope" })).status).toBe(403);
    expect((await as(h, NOA, "PUT", LINK("u-nobody"), { email: "dana.levi@example.test" })).status).toBe(403);
    expect(await emailOf(h, OLD)).toBeNull();
    expect(h.audits).toEqual([]);
  });

  it("a signed-in person who is not an admin gets 404 not found, and nobody signed in gets 401", async () => {
    const h = await setup();
    const r = await as(h, DANA, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: "not found" });
    const out = await h.call("PUT", LINK(OLD), { who: null, json: { email: "dana.levi@example.test" } });
    expect(out.status).toBe(401);
    expect(out.json).toEqual({ error: "sign in first" });
    expect(await emailOf(h, OLD)).toBeNull();
    expect(h.audits).toEqual([]);
  });
});

describe("PUT /api/admin/people/{userId}/email: refusals", () => {
  it("a body that is not an object or an email that is not valid is 400 and saves nothing", async () => {
    const h = await setup();
    const bad: unknown[] = [
      {},
      [],
      "dana@example.test",
      { email: null },
      { email: 5 },
      { email: "" },
      { email: "ab" },
      { email: "no-at-sign" },
      { email: "a@b@c" },
      { email: "sp ace@example.test" },
      { email: `${"a".repeat(250)}@x.io` },
      { mail: "dana@example.test" },
    ];
    for (const b of bad) {
      const r = await as(h, OWNER, "PUT", LINK(OLD), b);
      expect(r.status, JSON.stringify(b)).toBe(400);
      expect(r.json, JSON.stringify(b)).toEqual({ error: BAD_EMAIL });
    }
    // 400 comes before 404
    expect((await as(h, OWNER, "PUT", LINK("u-nobody"), { email: "nope" })).status).toBe(400);
    // a body that is not JSON
    expect((await h.call("PUT", LINK(OLD), { ...OWNER, body: enc("{}"), type: "text/plain" })).status).toBe(415);
    expect((await h.call("PUT", LINK(OLD), { ...OWNER, body: enc("{nope"), type: "application/json" })).status).toBe(
      400,
    );
    expect(await emailOf(h, OLD)).toBeNull();
    expect(h.audits).toEqual([]);
  });

  it("an unknown person is 404 unknown person", async () => {
    const h = await setup();
    const r = await as(h, OWNER, "PUT", LINK("u-nobody"), { email: "dana.levi@example.test" });
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: "unknown person" });
    expect(await h.stores.accounts.get("u-nobody")).toBeNull();
    expect(h.audits).toEqual([]);
  });

  it("an account that already has an address is 409 and keeps it, also for the same address again", async () => {
    const h = await setup({ email: "Old.Address@Example.test" });
    for (const email of ["dana.levi@example.test", "old.address@example.test"]) {
      const r = await as(h, OWNER, "PUT", LINK(OLD), { email });
      expect(r.status, email).toBe(409);
      expect(r.json).toEqual({ error: "this person already has a sign-in email" });
    }
    expect(await emailOf(h, OLD)).toBe("Old.Address@Example.test");
    expect(h.audits).toEqual([]);
  });

  it("a linked address cannot be changed by a second link (409)", async () => {
    const h = await setup();
    expect((await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" })).status).toBe(200);
    expect((await as(h, OWNER, "PUT", LINK(OLD), { email: "someone.else@example.test" })).status).toBe(409);
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
    expect(h.audits.map((a) => a.action)).toEqual(["admin.email"]);
  });

  it("another account with books that has the email (any case) is 409 and nothing changes", async () => {
    const h = await setup();
    await addAccount(h, "u-other", "Dana.Levi@Example.test", { orderIds: ["fam-other001"] });
    const r = await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ error: "another account with books already uses this email" });
    expect(await emailOf(h, OLD)).toBeNull();
    expect(await emailOf(h, "u-other")).toBe("Dana.Levi@Example.test");
    expect(h.audits).toEqual([]);
  });

  it("another account WITHOUT books that has the email does not stop the link (200)", async () => {
    const h = await setup();
    await addAccount(h, "u-empty", "dana.levi@example.test");
    const r = await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(200);
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
    expect(await emailOf(h, "u-empty")).toBe("dana.levi@example.test");
    expect(h.audits.map((a) => a.action)).toEqual(["admin.email"]);
  });

  it("without a lookup by email (code sign-in not set up) the other-account check is skipped", async () => {
    const h = await setup(
      {},
      {
        wrapStores: (s: Stores) => ({
          ...s,
          accounts: { get: s.accounts.get, put: s.accounts.put, list: s.accounts.list, delete: s.accounts.delete },
        }),
      },
    );
    await addAccount(h, "u-other", "dana.levi@example.test", { orderIds: ["fam-other001"] });
    expect((await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" })).status).toBe(200);
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
  });

  it("a concurrent change is retried once, then answers 409 and keeps the account as it was", async () => {
    const sw = { fails: 0 };
    const h = await setup(
      {},
      {
        wrapStores: (s: Stores) => ({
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
      },
    );
    sw.fails = 2;
    const r = await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" });
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ error: "the person changed at the same time; try again" });
    expect(await emailOf(h, OLD)).toBeNull();
    expect(h.audits).toEqual([]);
    sw.fails = 1;
    expect((await as(h, OWNER, "PUT", LINK(OLD), { email: "dana.levi@example.test" })).status).toBe(200);
    expect(await emailOf(h, OLD)).toBe("dana.levi@example.test");
  });
});

describe("PUT /api/admin/people/{userId}/email: the email is never repeated", () => {
  it("no refusal, audit entry or reported error carries the email; only the 200 person view does", async () => {
    const SECRET = "Secret.Person@Example.test";
    const needle = /secret\.person/i;
    const h = await setup();
    await addAccount(h, "u-has", "has@example.test");
    await addAccount(h, "u-books", "secret.person@example.test", { orderIds: ["fam-books001"] });
    await addAccount(h, "u-free", null);
    const refusals = [
      await as(h, NOA, "PUT", LINK(OLD), { email: SECRET }), // 403
      await as(h, DANA, "PUT", LINK(OLD), { email: SECRET }), // 404 not an admin
      await as(h, OWNER, "PUT", LINK(OLD), { email: `${SECRET}@x` }), // 400
      await as(h, OWNER, "PUT", LINK("u-nobody"), { email: SECRET }), // 404 unknown person
      await as(h, OWNER, "PUT", LINK("u-has"), { email: SECRET }), // 409 already has one
      await as(h, OWNER, "PUT", LINK(OLD), { email: SECRET }), // 409 another account with books
    ];
    expect(refusals.map((r) => r.status)).toEqual([403, 404, 400, 404, 409, 409]);
    for (const r of refusals) expect(String(r.body), String(r.status)).not.toMatch(needle);

    const ok = await as(h, OWNER, "PUT", LINK("u-free"), { email: "free.person@example.test" });
    expect(ok.status).toBe(200);
    expect(ok.json.email).toBe("free.person@example.test"); // the person view is the one place it appears
    const all = `${JSON.stringify(h.audits)} ${h.errors.map((e) => `${String(e)} ${(e as Error).stack}`).join(" ")}`;
    expect(all).not.toMatch(needle);
    expect(all).not.toContain("free.person");
    expect(h.errors).toEqual([]);
    expect(h.audits).toEqual([
      { at: "2026-12-01T12:00:00.000Z", action: "admin.email", orderId: null, userHash: sha(OWNER.who) },
    ]);
  });
});

// ---------------------------------------------------------------- the sign-in that follows

/** The core handler with the real session reader, the fs stores and the fake email sender (as in auth-routes.test.ts). */
function signInSetup(env: Record<string, string>) {
  const root = tempRoot("fblink-");
  seedHanukkah(root);
  const base = createFsStores(root);
  const audits: AuditEntry[] = [];
  const stores: Stores = {
    ...base,
    audit: {
      add: async (e) => {
        audits.push(e);
        await base.audit.add(e);
      },
    },
  };
  const clock = { t: Date.now() }; // the fs stores check expiry against the real clock
  const now = () => clock.t;
  const fake = createFakeEmailSender();
  const fullEnv = { FAMILY_ORDER_CAP: "20", ...env };
  const workflow: Workflow = {
    start: async (id) => ({ instanceId: `${id}-inst` }),
    startBook: async (id) => ({ instanceId: `${id}-inst` }),
    status: async () => "running",
  };
  const errors: unknown[] = [];
  const handler = createCoreHandler({
    stores,
    workflow,
    env: fullEnv,
    now,
    readPrincipal: selectPrincipalReader(fullEnv, stores, now),
    onError: (e) => errors.push(e),
    email: fake,
  });
  async function call(method: string, p: string, o: { json?: unknown; token?: string } = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": "203.0.113.7, 10.0.0.9" };
    if (o.token) headers.cookie = `${AUTH_COOKIE}=${o.token}`;
    let body: Uint8Array | null = null;
    if (o.json !== undefined) {
      headers["content-type"] = "application/json";
      body = enc(JSON.stringify(o.json));
    }
    const req: CoreRequest = { method, path: p, query: {}, headers, body, remoteHost: "10.0.0.9" };
    const r = await handler(req);
    let json: any = null;
    if (typeof r.body === "string") {
      try {
        json = JSON.parse(r.body);
      } catch {
        /* not JSON */
      }
    }
    return { status: r.status, headers: r.headers, body: r.body, json };
  }
  /** start + verify with the emailed code; returns the session token. */
  async function signIn(address: string): Promise<string> {
    clock.t += 31_000;
    expect((await call("POST", "/api/auth/start", { json: { email: address } })).status).toBe(202);
    const code = /\b(\d{6})\b/.exec(fake.sent.at(-1)!.text)![1];
    const v = await call("POST", "/api/auth/verify", { json: { email: address, code } });
    expect(v.status).toBe(200);
    const m = new RegExp(`^${AUTH_COOKIE}=([A-Za-z0-9_-]{43});`).exec(v.headers["set-cookie"] ?? "");
    return m![1];
  }
  const userOf = async (token: string) => (await stores.sessions!.get(sha(token)))!.userId;
  return { stores, audits, errors, call, signIn, userOf };
}

describe("the code sign-in after a link", () => {
  it("finds the linked account (and its book), even when an empty account with that email was made earlier", async () => {
    const s = signInSetup({ OWNER_EMAIL: "owner@example.test" });
    await s.stores.accounts.put({
      id: OLD,
      email: null,
      firstSeen: "2026-11-01T00:00:00.000Z",
      lastSeen: "2026-11-01T00:00:00.000Z",
      orderIds: ["fam-old00001"],
      capOverrideUsd: null,
    });
    await seedOrder(s.stores, { id: "fam-old00001", ownerId: OLD });

    // before the link: the person's sign-in makes a new, empty account
    const before = await s.signIn("dana.levi@example.test");
    const emptyId = newUserIdOf("dana.levi@example.test");
    expect(await s.userOf(before)).toBe(emptyId);
    expect((await s.stores.accounts.get(emptyId))!.orderIds).toEqual([]);
    expect((await s.call("GET", "/api/orders/fam-old00001", { token: before })).status).toBe(404);

    // the owner (signed in by code) links the address, typed in another case
    const owner = await s.signIn("owner@example.test");
    const link = await s.call("PUT", LINK(OLD), { token: owner, json: { email: " Dana.Levi@Example.TEST" } });
    expect(link.status).toBe(200);
    expect(link.json).toMatchObject({ userId: OLD, email: "dana.levi@example.test", books: 1 });

    // the next sign-in is the linked account and sees its book
    const after = await s.signIn("dana.levi@example.test");
    expect(await s.userOf(after)).toBe(OLD);
    const order = await s.call("GET", "/api/orders/fam-old00001", { token: after });
    expect(order.status).toBe(200);
    expect(order.json.orderId).toBe("fam-old00001");
    expect((await s.call("GET", "/api/auth/me", { token: after })).json).toEqual({
      email: "dana.levi@example.test",
      profile: null,
      needsProfile: true,
    });
    expect(s.errors).toEqual([]);
  });
});
