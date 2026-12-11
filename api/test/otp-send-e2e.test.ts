// End to end through handleOtpSend: Entra-shaped request, locally signed token, real verifier and handler, fake sender.
import { HttpRequest, type InvocationContext } from "@azure/functions";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeEmailSender } from "../src/email/fake.js";
import {
  DEFAULT_OTP_CALLER_APP_ID,
  OTP_SEND_EVENT_TYPE,
  OTP_SEND_SUCCESS,
  readEmailSettings,
  type EmailMessage,
  type EmailSender,
  type OtpTokenVerifier,
} from "../src/email/ports.js";
import { createEntraTokenVerifier } from "../src/email/verify-token.js";
import { handleOtpSend } from "../src/functions/otp-send.js";
import { createSessionReader } from "../src/core/auth.js";
import { createCoreHandler } from "../src/core/handler.js";
import { foundation, makeHarness } from "./helpers.js";
import type { Stores, Workflow } from "../src/ports.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const EXT = "22222222-3333-4444-5555-666666666666";
const CALLER = "99045fe1-7639-4a75-9d4a-577b6ca3810f";
const ADDRESS = "someone@example.test";
const CODE = "48151623";
const ENV = { EMAIL_MODE: "fake", OTP_TENANT_ID: TENANT, OTP_EXTENSION_APP_ID: EXT, EMAIL_SENDER: "noreply@example.test" };

let privateKey: CryptoKey;
let verify: OtpTokenVerifier;
const fetchSpy = vi.fn(() => {
  throw new Error("network is forbidden in tests");
});

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const settings = readEmailSettings(ENV)!;
  verify = createEntraTokenVerifier(settings, createLocalJWKSet({ keys: [jwk] }));
});

beforeEach(() => {
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

async function bearer(aud = EXT): Promise<string> {
  const jwt = await new SignJWT({ azp: CALLER })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(`https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return `Bearer ${jwt}`;
}

const validBody = () => ({
  type: OTP_SEND_EVENT_TYPE,
  data: {
    tenantId: TENANT,
    authenticationContext: { correlationId: "corr-1234" },
    otpContext: { identifier: ADDRESS, onetimecode: CODE },
  },
});

function request(body: unknown, authorization?: string): HttpRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization) headers.authorization = authorization;
  return new HttpRequest({ method: "POST", url: "http://localhost/api/auth/otp-send", headers, body: { string: JSON.stringify(body) } });
}

function makeContext() {
  const logs: string[] = [];
  const ctx = {
    log: (...a: unknown[]) => logs.push(a.join(" ")),
    error: (...a: unknown[]) => logs.push(a.join(" ")),
    warn: (...a: unknown[]) => logs.push(a.join(" ")),
  } as unknown as InvocationContext;
  return { ctx, logs };
}

describe("handleOtpSend end to end", () => {
  it("case 1: valid token and body -> 200 success body and exactly one email with the code", async () => {
    const sender = createFakeEmailSender();
    const { ctx } = makeContext();
    const res = await handleOtpSend(request(validBody(), await bearer()), ctx, { env: ENV, verify, sender });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body as string)).toEqual(OTP_SEND_SUCCESS);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].to).toBe(ADDRESS);
    expect(sender.sent[0].text).toContain(CODE);
    expect(sender.sent[0].html).toContain(CODE);
  });

  it("case 2: same body with a token for another audience -> 401 and no message", async () => {
    const sender = createFakeEmailSender();
    const { ctx } = makeContext();
    const res = await handleOtpSend(request(validBody(), await bearer("some-other-app")), ctx, { env: ENV, verify, sender });
    expect(res.status).toBe(401);
    expect(sender.sent).toHaveLength(0);
  });

  it("case 2b: no Authorization header -> 401 and no message", async () => {
    const sender = createFakeEmailSender();
    const res = await handleOtpSend(request(validBody()), makeContext().ctx, { env: ENV, verify, sender });
    expect(res.status).toBe(401);
    expect(sender.sent).toHaveLength(0);
  });

  it("case 3: valid token, body without data.otpContext -> 400 and no message", async () => {
    const sender = createFakeEmailSender();
    const body = { type: OTP_SEND_EVENT_TYPE, data: { tenantId: TENANT, authenticationContext: { correlationId: "corr-1" } } };
    const res = await handleOtpSend(request(body, await bearer()), makeContext().ctx, { env: ENV, verify, sender });
    expect(res.status).toBe(400);
    expect(sender.sent).toHaveLength(0);
  });

  it("case 4: a throwing sender -> 500, one attempt, logs free of the address and the code", async () => {
    const attempts: EmailMessage[] = [];
    const sender: EmailSender = {
      async send(m) {
        attempts.push(m);
        throw new Error(`boom for ${m.to} code ${CODE}`);
      },
    };
    const { ctx, logs } = makeContext();
    const res = await handleOtpSend(request(validBody(), await bearer()), ctx, { env: ENV, verify, sender });
    expect(res.status).toBe(500);
    expect(attempts).toHaveLength(1);
    expect(logs.length).toBeGreaterThan(0);
    const all = logs.join("\n") + String(res.body);
    expect(all).not.toContain(ADDRESS);
    expect(all).not.toContain("example.test");
    expect(all).not.toContain(CODE);
  });

  it("case 5: EMAIL_MODE unset -> 503 and no message", async () => {
    const sender = createFakeEmailSender();
    const { EMAIL_MODE: _omit, ...env } = ENV;
    const res = await handleOtpSend(request(validBody(), await bearer()), makeContext().ctx, { env, verify, sender });
    expect(res.status).toBe(503);
    expect(sender.sent).toHaveLength(0);
  });

  it("case 7: an empty OTP_CALLER_APP_ID falls back to the default caller app id", () => {
    const settings = readEmailSettings({ ...ENV, OTP_CALLER_APP_ID: "" });
    expect(settings?.callerAppId).toBe("99045fe1-7639-4a75-9d4a-577b6ca3810f");
    expect(DEFAULT_OTP_CALLER_APP_ID).toBe("99045fe1-7639-4a75-9d4a-577b6ca3810f");
  });
});

describe("case 6: /api/auth/otp-send is not a core route (forged SWA principal)", () => {
  it.each(["GET", "PUT", "DELETE"])("%s answers 404 and touches no store", async method => {
    const touched: string[] = [];
    const trap = (name: string) =>
      new Proxy({}, { get: (_t, prop) => { touched.push(`${name}.${String(prop)}`); throw new Error("store touched"); } });
    const stores = { orders: trap("orders"), files: trap("files"), costs: trap("costs"), audit: trap("audit") } as unknown as Stores;
    const workflow: Workflow = {
      start: async () => { touched.push("workflow.start"); throw new Error("workflow touched"); },
      status: async () => { touched.push("workflow.status"); throw new Error("workflow touched"); },
    };
    const handler = createCoreHandler({ stores, workflow, foundation, readPrincipal: createSessionReader(stores) });
    const principal = Buffer.from(
      JSON.stringify({ identityProvider: "familyid", userId: "forged-user", userDetails: ADDRESS, userRoles: ["authenticated"] }),
    ).toString("base64");
    const res = await handler({
      method,
      path: "/api/auth/otp-send",
      query: {},
      headers: { "x-ms-client-principal": principal },
      body: null,
      remoteHost: "10.0.0.1",
    });
    expect(res.status).toBe(404);
    expect(touched).toEqual([]);
  });

  it("the control: the same forged header on a real order route is not a user (401), so the 404 above is the auth path", async () => {
    const stores = makeHarness().stores;
    const handler = createCoreHandler({
      stores,
      workflow: { start: async () => ({ instanceId: "x" }), status: async () => "unknown" },
      foundation,
      readPrincipal: createSessionReader(stores),
    });
    const principal = Buffer.from(JSON.stringify({ identityProvider: "familyid", userId: "u1", userRoles: ["authenticated"] })).toString("base64");
    const res = await handler({ method: "GET", path: "/api/orders/nope", query: {}, headers: { "x-ms-client-principal": principal }, body: null, remoteHost: "10.0.0.1" });
    expect(res.status).toBe(401);
    const otp = await handler({ method: "GET", path: "/api/auth/otp-send", query: {}, headers: { "x-ms-client-principal": principal }, body: null, remoteHost: "10.0.0.1" });
    expect(otp.status).toBe(404);
  });
});
