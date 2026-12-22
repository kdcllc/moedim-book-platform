// Sign-in readers: the dev reader, the session reader (cookie -> session store) and selectPrincipalReader.
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { AUTH_COOKIE } from "../src/auth/ports.js";
import { makeToken, sessionIdOf } from "../src/auth/sessions.js";
import * as authModule from "../src/core/auth.js";
import { createSessionReader, readDevPrincipal, selectPrincipalReader } from "../src/core/auth.js";
import type { CoreRequest, Stores } from "../src/ports.js";
import { cleanTempRoots, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const req = (headers: Record<string, string> = {}, remoteHost = "10.0.0.1"): CoreRequest => ({
  method: "GET",
  path: "/api/orders/x",
  query: {},
  headers,
  body: null,
  remoteHost,
});
const swaHeader = Buffer.from(
  JSON.stringify({
    identityProvider: "familyid",
    userId: "u-forged",
    userDetails: "mim@example.test",
    userRoles: ["anonymous", "authenticated"],
  }),
).toString("base64");

/** fs stores with one session that ends `expiresInMs` after `t` (the reader's clock). */
async function withSession(expiresInMs = 86_400_000) {
  const stores = createFsStores(tempRoot());
  const t = Date.now();
  const token = makeToken();
  await stores.sessions!.create({
    id: sessionIdOf(token),
    userId: "u-dana",
    email: "dana@example.test",
    createdAt: new Date(t).toISOString(),
    expiresAt: new Date(t + expiresInMs).toISOString(),
    ttl: 86400,
  });
  return { stores, token, t };
}
const cookie = (token: string) => ({ cookie: `theme=dark; ${AUTH_COOKIE}=${token}; other=1` });

describe("readDevPrincipal", () => {
  it("accepts the local machine", () => {
    for (const host of ["127.0.0.1", "::1", "localhost", "LOCALHOST"]) {
      expect(readDevPrincipal(req({}, host), {})).toEqual({ userId: "dev-user", email: null });
    }
  });

  it("uses DEV_USER_EMAIL as the email when set", () => {
    expect(readDevPrincipal(req({}, "127.0.0.1"), { DEV_USER_EMAIL: " dev@example.test " })).toEqual({
      userId: "dev-user",
      email: "dev@example.test",
    });
  });

  it("refuses any other host", () => {
    for (const host of ["10.0.0.1", "192.168.1.5", "example.test", "127.0.0.2", ""]) {
      expect(readDevPrincipal(req({}, host), {}), host).toBeNull();
    }
  });
});

describe("createSessionReader", () => {
  it("reads the person of a valid session cookie", async () => {
    const { stores, token, t } = await withSession();
    const read = createSessionReader(stores, () => t);
    expect(await read(req(cookie(token)))).toEqual({ userId: "u-dana", email: "dana@example.test" });
  });

  it("is null for an expired session", async () => {
    const { stores, token, t } = await withSession(60_000);
    expect(await createSessionReader(stores, () => t + 60_000)(req(cookie(token)))).toBeNull();
    expect(await createSessionReader(stores, () => t + 59_000)(req(cookie(token)))).not.toBeNull(); // the control
  });

  it("is null without the cookie and for a token with no session", async () => {
    const { stores, t } = await withSession();
    const read = createSessionReader(stores, () => t);
    expect(await read(req())).toBeNull();
    expect(await read(req({ cookie: "theme=dark" }))).toBeNull();
    expect(await read(req(cookie(makeToken())))).toBeNull();
  });

  it("is null for a malformed cookie value or another cookie name", async () => {
    const { stores, token, t } = await withSession();
    const read = createSessionReader(stores, () => t);
    for (const bad of [token.slice(1), `${token}A`, `${token.slice(0, 42)}=`, `${token.slice(0, 42)}.`, ""]) {
      expect(await read(req({ cookie: `${AUTH_COOKIE}=${bad}` })), bad).toBeNull();
    }
    expect(await read(req({ cookie: `fb_session=${token}` }))).toBeNull();
    expect(await read(req({ cookie: `__Host-fb_session2=${token}` }))).toBeNull();
  });

  it("ignores the SWA principal header", async () => {
    const { stores, t } = await withSession();
    expect(await createSessionReader(stores, () => t)(req({ "x-ms-client-principal": swaHeader }))).toBeNull();
  });

  it("reads nobody when the sessions store, the codes store or accounts.findByEmail is missing", async () => {
    const { stores, token, t } = await withSession();
    const without: Stores[] = [
      { ...stores, sessions: undefined },
      { ...stores, codes: undefined },
      { ...stores, accounts: { ...stores.accounts, findByEmail: undefined } },
    ];
    for (const s of without) expect(await createSessionReader(s, () => t)(req(cookie(token)))).toBeNull();
  });
});

describe("selectPrincipalReader", () => {
  it("dev mode selects the dev reader (with DEV_USER_EMAIL) and ignores cookies and the SWA header", async () => {
    const { stores, token } = await withSession();
    const read = selectPrincipalReader({ AUTH_MODE: "dev", DEV_USER_EMAIL: "dev@example.test" }, stores);
    expect(await read(req({ "x-ms-client-principal": swaHeader, ...cookie(token) }))).toBeNull(); // remote host, no dev access
    expect(await read(req({}, "127.0.0.1"))).toEqual({ userId: "dev-user", email: "dev@example.test" });
  });

  it("everything else selects the session reader", async () => {
    const { stores, token, t } = await withSession();
    for (const env of [{}, { AUTH_MODE: "swa" }, { AUTH_MODE: "" }, { AUTH_MODE: undefined }]) {
      const read = selectPrincipalReader(env, stores, () => t);
      expect(await read(req(cookie(token)))).toEqual({ userId: "u-dana", email: "dana@example.test" });
      expect(await read(req({}, "127.0.0.1"))).toBeNull();
      expect(await read(req({ "x-ms-client-principal": swaHeader }))).toBeNull();
    }
  });

  it("the SWA reader and its provider constant are gone", () => {
    expect("readSwaPrincipal" in authModule).toBe(false);
    expect("SIGN_IN_PROVIDER" in authModule).toBe(false);
  });
});
