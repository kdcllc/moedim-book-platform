// The own-accounts sign-in routes end to end over the fs stores and the fake email sender:
// /api/auth/start, /verify, /me, /logout, the limits, the Origin check, the session cookie and the helpers behind them.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import {
  clientIpOf,
  codeIdOf,
  codeMatches,
  emailRateIdOf,
  GLOBAL_RATE_ID,
  hashCode,
  ipRateIdOf,
  makeCode,
  makeSalt,
  proxyHopsOf,
  takeRate,
  verifyRateIdOf,
} from "../src/auth/codes.js";
import { AUTH_COOKIE } from "../src/auth/ports.js";
import { newUserIdOf } from "../src/auth/routes.js";
import { makeToken, readSessionCookie, sessionIdOf, signInCookie, signOutCookie } from "../src/auth/sessions.js";
import { selectPrincipalReader } from "../src/core/auth.js";
import { createCoreHandler } from "../src/core/handler.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import type { EmailMessage, EmailSender } from "../src/email/ports.js";
import {
  type AuditEntry,
  ConflictError,
  type CoreRequest,
  NotFoundError,
  type Stores,
  type Workflow,
} from "../src/ports.js";
import { cleanTempRoots, enc, seedHanukkah, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const HOUR = 3_600_000;
const IP = "203.0.113.7";
const SITE = "https://book.example.test";
const WRONG = "the code is wrong or has expired";
const BAD_EMAIL = "enter a valid email address";
const TOO_MANY = "too many sign-in codes; wait a little and try again";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

interface CallOpts {
  json?: unknown;
  body?: Uint8Array;
  type?: string;
  token?: string | null;
  ip?: string;
  headers?: Record<string, string>;
  remoteHost?: string;
}

interface SetupOpts {
  env?: Record<string, string | undefined>;
  /** null = no sender; omitted = the fake sender. */
  email?: EmailSender | null;
  wrapStores?: (s: Stores) => Stores;
}

function setup(opts: SetupOpts = {}) {
  const root = tempRoot("fbauth-");
  seedHanukkah(root);
  const base = createFsStores(root);
  const audits: AuditEntry[] = [];
  const stores0: Stores = {
    ...base,
    audit: {
      add: async (e) => {
        audits.push(e);
        await base.audit.add(e);
      },
    },
  };
  const stores = opts.wrapStores ? opts.wrapStores(stores0) : stores0;
  // the fs stores check expiry against the real clock, so the test clock starts now
  const clock = { t: Date.now() };
  const now = () => clock.t;
  const errors: unknown[] = [];
  const fake = createFakeEmailSender();
  const email = opts.email === undefined ? fake : (opts.email ?? undefined);
  const env = { FAMILY_ORDER_CAP: "20", ...opts.env };
  const workflow: Workflow = {
    start: async (id) => ({ instanceId: `${id}-inst` }),
    startBook: async (id) => ({ instanceId: `${id}-inst` }),
    status: async () => "running",
  };
  const handler = createCoreHandler({
    stores,
    workflow,
    env,
    now,
    readPrincipal: selectPrincipalReader(env, stores, now),
    onError: (e) => errors.push(e),
    email,
  });
  async function call(method: string, p: string, o: CallOpts = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": `${o.ip ?? IP}, 10.0.0.9`, ...o.headers };
    if (o.token) headers.cookie = `${AUTH_COOKIE}=${o.token}`;
    let body: Uint8Array | null = null;
    if (o.json !== undefined) {
      headers["content-type"] = "application/json";
      body = enc(JSON.stringify(o.json));
    }
    if (o.body) body = o.body;
    if (o.type) headers["content-type"] = o.type;
    const req: CoreRequest = { method, path: p, query: {}, headers, body, remoteHost: o.remoteHost ?? "10.0.0.9" };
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
  const lastCode = (to?: string): string => {
    const list = to ? fake.sent.filter((m) => m.to === to) : fake.sent;
    const m = /\b(\d{6})\b/.exec(list.at(-1)!.text);
    return m![1];
  };
  const tokenOf = (setCookie: string | undefined): string => {
    const m = new RegExp(`^${AUTH_COOKIE}=([A-Za-z0-9_-]{43});`).exec(setCookie ?? "");
    if (!m) throw new Error("no session cookie");
    return m[1];
  };
  /** start + verify; returns the session token. */
  async function signIn(address: string, o: { ip?: string; gap?: boolean } = {}): Promise<string> {
    if (o.gap !== false) clock.t += 31_000;
    const s = await call("POST", "/api/auth/start", { json: { email: address }, ip: o.ip });
    if (s.status !== 202) throw new Error(`start: ${s.status}`);
    const v = await call("POST", "/api/auth/verify", { json: { email: address, code: lastCode() }, ip: o.ip });
    if (v.status !== 200) throw new Error(`verify: ${v.status}`);
    return tokenOf(v.headers["set-cookie"]);
  }
  const filesIn = (kind: "codes" | "sessions"): string[] => {
    const dir = path.join(root, "auth", kind);
    return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")) : [];
  };
  const readAll = (kind: "codes" | "sessions"): string =>
    filesIn(kind)
      .map((n) => readFileSync(path.join(root, "auth", kind, n), "utf8"))
      .join("\n");
  return { root, stores, audits, errors, clock, fake, call, lastCode, tokenOf, signIn, filesIn, readAll };
}

// ------------------------------------------------------------------ helpers

describe("codes, ids and hashes", () => {
  it("makeCode gives 6 digits from randomInt and keeps leading zeros", () => {
    const codes = Array.from({ length: 3000 }, makeCode);
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(codes.some((c) => c.startsWith("0"))).toBe(true); // 1 in 10 starts with 0: never missing in 3000
    expect(new Set(codes).size).toBeGreaterThan(2900);
  });

  it("hashCode is hex SHA-256 of salt:lower-cased email:code with a 16-byte salt; codeMatches compares it", () => {
    const salt = makeSalt();
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    expect(makeSalt()).not.toBe(salt);
    const h = hashCode(salt, "Dana@Example.test", "012345");
    expect(h).toBe(sha(`${salt}:dana@example.test:012345`));
    expect(codeMatches({ salt, codeHash: h }, "dana@example.test", "012345")).toBe(true);
    expect(codeMatches({ salt, codeHash: h }, "DANA@example.test", "012345")).toBe(true);
    expect(codeMatches({ salt, codeHash: h }, "dana@example.test", "012346")).toBe(false);
    expect(codeMatches({ salt, codeHash: "short" }, "dana@example.test", "012345")).toBe(false);
  });

  it("code and rate ids are lower-case hex SHA-256 of the lower-cased email or IP and pass the stores' id check", () => {
    const ID = /^[a-z0-9-]{1,80}$/;
    const email = "Dana@Example.test";
    expect(codeIdOf(email)).toBe(`c-${sha("dana@example.test")}`);
    expect(emailRateIdOf(email)).toBe(`r-email-${sha("dana@example.test")}`);
    expect(ipRateIdOf("2001:DB8::1")).toBe(`r-ip-${sha("2001:db8::1")}`);
    expect(verifyRateIdOf("203.0.113.7")).toBe(`r-verify-${sha("203.0.113.7")}`);
    for (const id of [codeIdOf(email), emailRateIdOf(email), ipRateIdOf(IP), verifyRateIdOf(IP), GLOBAL_RATE_ID]) {
      expect(id).toMatch(ID);
      expect(id).not.toContain("dana");
      expect(id).not.toContain("203.0");
    }
    expect(codeIdOf("dana@example.test")).toBe(codeIdOf(" DANA@EXAMPLE.TEST ".trim()));
  });

  it("newUserIdOf is u- + the first 32 hex of SHA-256 of the lower-cased email", () => {
    expect(newUserIdOf("Noa@Example.test")).toBe(`u-${sha("noa@example.test").slice(0, 32)}`);
    expect(newUserIdOf("noa@example.test")).toBe(newUserIdOf("NOA@EXAMPLE.TEST"));
  });
});

describe("clientIpOf", () => {
  const req = (xff: string | undefined, remoteHost = "198.51.100.1"): CoreRequest => ({
    method: "POST",
    path: "/api/auth/start",
    query: {},
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
    body: null,
    remoteHost,
  });

  it("worked example: a, b, c -> hops 0 c, hops 1 (default) b, hops 2 a, hops 5 a", () => {
    expect(clientIpOf(req("a, b, c"), { AUTH_PROXY_HOPS: "0" })).toBe("c");
    expect(clientIpOf(req("a, b, c"), {})).toBe("b");
    expect(clientIpOf(req("a, b, c"), { AUTH_PROXY_HOPS: "1" })).toBe("b");
    expect(clientIpOf(req("a, b, c"), { AUTH_PROXY_HOPS: "2" })).toBe("a");
    expect(clientIpOf(req("a, b, c"), { AUTH_PROXY_HOPS: "5" })).toBe("a");
  });

  it("falls back to remoteHost when the header is missing or empty", () => {
    expect(clientIpOf(req(undefined), {})).toBe("198.51.100.1");
    expect(clientIpOf(req(""), {})).toBe("198.51.100.1");
    expect(clientIpOf(req(" , "), {})).toBe("198.51.100.1");
  });

  it("strips ports and IPv6 brackets", () => {
    expect(clientIpOf(req("203.0.113.7:51234, 10.0.0.9:443"), {})).toBe("203.0.113.7");
    expect(clientIpOf(req("[2001:db8::7]:51234, 10.0.0.9"), {})).toBe("2001:db8::7");
    expect(clientIpOf(req("2001:db8::7, 10.0.0.9"), {})).toBe("2001:db8::7");
  });

  it("AUTH_MODE=dev uses remoteHost and ignores the header", () => {
    expect(clientIpOf(req("a, b, c", "127.0.0.1"), { AUTH_MODE: "dev" })).toBe("127.0.0.1");
  });

  it("AUTH_PROXY_HOPS outside 0-5 or not an integer is the default 1", () => {
    for (const v of ["6", "-1", "1.5", "x", "", undefined])
      expect(proxyHopsOf({ AUTH_PROXY_HOPS: v }), String(v)).toBe(1);
    for (const n of [0, 1, 2, 3, 4, 5]) expect(proxyHopsOf({ AUTH_PROXY_HOPS: String(n) })).toBe(n);
  });
});

describe("takeRate", () => {
  it("drops hits older than the window and sets expiresAt to the newest hit + the window", async () => {
    const codes = createFsStores(tempRoot()).codes!;
    let t = Date.now();
    const rule = { limit: 2, windowMs: 60_000 };
    expect(await takeRate(codes, "r-test", rule, () => t)).toBe(true);
    t += 10_000;
    expect(await takeRate(codes, "r-test", rule, () => t)).toBe(true);
    expect(await takeRate(codes, "r-test", rule, () => t)).toBe(false);
    const rec: any = await codes.get("r-test");
    expect(rec.hits).toHaveLength(2);
    expect(rec.expiresAt).toBe(new Date(t + 60_000).toISOString());
    t += 50_001; // the first hit leaves the window
    expect(await takeRate(codes, "r-test", rule, () => t)).toBe(true);
    const after: any = await codes.get("r-test");
    expect(after.hits).toEqual([new Date(t - 50_001).toISOString(), new Date(t).toISOString()]);
  });

  it("a conflict is retried once; a second conflict counts as over the limit", async () => {
    const real = createFsStores(tempRoot()).codes!;
    let conflicts = 0;
    const codes = {
      ...real,
      put: async (r: any) => {
        if (conflicts > 0) {
          conflicts--;
          throw new ConflictError();
        }
        return real.put(r);
      },
    };
    conflicts = 1;
    expect(await takeRate(codes, "r-one", { limit: 5, windowMs: HOUR }, Date.now)).toBe(true);
    conflicts = 2;
    expect(await takeRate(codes, "r-two", { limit: 5, windowMs: HOUR }, Date.now)).toBe(false);
  });
});

describe("session cookie", () => {
  it("token is 32 random bytes base64url; the session id is its hex SHA-256", () => {
    const t = makeToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t, "base64url")).toHaveLength(32);
    expect(sessionIdOf(t)).toBe(sha(t));
  });

  it("builds the sign-in and sign-out Set-Cookie values", () => {
    const t = makeToken();
    expect(signInCookie(t, 30)).toBe(`__Host-fb_session=${t}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
    expect(signOutCookie()).toBe("__Host-fb_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  });

  it("reads only __Host-fb_session with a 43-character base64url value", () => {
    const t = makeToken();
    expect(readSessionCookie(`a=1; __Host-fb_session=${t}; b=2`)).toBe(t);
    expect(readSessionCookie(`__Host-fb_session=${t}`)).toBe(t);
    expect(readSessionCookie(undefined)).toBeNull();
    expect(readSessionCookie(`fb_session=${t}`)).toBeNull();
    expect(readSessionCookie(`__Host-fb_session=${t.slice(1)}`)).toBeNull();
    expect(readSessionCookie(`__Host-fb_session=${t}x`)).toBeNull();
    expect(readSessionCookie(`__Host-fb_session=${t.slice(0, 42)}+`)).toBeNull();
  });
});

// ------------------------------------------------------------------ routes

describe("POST /api/auth/start", () => {
  it("stores a hashed code, sends it to the lower-cased email and answers 202", async () => {
    const h = setup();
    const r = await h.call("POST", "/api/auth/start", { json: { email: "  Dana.Levi@Example.TEST " } });
    expect(r.status).toBe(202);
    expect(r.json).toEqual({ ok: true });
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0].to).toBe("dana.levi@example.test");
    const code = h.lastCode();
    expect(h.fake.sent[0].html).toContain(code);
    const rec: any = await h.stores.codes!.get(codeIdOf("dana.levi@example.test"));
    expect(rec.tries).toBe(0);
    expect(rec.ttl).toBe(600);
    expect(Date.parse(rec.expiresAt)).toBe(h.clock.t + 600_000);
    expect(rec.codeHash).toBe(hashCode(rec.salt, "dana.levi@example.test", code));
    // nothing in the codes store holds the email or the code in plain text
    const stored = h.readAll("codes");
    expect(stored).not.toContain("dana");
    expect(stored).not.toContain(`"${code}"`);
    expect(h.filesIn("codes").sort()).toEqual(
      [codeIdOf("dana.levi@example.test"), emailRateIdOf("dana.levi@example.test"), ipRateIdOf(IP), GLOBAL_RATE_ID]
        .map((n) => `${n}.json`)
        .sort(),
    );
  });

  it("answers the same 202 whether or not an account exists", async () => {
    const h = setup();
    await h.stores.accounts.put({
      id: "u-old",
      email: "known@example.test",
      firstSeen: "t",
      lastSeen: "t",
      orderIds: [],
      capOverrideUsd: null,
    });
    const known = await h.call("POST", "/api/auth/start", { json: { email: "known@example.test" } });
    const unknown = await h.call("POST", "/api/auth/start", { json: { email: "nobody@example.test" } });
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(known.body).toBe(unknown.body);
  });

  it("refuses a bad email with 400 and sends nothing", async () => {
    const h = setup();
    for (const email of [
      "",
      "ab",
      "no-at-sign",
      "two@@example.test",
      "a@b@c",
      "sp ace@example.test",
      "tab\t@example.test",
      `${"a".repeat(250)}@x.io`,
      42,
      null,
    ]) {
      const r = await h.call("POST", "/api/auth/start", { json: { email } });
      expect(r.status, String(email)).toBe(400);
      expect(r.json).toEqual({ error: BAD_EMAIL });
    }
    expect((await h.call("POST", "/api/auth/start", { json: ["x@example.test"] })).status).toBe(400);
    expect(h.fake.sent).toHaveLength(0);
    expect(h.filesIn("codes")).toEqual([]);
  });

  it("a body over 4 KB is 413 and a non-JSON body is 415", async () => {
    const h = setup();
    const big = await h.call("POST", "/api/auth/start", {
      json: { email: "dana@example.test", pad: "x".repeat(4200) },
    });
    expect(big.status).toBe(413);
    const text = await h.call("POST", "/api/auth/start", { body: enc("email=dana@example.test"), type: "text/plain" });
    expect(text.status).toBe(415);
    expect(h.fake.sent).toHaveLength(0);
  });

  it("the honeypot: a filled website field answers 202 and nothing is stored or sent", async () => {
    const h = setup();
    const r = await h.call("POST", "/api/auth/start", {
      json: { email: "bot@example.test", website: "https://spam.example.test" },
    });
    expect(r.status).toBe(202);
    expect(r.json).toEqual({ ok: true });
    expect(h.fake.sent).toHaveLength(0);
    expect(h.filesIn("codes")).toEqual([]);
    // an empty website field is the normal path
    expect(
      (await h.call("POST", "/api/auth/start", { json: { email: "person@example.test", website: "" } })).status,
    ).toBe(202);
    expect(h.fake.sent).toHaveLength(1);
  });

  it("no email sender: 503 sign-in email is not set up", async () => {
    const h = setup({ email: null });
    const r = await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    expect(r.status).toBe(503);
    expect(r.json).toEqual({ error: "sign-in email is not set up" });
    expect(h.filesIn("codes")).toEqual([]);
  });

  it("a send failure deletes the code and answers 502; onError gets no email or code", async () => {
    const attempts: EmailMessage[] = [];
    const h = setup({
      email: {
        async send(m) {
          attempts.push(m);
          throw new Error(`could not deliver to ${m.to}: ${m.text}`);
        },
      },
    });
    const r = await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    expect(r.status).toBe(502);
    expect(r.json).toEqual({ error: "the sign-in email could not be sent; try again" });
    expect(attempts).toHaveLength(1);
    expect(await h.stores.codes!.get(codeIdOf("dana@example.test"))).toBeNull();
    const code = /\b(\d{6})\b/.exec(attempts[0].text)![1];
    expect(h.errors.length).toBeGreaterThan(0);
    for (const e of h.errors) {
      const all = `${String(e)} ${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`;
      expect(all).not.toContain("dana");
      expect(all).not.toContain(code);
    }
  });

  it("a new code replaces the old one", async () => {
    const h = setup();
    await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    const first = h.lastCode();
    h.clock.t += 31_000;
    expect((await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } })).status).toBe(202);
    const second = h.lastCode();
    if (first !== second) {
      expect(
        (await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: first } })).status,
      ).toBe(400);
    }
    expect(
      (await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: second } })).status,
    ).toBe(200);
  });
});

describe("start limits (429)", () => {
  it("30 s between codes for one email", async () => {
    const h = setup();
    expect((await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } })).status).toBe(202);
    h.clock.t += 29_000;
    const r = await h.call("POST", "/api/auth/start", { json: { email: "DANA@example.test" }, ip: "198.51.100.2" });
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ error: TOO_MANY });
    h.clock.t += 2_000;
    expect((await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } })).status).toBe(202);
    expect(h.fake.sent).toHaveLength(2);
  });

  it("5 codes per email per hour", async () => {
    const h = setup();
    for (let i = 0; i < 5; i++) {
      h.clock.t += 31_000;
      expect(
        (await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" }, ip: `198.51.100.${i + 1}` }))
          .status,
      ).toBe(202);
    }
    h.clock.t += 31_000;
    expect(
      (await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" }, ip: "198.51.100.99" })).status,
    ).toBe(429);
    h.clock.t += HOUR; // the window slides
    expect((await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } })).status).toBe(202);
  });

  it("20 codes per IP per hour (the x-forwarded-for entry one hop from the right)", async () => {
    const h = setup();
    for (let i = 0; i < 20; i++) {
      expect((await h.call("POST", "/api/auth/start", { json: { email: `p${i}@example.test` } })).status).toBe(202);
    }
    expect((await h.call("POST", "/api/auth/start", { json: { email: "p20@example.test" } })).status).toBe(429);
    expect(
      (await h.call("POST", "/api/auth/start", { json: { email: "p21@example.test" }, ip: "198.51.100.3" })).status,
    ).toBe(202);
    expect(h.fake.sent).toHaveLength(21);
  });

  it("the global cap AUTH_MAX_SENDS_PER_HOUR", async () => {
    const h = setup({ env: { AUTH_MAX_SENDS_PER_HOUR: "3" } });
    for (let i = 0; i < 3; i++) {
      expect(
        (await h.call("POST", "/api/auth/start", { json: { email: `g${i}@example.test` }, ip: `198.51.100.${i + 1}` }))
          .status,
      ).toBe(202);
    }
    const r = await h.call("POST", "/api/auth/start", { json: { email: "g3@example.test" }, ip: "198.51.100.50" });
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ error: TOO_MANY });
    expect(h.fake.sent).toHaveLength(3);
  });

  it("a rate window whose update conflicts twice answers 429", async () => {
    const h = setup({
      wrapStores: (s) => ({
        ...s,
        codes: {
          ...s.codes!,
          put: async (r: any) => {
            if (String(r.id).startsWith("r-email-")) throw new ConflictError();
            return s.codes!.put(r);
          },
        },
      }),
    });
    expect((await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } })).status).toBe(429);
    expect(h.fake.sent).toHaveLength(0);
  });
});

describe("POST /api/auth/verify", () => {
  it("the right code signs in: 200 AuthMeView, the session cookie, a new account and an auth.signin audit with userHash only", async () => {
    const h = setup();
    await h.call("POST", "/api/auth/start", { json: { email: "Noa@Example.test" } });
    const code = h.lastCode();
    const r = await h.call("POST", "/api/auth/verify", { json: { email: " noa@example.test", code } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ email: "noa@example.test", profile: null, needsProfile: true });
    const setCookie = r.headers["set-cookie"];
    expect(setCookie).toMatch(
      /^__Host-fb_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/,
    );
    const token = h.tokenOf(setCookie);
    // the code is used up
    expect(await h.stores.codes!.get(codeIdOf("noa@example.test"))).toBeNull();
    // the session: id = SHA-256 of the token, 30 days
    const userId = newUserIdOf("noa@example.test");
    const s = await h.stores.sessions!.get(sha(token));
    expect(s).toMatchObject({ userId, email: "noa@example.test", ttl: 30 * 86400 });
    expect(Date.parse(s!.expiresAt)).toBe(h.clock.t + 30 * 86_400_000);
    expect(h.readAll("sessions")).not.toContain(token);
    expect(h.filesIn("sessions")).toEqual([`${sha(token)}.json`]);
    // the account
    const a = await h.stores.accounts.get(userId);
    expect(a).toMatchObject({ id: userId, email: "noa@example.test", orderIds: [] });
    // the audit
    const audit = h.audits.filter((e) => e.action === "auth.signin");
    expect(audit).toEqual([
      { at: new Date(h.clock.t).toISOString(), action: "auth.signin", orderId: null, userHash: sha(userId) },
    ]);
    expect(JSON.stringify(h.audits)).not.toContain("noa");
    // the cookie works on /me and on the order routes
    expect((await h.call("GET", "/api/auth/me", { token })).json).toEqual({
      email: "noa@example.test",
      profile: null,
      needsProfile: true,
    });
    const made = await h.call("POST", "/api/orders", { token, json: { consent: true, adult: true } });
    expect(made.status).toBe(201);
    expect((await h.stores.orders.get(made.json.orderId))!.ownerId).toBe(userId);
  });

  it("AUTH_SESSION_DAYS sets the cookie's Max-Age and the session length; out-of-range values use 30", async () => {
    const h = setup({ env: { AUTH_SESSION_DAYS: "7" } });
    const token = await h.signIn("dana@example.test");
    const s = await h.stores.sessions!.get(sha(token));
    expect(s!.ttl).toBe(7 * 86400);
    expect(Date.parse(s!.expiresAt)).toBe(h.clock.t + 7 * 86_400_000);
    for (const v of ["0", "366", "x", "2.5", ""]) {
      const g = setup({ env: { AUTH_SESSION_DAYS: v } });
      await g.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
      const r = await g.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: g.lastCode() } });
      expect(r.headers["set-cookie"], v).toMatch(/Max-Age=2592000$/);
    }
    const max = setup({ env: { AUTH_SESSION_DAYS: "365" } });
    await max.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    const r = await max.call("POST", "/api/auth/verify", {
      json: { email: "dana@example.test", code: max.lastCode() },
    });
    expect(r.headers["set-cookie"]).toMatch(/Max-Age=31536000$/);
  });

  it("a session past its expiry reads nobody", async () => {
    const h = setup({ env: { AUTH_SESSION_DAYS: "1" } });
    const token = await h.signIn("dana@example.test");
    h.clock.t += 86_400_000 - 1;
    expect((await h.call("GET", "/api/auth/me", { token })).status).toBe(200);
    h.clock.t += 1;
    expect((await h.call("GET", "/api/auth/me", { token })).status).toBe(401);
  });

  it("a wrong code, a missing code record and an expired code are 400 and set no cookie", async () => {
    const h = setup();
    const none = await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: "123456" } });
    expect(none.status).toBe(400);
    expect(none.json).toEqual({ error: WRONG });
    await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    const right = h.lastCode();
    const wrong = right === "000000" ? "000001" : "000000";
    for (const code of [wrong, "12345", "abcdef", undefined]) {
      const r = await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code } });
      expect(r.status, String(code)).toBe(400);
      expect(r.json).toEqual({ error: WRONG });
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
    h.clock.t += 600_000; // the code has expired
    const late = await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: right } });
    expect(late.status).toBe(400);
    expect(late.json).toEqual({ error: WRONG });
    expect(h.filesIn("sessions")).toEqual([]);
  });

  it("a bad email is 400 enter a valid email address", async () => {
    const h = setup();
    const r = await h.call("POST", "/api/auth/verify", { json: { email: "nope", code: "123456" } });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: BAD_EMAIL });
  });

  it("every try is counted; 5 wrong tries void the code (4 wrong then right still signs in)", async () => {
    const h = setup();
    await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    const right = h.lastCode();
    const wrong = right === "999999" ? "999998" : "999999";
    for (let i = 1; i <= 5; i++) {
      expect(
        (await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: wrong } })).status,
      ).toBe(400);
      const rec: any = await h.stores.codes!.get(codeIdOf("dana@example.test"));
      if (i < 5) expect(rec.tries).toBe(i);
      else expect(rec).toBeNull();
    }
    expect(
      (await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: right } })).status,
    ).toBe(400);

    // the control: four wrong tries, then the right code
    h.clock.t += 31_000;
    await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    const fresh = h.lastCode();
    const bad = fresh === "999999" ? "999998" : "999999";
    for (let i = 0; i < 4; i++)
      await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: bad } });
    expect(
      (await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: fresh } })).status,
    ).toBe(200);
  });

  it.each([
    ["ConflictError", () => new ConflictError()],
    ["NotFoundError", () => new NotFoundError()],
  ])(
    "a verify whose tries update fails with %s answers 400 and never signs in, even with the right code",
    async (_n, make) => {
      let fail = false;
      const h = setup({
        wrapStores: (s) => ({
          ...s,
          codes: {
            ...s.codes!,
            put: async (r: any) => {
              if (fail && "codeHash" in r && r.tries > 0) throw make();
              return s.codes!.put(r);
            },
          },
        }),
      });
      await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
      fail = true;
      const r = await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: h.lastCode() } });
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ error: WRONG });
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect(h.filesIn("sessions")).toEqual([]);
      expect(h.audits.filter((e) => e.action === "auth.signin")).toEqual([]);
      expect(await h.stores.accounts.list()).toEqual([]);
    },
  );

  it("30 verify tries per IP per hour, then 429", async () => {
    const h = setup();
    for (let i = 0; i < 30; i++) {
      expect(
        (await h.call("POST", "/api/auth/verify", { json: { email: `v${i}@example.test`, code: "123456" } })).status,
      ).toBe(400);
    }
    const r = await h.call("POST", "/api/auth/verify", { json: { email: "v30@example.test", code: "123456" } });
    expect(r.status).toBe(429);
    expect(
      (
        await h.call("POST", "/api/auth/verify", {
          json: { email: "v31@example.test", code: "123456" },
          ip: "198.51.100.4",
        })
      ).status,
    ).toBe(400);
    h.clock.t += HOUR;
    expect(
      (await h.call("POST", "/api/auth/verify", { json: { email: "v32@example.test", code: "123456" } })).status,
    ).toBe(400);
  });
});

describe("accounts on sign-in", () => {
  it("an old account found by email keeps its id and sees its order", async () => {
    const h = setup();
    await h.stores.accounts.put({
      id: "entra-old-1",
      email: "Dana.Levi@Example.test",
      firstSeen: "2026-01-01T00:00:00.000Z",
      lastSeen: "2026-01-01T00:00:00.000Z",
      orderIds: ["fam-old00001"],
      capOverrideUsd: null,
    });
    await seedOrder(h.stores, { id: "fam-old00001", ownerId: "entra-old-1" });
    const token = await h.signIn("dana.levi@example.test");
    const s = await h.stores.sessions!.get(sha(token));
    expect(s!.userId).toBe("entra-old-1");
    const order = await h.call("GET", "/api/orders/fam-old00001", { token });
    expect(order.status).toBe(200);
    expect(order.json.orderId).toBe("fam-old00001");
    const accounts = await h.stores.accounts.list();
    expect(accounts.map((a) => a.id)).toEqual(["entra-old-1"]);
    expect(accounts[0]).toMatchObject({
      email: "dana.levi@example.test",
      lastSeen: new Date(h.clock.t).toISOString(),
      orderIds: ["fam-old00001"],
    });
  });

  it("two different-case spellings map to one account", async () => {
    const h = setup();
    const first = await h.signIn("Noa@Example.test");
    const made = await h.call("POST", "/api/orders", { token: first, json: { consent: true, adult: true } });
    expect(made.status).toBe(201);
    const second = await h.signIn("NOA@EXAMPLE.TEST");
    expect(second).not.toBe(first);
    const a = (await h.stores.sessions!.get(sha(first)))!.userId;
    const b = (await h.stores.sessions!.get(sha(second)))!.userId;
    expect(a).toBe(b);
    expect(a).toBe(newUserIdOf("noa@example.test"));
    for (const t of [first, second]) {
      expect((await h.stores.sessions!.get(sha(t)))!.email).toBe("noa@example.test");
      expect((await h.call("GET", "/api/auth/me", { token: t })).json).toEqual({
        email: "noa@example.test",
        profile: null,
        needsProfile: true,
      });
    }
    expect(h.fake.sent.map((m) => m.to)).toEqual(["noa@example.test", "noa@example.test"]);
    expect((await h.stores.accounts.list()).map((x) => x.id)).toEqual([a]);
    expect((await h.call("GET", `/api/orders/${made.json.orderId}`, { token: second })).status).toBe(200);
  });

  it("a new account takes the orders already made under its id", async () => {
    const h = setup();
    const id = newUserIdOf("ruth@example.test");
    await seedOrder(h.stores, { id: "fam-pre00001", ownerId: id });
    await h.signIn("ruth@example.test");
    expect((await h.stores.accounts.get(id))!.orderIds).toEqual(["fam-pre00001"]);
  });

  it("a ConflictError on create re-reads the account and signs in", async () => {
    let raced = false;
    const h = setup({
      wrapStores: (s) => ({
        ...s,
        accounts: {
          ...s.accounts,
          findByEmail: s.accounts.findByEmail!.bind(s.accounts),
          put: async (a) => {
            if (!a.etag && !raced) {
              raced = true; // another sign-in made it first
              await s.accounts.put({ ...a, firstSeen: "2026-01-01T00:00:00.000Z" });
              throw new ConflictError();
            }
            return s.accounts.put(a);
          },
        },
      }),
    });
    const token = await h.signIn("eli@example.test");
    expect(raced).toBe(true);
    const id = newUserIdOf("eli@example.test");
    expect((await h.stores.sessions!.get(sha(token)))!.userId).toBe(id);
    const list = await h.stores.accounts.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id,
      firstSeen: "2026-01-01T00:00:00.000Z",
      lastSeen: new Date(h.clock.t).toISOString(),
    });
  });
});

describe("GET /api/auth/me", () => {
  it("401 sign in first without a session", async () => {
    const h = setup();
    const r = await h.call("GET", "/api/auth/me");
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: "sign in first" });
    expect((await h.call("GET", "/api/auth/me", { token: makeToken() })).status).toBe(401);
  });

  it("the dev reader answers DEV_USER_EMAIL, or 'dev user' when it is unset", async () => {
    const withEmail = setup({ env: { AUTH_MODE: "dev", DEV_USER_EMAIL: "dev@example.test" } });
    expect((await withEmail.call("GET", "/api/auth/me", { remoteHost: "127.0.0.1" })).json).toEqual({
      email: "dev@example.test",
      profile: null,
      needsProfile: true,
    });
    const without = setup({ env: { AUTH_MODE: "dev" } });
    const r = await without.call("GET", "/api/auth/me", { remoteHost: "127.0.0.1" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ email: "dev user", profile: null, needsProfile: true });
    expect((await without.call("GET", "/api/auth/me", { remoteHost: "10.0.0.9" })).status).toBe(401);
  });

  it("the SWA principal header signs nobody in", async () => {
    const h = setup();
    const forged = Buffer.from(
      JSON.stringify({
        identityProvider: "familyid",
        userId: "u1",
        userDetails: "x@example.test",
        userRoles: ["authenticated"],
      }),
    ).toString("base64");
    expect((await h.call("GET", "/api/auth/me", { headers: { "x-ms-client-principal": forged } })).status).toBe(401);
    expect((await h.call("GET", "/api/orders/fam-x", { headers: { "x-ms-client-principal": forged } })).status).toBe(
      401,
    );
  });
});

describe("POST /api/auth/logout", () => {
  it("deletes this session and clears the cookie", async () => {
    const h = setup();
    const token = await h.signIn("dana@example.test");
    const other = await h.signIn("dana@example.test");
    const r = await h.call("POST", "/api/auth/logout", { token });
    expect(r.status).toBe(204);
    expect(r.body).toBeNull();
    expect(r.headers["set-cookie"]).toBe("__Host-fb_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    expect((await h.call("GET", "/api/auth/me", { token })).status).toBe(401);
    expect((await h.call("GET", "/api/auth/me", { token: other })).status).toBe(200);
    expect(h.filesIn("sessions")).toEqual([`${sha(other)}.json`]);
  });

  it("everywhere: true deletes every session of the user and no one else's", async () => {
    const h = setup();
    const a1 = await h.signIn("dana@example.test");
    const a2 = await h.signIn("Dana@example.test");
    const b = await h.signIn("noa@example.test");
    const r = await h.call("POST", "/api/auth/logout", { token: a1, json: { everywhere: true } });
    expect(r.status).toBe(204);
    expect(r.headers["set-cookie"]).toMatch(/Max-Age=0$/);
    expect((await h.call("GET", "/api/auth/me", { token: a1 })).status).toBe(401);
    expect((await h.call("GET", "/api/auth/me", { token: a2 })).status).toBe(401);
    expect((await h.call("GET", "/api/auth/me", { token: b })).status).toBe(200);
  });

  it("everywhere: false deletes only this session", async () => {
    const h = setup();
    const a1 = await h.signIn("dana@example.test");
    const a2 = await h.signIn("dana@example.test");
    expect((await h.call("POST", "/api/auth/logout", { token: a1, json: { everywhere: false } })).status).toBe(204);
    expect((await h.call("GET", "/api/auth/me", { token: a2 })).status).toBe(200);
  });

  it("not signed in: 204 with the clearing cookie", async () => {
    const h = setup();
    for (const token of [null, makeToken()]) {
      const r = await h.call("POST", "/api/auth/logout", { token });
      expect(r.status).toBe(204);
      expect(r.headers["set-cookie"]).toBe(signOutCookie());
    }
  });

  it("a bad body is 400", async () => {
    const h = setup();
    expect((await h.call("POST", "/api/auth/logout", { json: { everywhere: "yes" } })).status).toBe(400);
    expect((await h.call("POST", "/api/auth/logout", { json: [] })).status).toBe(400);
  });
});

describe("other /api/auth paths and missing stores", () => {
  it("any other path or method is 404 (POST /api/auth/otp-send included: the removed Entra route has no dispatch)", async () => {
    const h = setup();
    for (const [m, p] of [
      ["GET", "/api/auth/start"],
      ["PUT", "/api/auth/verify"],
      ["POST", "/api/auth/me"],
      ["GET", "/api/auth/logout"],
      ["POST", "/api/auth/nope"],
      ["GET", "/api/auth"],
      ["POST", "/api/auth/otp-send"],
      ["GET", "/api/auth/me/x"],
    ]) {
      const r = await h.call(m, p, { json: m === "GET" ? undefined : {} });
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.json).toEqual({ error: "not found" });
    }
  });

  it.each([
    ["codes", (s: Stores): Stores => ({ ...s, codes: undefined })],
    ["sessions", (s: Stores): Stores => ({ ...s, sessions: undefined })],
    [
      "accounts.findByEmail",
      (s: Stores): Stores => ({
        ...s,
        accounts: { get: s.accounts.get, put: s.accounts.put, list: s.accounts.list, delete: s.accounts.delete },
      }),
    ],
  ])("without %s every /api/auth route answers 503 sign-in is not set up", async (_n, wrap) => {
    const h = setup({ wrapStores: wrap });
    for (const [m, p, json] of [
      ["POST", "/api/auth/start", { email: "dana@example.test" }],
      ["POST", "/api/auth/verify", { email: "dana@example.test", code: "123456" }],
      ["GET", "/api/auth/me", undefined],
      ["POST", "/api/auth/logout", undefined],
    ] as const) {
      const r = await h.call(m, p, { json });
      expect(r.status, `${m} ${p}`).toBe(503);
      expect(r.json).toEqual({ error: "sign-in is not set up" });
    }
    expect(h.fake.sent).toHaveLength(0);
  });

  it("a store failure is a plain 500 and onError gets only the error's name, never the email", async () => {
    const h = setup({
      wrapStores: (s) => ({
        ...s,
        codes: {
          ...s.codes!,
          get: async (id: string) => {
            throw new TypeError(`store refused ${id} for dana@example.test`);
          },
        },
      }),
    });
    const r = await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" } });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "something went wrong" });
    expect(h.errors).toHaveLength(1);
    const e = h.errors[0] as Error;
    expect(e.name).toBe("TypeError");
    expect(`${e.message} ${e.stack}`).not.toContain("dana");
    const v = await h.call("POST", "/api/auth/verify", { json: { email: "dana@example.test", code: "123456" } });
    expect(v.status).toBe(500);
    expect(
      `${String(v.body)} ${h.errors.map((x) => `${(x as Error).message} ${(x as Error).stack}`).join(" ")}`,
    ).not.toMatch(/dana|123456/);
  });
});

describe("Origin check on changing requests", () => {
  it("a present Origin that differs from SITE_URL's origin is 403 wrong origin, on auth and order routes", async () => {
    const h = setup({ env: { SITE_URL: `${SITE}/` } });
    const evil = { origin: "https://evil.example.test" };
    const r = await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" }, headers: evil });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: "wrong origin" });
    expect(h.fake.sent).toHaveLength(0);
    expect(
      (await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" }, headers: { origin: "null" } }))
        .status,
    ).toBe(403);
    expect(
      (
        await h.call("POST", "/api/auth/start", {
          json: { email: "dana@example.test" },
          headers: { origin: "http://book.example.test" },
        })
      ).status,
    ).toBe(403);
    const token = await h.signIn("noa@example.test");
    expect(
      (await h.call("POST", "/api/orders", { token, json: { consent: true, adult: true }, headers: evil })).status,
    ).toBe(403);
    expect((await h.call("POST", "/api/auth/logout", { token, headers: evil })).status).toBe(403);
    expect((await h.call("GET", "/api/auth/me", { token })).status).toBe(200); // the logout above did nothing
    // GET is never checked
    expect((await h.call("GET", "/api/auth/me", { token, headers: evil })).status).toBe(200);
    // the same origin and no Origin header pass
    h.clock.t += 31_000;
    expect(
      (await h.call("POST", "/api/auth/start", { json: { email: "dana@example.test" }, headers: { origin: SITE } }))
        .status,
    ).toBe(202);
    expect((await h.call("POST", "/api/orders", { token, json: { consent: true, adult: true } })).status).toBe(201);
  });

  it("skipped when SITE_URL is unset", async () => {
    const h = setup({ env: { SITE_URL: "" } });
    expect(
      (
        await h.call("POST", "/api/auth/start", {
          json: { email: "dana@example.test" },
          headers: { origin: "https://evil.example.test" },
        })
      ).status,
    ).toBe(202);
  });

  it("skipped when AUTH_MODE=dev", async () => {
    const h = setup({ env: { SITE_URL: SITE, AUTH_MODE: "dev" } });
    const r = await h.call("POST", "/api/orders", {
      json: { consent: true, adult: true },
      headers: { origin: "http://localhost:5173" },
      remoteHost: "127.0.0.1",
    });
    expect(r.status).toBe(201);
  });
});
