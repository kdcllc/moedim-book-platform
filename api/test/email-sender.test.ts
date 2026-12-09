import { HttpRequest, type InvocationContext } from "@azure/functions";
import type { TokenCredential } from "@azure/identity";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createAcsEmailSender } from "../src/email/acs.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import { createEmailSender } from "../src/email/index.js";
import { OTP_SEND_SUCCESS, type EmailMessage, type EmailSettings } from "../src/email/ports.js";
import { readSupportEmailSettings, supportEmailSender } from "../src/email/support.js";
import { createEntraTokenVerifier } from "../src/email/verify-token.js";
import { handleHttp } from "../src/functions/http.js";
import { handleOtpSend } from "../src/functions/otp-send.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const EXT = "ext-app-id";
const CALLER = "99045fe1-7639-4a75-9d4a-577b6ca3810f";
const msg: EmailMessage = { to: "ima@example.test", subject: "Your code", html: "<p>123456</p>", text: "123456" };
const credential: TokenCredential = { getToken: async () => null };
const ENV = { EMAIL_MODE: "fake", EMAIL_SENDER: "noreply@example.test", OTP_TENANT_ID: TENANT, OTP_EXTENSION_APP_ID: EXT };

const ctx = (): InvocationContext => ({ log: vi.fn(), error: vi.fn() }) as unknown as InvocationContext;
const req = (method: string, path = "/api/auth/otp-send", init: { headers?: Record<string, string>; body?: string } = {}) =>
  new HttpRequest({ method, url: `http://localhost:7071${path}`, headers: init.headers, body: init.body === undefined ? undefined : { string: init.body } });

describe("ACS sender", () => {
  it("sends the payload with tracking off and no key", async () => {
    const beginSend = vi.fn(async () => ({}) as never);
    await createAcsEmailSender("https://acs.example.test", "noreply@example.test", credential, { beginSend }).send(msg);
    expect(beginSend).toHaveBeenCalledTimes(1);
    const payload = (beginSend.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(payload).toEqual({
      senderAddress: "noreply@example.test",
      recipients: { to: [{ address: "ima@example.test" }] },
      content: { subject: "Your code", html: "<p>123456</p>", plainText: "123456" },
      disableUserEngagementTracking: true,
    });
    expect(JSON.stringify(payload)).not.toMatch(/key|connectionString/i);
  });

  it("does not wait for the poller to finish", async () => {
    const poll = vi.fn();
    const beginSend = vi.fn(async () => ({ pollUntilDone: poll }) as never);
    await createAcsEmailSender("https://acs.example.test", "s@example.test", credential, { beginSend }).send(msg);
    expect(poll).not.toHaveBeenCalled();
  });

  it("throws an error without the address or the code", async () => {
    const beginSend = vi.fn(async () => {
      throw new Error("rejected ima@example.test 123456");
    });
    const err = await createAcsEmailSender("https://acs.example.test", "s@example.test", credential, { beginSend })
      .send(msg)
      .catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("ima@example.test");
    expect((err as Error).message).not.toContain("123456");
  });
});

describe("fake sender and createEmailSender", () => {
  it("stores messages in memory", async () => {
    const s = createFakeEmailSender();
    await s.send(msg);
    expect(s.sent).toEqual([msg]);
  });

  it("chooses by mode", async () => {
    const base: EmailSettings = { mode: "fake", acsEndpoint: null, sender: "s@example.test", tenantId: TENANT, extensionAppId: EXT, callerAppId: CALLER };
    const fake = createEmailSender(base, {});
    await fake.send(msg);
    expect((fake as ReturnType<typeof createFakeEmailSender>).sent).toHaveLength(1);
    const acs = createEmailSender({ ...base, mode: "acs", acsEndpoint: "https://acs.example.test" }, {});
    expect((acs as Partial<ReturnType<typeof createFakeEmailSender>>).sent).toBeUndefined();
  });

  it("throws in acs mode without an endpoint", () => {
    const s: EmailSettings = { mode: "acs", acsEndpoint: null, sender: "s@example.test", tenantId: TENANT, extensionAppId: EXT, callerAppId: CALLER };
    expect(() => createEmailSender(s, {})).toThrow("ACS_ENDPOINT is required in acs mode");
  });
});

describe("handleOtpSend", () => {
  let key: CryptoKey;
  let token: string;
  let verify: ReturnType<typeof createEntraTokenVerifier>;
  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    key = pair.privateKey;
    const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    verify = createEntraTokenVerifier(
      { mode: "fake", acsEndpoint: null, sender: "s@example.test", tenantId: TENANT, extensionAppId: EXT, callerAppId: CALLER },
      createLocalJWKSet({ keys: [jwk] }),
    );
    token = await new SignJWT({ azp: CALLER })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
      .setAudience(EXT)
      .setExpirationTime("5m")
      .sign(key);
  });
  const body = JSON.stringify({ type: "microsoft.graph.authenticationEvent.emailOtpSend", data: { tenantId: TENANT, otpContext: { identifier: "ima@example.test", onetimecode: "123456" } } });

  it("answers 503 when the env is unset", async () => {
    const r = await handleOtpSend(req("POST"), ctx(), { env: {} });
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body as string)).toEqual({ error: "sign-in email is not configured" });
  });

  it("answers 401 with no token", async () => {
    const r = await handleOtpSend(req("POST", undefined, { body }), ctx(), { env: ENV, verify });
    expect(r.status).toBe(401);
    expect(r.headers).toMatchObject({ "cache-control": "no-store", "content-type": "application/json; charset=utf-8" });
  });

  it("answers 200 and sends one email with stubbed deps", async () => {
    const sender = createFakeEmailSender();
    const r = await handleOtpSend(req("POST", undefined, { body, headers: { Authorization: `Bearer ${token}` } }), ctx(), { env: ENV, verify, sender });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body as string)).toEqual(OTP_SEND_SUCCESS);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].to).toBe("ima@example.test");
  });

  it("answers 500 when something unexpected throws", async () => {
    const c = ctx();
    const r = await handleOtpSend(req("POST", undefined, { body }), c, { env: ENV, verify: async () => { throw new Error("boom"); } });
    expect(r.status).toBe(500);
    expect(c.error).toHaveBeenCalledWith("unexpected error in otp-send: Error");
    expect(JSON.stringify([(c.error as ReturnType<typeof vi.fn>).mock.calls, (c.log as ReturnType<typeof vi.fn>).mock.calls])).not.toContain("boom");
    expect(JSON.parse(r.body as string)).toEqual({ error: "something went wrong" });
  });
});

describe("dispatch in handleHttp", () => {
  it("hands POST /api/auth/otp-send to the OTP handler (503 with EMAIL_MODE unset)", async () => {
    const saved = process.env.EMAIL_MODE;
    delete process.env.EMAIL_MODE;
    try {
      const r = await handleHttp(req("POST"), ctx());
      expect(r.status).toBe(503);
      expect(JSON.parse(r.body as string)).toEqual({ error: "sign-in email is not configured" });
    } finally {
      if (saved !== undefined) process.env.EMAIL_MODE = saved;
    }
  });

  it("does not dispatch GET on that path", async () => {
    const r = await handleHttp(req("GET"), ctx());
    expect(String(r.body ?? "")).not.toContain("sign-in email is not configured");
  });
});

describe("support notices: readSupportEmailSettings and supportEmailSender", () => {
  const base = { EMAIL_MODE: "acs", EMAIL_SENDER: "noreply@example.test", ACS_ENDPOINT: "https://acs.example.test" };

  it("reads an acs configuration without any of the sign-in OTP ids", () => {
    expect(readSupportEmailSettings(base)).toEqual({ mode: "acs", acsEndpoint: "https://acs.example.test", sender: "noreply@example.test" });
  });

  it("reads a fake configuration and ignores ACS_ENDPOINT there", () => {
    expect(readSupportEmailSettings({ EMAIL_MODE: "fake", EMAIL_SENDER: "n@example.test", ACS_ENDPOINT: "https://ignored.example.test" })).toEqual({
      mode: "fake", acsEndpoint: null, sender: "n@example.test",
    });
  });

  it("is null for an unset or unknown mode, a missing sender, or acs without an endpoint", () => {
    expect(readSupportEmailSettings({})).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: undefined })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: "smtp" })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: "" })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_SENDER: undefined })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_SENDER: "" })).toBeNull();
    expect(readSupportEmailSettings({ ...base, ACS_ENDPOINT: undefined })).toBeNull();
    expect(readSupportEmailSettings({ ...base, ACS_ENDPOINT: "" })).toBeNull();
  });

  it("builds a working in-memory sender with EMAIL_MODE=fake and no OTP ids", async () => {
    const sender = supportEmailSender({ EMAIL_MODE: "fake", EMAIL_SENDER: "n@example.test" });
    expect(sender).toBeDefined();
    await sender!.send(msg);
    expect((sender as unknown as { sent: EmailMessage[] }).sent).toEqual([msg]);
  });

  it("builds an acs sender without OTP ids (not called here), and none when the settings are off or incomplete", () => {
    expect(typeof supportEmailSender(base)?.send).toBe("function");
    expect(supportEmailSender({})).toBeUndefined();
    expect(supportEmailSender({ EMAIL_MODE: "fake" })).toBeUndefined();
    expect(supportEmailSender({ EMAIL_MODE: "acs", EMAIL_SENDER: "n@example.test" })).toBeUndefined();
  });
});
