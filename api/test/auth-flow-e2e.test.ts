// The whole own-accounts sign-in flow across tasks 01-03, through the core handler with the fs stores, the fake
// email sender and the real session reader (selectPrincipalReader with no AUTH_MODE): a new person signs in with an
// emailed code and uses the book API with the cookie, an old account keeps its books, one person never reaches
// another's order, a forged SWA principal header signs nobody in, and signing out ends access. Invented people only;
// nothing here touches the network.
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { AUTH_COOKIE } from "../src/auth/ports.js";
import { newUserIdOf } from "../src/auth/routes.js";
import { selectPrincipalReader } from "../src/core/auth.js";
import { createCoreHandler } from "../src/core/handler.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import type { CoreRequest, Workflow } from "../src/ports.js";
import { cleanTempRoots, enc, seedHanukkah, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const IP = "203.0.113.20";
const SIX_DIGITS = /\b(\d{6})\b/;
const COOKIE = new RegExp(`^${AUTH_COOKIE}=([A-Za-z0-9_-]{43});`);
const NEW_ORDER = { consent: true, adult: true };

interface CallOpts {
  json?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
}

function setup() {
  const root = tempRoot("fbflow-");
  seedHanukkah(root);
  const stores = createFsStores(root);
  // the fs stores and the session reader check expiry against the real clock, so the handler's clock starts now
  const clock = { t: Date.now() };
  const fake = createFakeEmailSender();
  const env: Record<string, string | undefined> = { FAMILY_ORDER_CAP: "20" }; // no AUTH_MODE
  const errors: unknown[] = [];
  const workflow: Workflow = {
    start: async (id) => ({ instanceId: `${id}-inst` }),
    startBook: async (id) => ({ instanceId: `${id}-inst` }),
    status: async () => "running",
  };
  const handler = createCoreHandler({
    stores,
    workflow,
    env,
    now: () => clock.t,
    readPrincipal: selectPrincipalReader({}, stores),
    onError: (e) => errors.push(e),
    email: fake,
  });

  async function call(method: string, p: string, o: CallOpts = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": `${IP}, 10.0.0.9`, ...o.headers };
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

  /** start + verify for one address; returns the session token from the Set-Cookie. */
  async function signIn(address: string): Promise<string> {
    clock.t += 31_000;
    const before = fake.sent.length;
    const s = await call("POST", "/api/auth/start", { json: { email: address } });
    expect(s.status).toBe(202);
    expect(fake.sent).toHaveLength(before + 1);
    const code = SIX_DIGITS.exec(fake.sent.at(-1)!.text)![1];
    const v = await call("POST", "/api/auth/verify", { json: { email: address, code } });
    expect(v.status).toBe(200);
    const m = COOKIE.exec(v.headers["set-cookie"] ?? "");
    expect(m).not.toBeNull();
    return m![1];
  }

  return { root, stores, clock, fake, errors, call, signIn };
}

describe("own-accounts sign-in flow through the core handler", () => {
  it("flow 1: a new person signs in by emailed code, makes a book with the cookie, and signing out ends access", async () => {
    const h = setup();
    const address = "lior.tester@example.test";

    // not signed in
    const anon = await h.call("POST", "/api/orders", { json: NEW_ORDER });
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual({ error: "sign in first" });
    expect(await h.stores.orders.listByOwner(newUserIdOf(address))).toEqual([]);

    // start: 202 and exactly one email to the address, whose text holds a 6-digit code
    const start = await h.call("POST", "/api/auth/start", { json: { email: address } });
    expect(start.status).toBe(202);
    expect(start.json).toEqual({ ok: true });
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0].to).toBe(address);
    const m = SIX_DIGITS.exec(h.fake.sent[0].text);
    expect(m).not.toBeNull();
    const code = m![1];

    // verify: 200 with the email and the session cookie
    const verify = await h.call("POST", "/api/auth/verify", { json: { email: address, code } });
    expect(verify.status).toBe(200);
    expect(verify.json).toEqual({ email: address, profile: null, needsProfile: true });
    const setCookie = verify.headers["set-cookie"];
    expect(setCookie).toMatch(
      /^__Host-fb_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/,
    );
    const token = COOKIE.exec(setCookie)![1];

    // the cookie makes a book owned by the new person's deterministic id
    const made = await h.call("POST", "/api/orders", { token, json: NEW_ORDER });
    expect(made.status).toBe(201);
    const orderId = made.json.orderId as string;
    expect((await h.stores.orders.get(orderId))!.ownerId).toBe(newUserIdOf(address));
    expect((await h.call("GET", `/api/orders/${orderId}`, { token })).status).toBe(200);

    // /me answers the email
    const me = await h.call("GET", "/api/auth/me", { token });
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ email: address, profile: null, needsProfile: true });

    // logout: 204 and the clearing cookie
    const out = await h.call("POST", "/api/auth/logout", { token });
    expect(out.status).toBe(204);
    expect(out.headers["set-cookie"]).toMatch(/^__Host-fb_session=; .*Max-Age=0$/);

    // the same cookie now gets 401 everywhere
    expect((await h.call("GET", "/api/auth/me", { token })).status).toBe(401);
    expect((await h.call("GET", `/api/orders/${orderId}`, { token })).status).toBe(401);
    expect((await h.call("POST", "/api/orders", { token, json: NEW_ORDER })).status).toBe(401);
    expect(await h.stores.orders.listByOwner(newUserIdOf(address))).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });

  it("flow 2: an old account keeps its books after its first code sign-in, and no u- account is made", async () => {
    const h = setup();
    await h.stores.accounts.put({
      id: "entra-old-1",
      email: "Mira@Example.test",
      firstSeen: "2026-01-01T00:00:00.000Z",
      lastSeen: "2026-01-01T00:00:00.000Z",
      orderIds: ["fam-mira0001"],
      capOverrideUsd: null,
    });
    await seedOrder(h.stores, { id: "fam-mira0001", ownerId: "entra-old-1" });

    const token = await h.signIn("mira@example.test");
    expect(h.fake.sent.at(-1)!.to).toBe("mira@example.test");

    const order = await h.call("GET", "/api/orders/fam-mira0001", { token });
    expect(order.status).toBe(200);
    expect(order.json.orderId).toBe("fam-mira0001");

    const me = await h.call("GET", "/api/auth/me", { token });
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ email: "mira@example.test", profile: null, needsProfile: true });

    const accounts = await h.stores.accounts.list();
    expect(accounts.map((a) => a.id)).toEqual(["entra-old-1"]);
    expect(accounts.some((a) => a.id.startsWith("u-"))).toBe(false);
    expect(await h.stores.accounts.get(newUserIdOf("mira@example.test"))).toBeNull();
    expect(accounts[0]).toMatchObject({ email: "mira@example.test", orderIds: ["fam-mira0001"] });
  });

  it("flow 3: a second person signed in by code gets 404 for the first person's order", async () => {
    const h = setup();
    const first = await h.signIn("tova.first@example.test");
    const made = await h.call("POST", "/api/orders", { token: first, json: NEW_ORDER });
    expect(made.status).toBe(201);
    const orderId = made.json.orderId as string;

    const second = await h.signIn("gil.second@example.test");
    expect(second).not.toBe(first);
    expect((await h.call("GET", "/api/auth/me", { token: second })).json).toEqual({
      email: "gil.second@example.test",
      profile: null,
      needsProfile: true,
    });

    const theirs = await h.call("GET", `/api/orders/${orderId}`, { token: second });
    expect(theirs.status).toBe(404);
    // the owner still reads it: the 404 is about who asks, not a missing order
    expect((await h.call("GET", `/api/orders/${orderId}`, { token: first })).status).toBe(200);
  });

  it("flow 4: a forged x-ms-client-principal header alone gets 401", async () => {
    const h = setup();
    await seedOrder(h.stores, { id: "fam-forge001", ownerId: "entra-old-2" });
    const forged = Buffer.from(
      JSON.stringify({
        identityProvider: "familyid",
        userId: "entra-old-2",
        userDetails: "forged@example.test",
        userRoles: ["authenticated", "anonymous"],
      }),
    ).toString("base64");
    const headers = { "x-ms-client-principal": forged };

    for (const [method, p, json] of [
      ["POST", "/api/orders", NEW_ORDER],
      ["GET", "/api/orders/fam-forge001", undefined],
      ["GET", "/api/auth/me", undefined],
    ] as const) {
      const r = await h.call(method, p, { headers, json });
      expect(r.status, `${method} ${p}`).toBe(401);
      expect(r.json).toEqual({ error: "sign in first" });
    }
    expect(await h.stores.orders.listByOwner("entra-old-2")).toHaveLength(1);
  });
});
