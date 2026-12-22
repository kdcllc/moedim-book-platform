import { HttpRequest, type InvocationContext } from "@azure/functions";
import type { TokenCredential } from "@azure/identity";
import { describe, expect, it, vi } from "vitest";
import { createAcsEmailSender } from "../src/email/acs.js";
import { createFakeEmailSender } from "../src/email/fake.js";
import { createEmailSender } from "../src/email/index.js";
import type { EmailMessage, EmailSettings } from "../src/email/ports.js";
import { readSupportEmailSettings, supportEmailSender } from "../src/email/support.js";
import { handleHttp } from "../src/functions/http.js";

// handleHttp builds its Durable client from the trigger's extra input, which a plain test context lacks; stub only getClient
// (the auth routes never touch the workflow) so the request reaches the core handler.
vi.mock("durable-functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("durable-functions")>()),
  getClient: () => ({}),
}));

const msg: EmailMessage = { to: "ima@example.test", subject: "Your code", html: "<p>123456</p>", text: "123456" };
const credential: TokenCredential = { getToken: async () => null };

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
    const base: EmailSettings = { mode: "fake", acsEndpoint: null, sender: "s@example.test" };
    const fake = createEmailSender(base, {});
    await fake.send(msg);
    expect((fake as ReturnType<typeof createFakeEmailSender>).sent).toHaveLength(1);
    const acs = createEmailSender({ ...base, mode: "acs", acsEndpoint: "https://acs.example.test" }, {});
    expect((acs as Partial<ReturnType<typeof createFakeEmailSender>>).sent).toBeUndefined();
  });

  it("throws in acs mode without an endpoint", () => {
    const s: EmailSettings = { mode: "acs", acsEndpoint: null, sender: "s@example.test" };
    expect(() => createEmailSender(s, {})).toThrow("ACS_ENDPOINT is required in acs mode");
  });
});

describe("support notices: readSupportEmailSettings and supportEmailSender", () => {
  const base = { EMAIL_MODE: "acs", EMAIL_SENDER: "noreply@example.test", ACS_ENDPOINT: "https://acs.example.test" };

  it("reads an acs configuration", () => {
    expect(readSupportEmailSettings(base)).toEqual({
      mode: "acs",
      acsEndpoint: "https://acs.example.test",
      sender: "noreply@example.test",
    });
  });

  it("reads a fake configuration and ignores ACS_ENDPOINT there", () => {
    expect(
      readSupportEmailSettings({
        EMAIL_MODE: "fake",
        EMAIL_SENDER: "n@example.test",
        ACS_ENDPOINT: "https://ignored.example.test",
      }),
    ).toEqual({
      mode: "fake",
      acsEndpoint: null,
      sender: "n@example.test",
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

  it("builds a working in-memory sender with EMAIL_MODE=fake", async () => {
    const sender = supportEmailSender({ EMAIL_MODE: "fake", EMAIL_SENDER: "n@example.test" });
    expect(sender).toBeDefined();
    await sender!.send(msg);
    expect((sender as unknown as { sent: EmailMessage[] }).sent).toEqual([msg]);
  });

  it("builds an acs sender (not called here), and none when the settings are off or incomplete", () => {
    expect(typeof supportEmailSender(base)?.send).toBe("function");
    expect(supportEmailSender({})).toBeUndefined();
    expect(supportEmailSender({ EMAIL_MODE: "fake" })).toBeUndefined();
    expect(supportEmailSender({ EMAIL_MODE: "acs", EMAIL_SENDER: "n@example.test" })).toBeUndefined();
  });
});

describe("dispatch in handleHttp: the removed Entra OTP route", () => {
  const ctx = (): InvocationContext => ({ log: vi.fn(), error: vi.fn() }) as unknown as InvocationContext;
  const req = (method: string, path: string, body?: string) =>
    new HttpRequest({
      method,
      url: `http://localhost:7071${path}`,
      body: body === undefined ? undefined : { string: body },
    });

  it("hands POST /api/auth/otp-send to the core, which answers 404 not found (never the old 503 or 200)", async () => {
    const body = JSON.stringify({
      type: "microsoft.graph.authenticationEvent.emailOtpSend",
      data: { otpContext: { identifier: "ima@example.test", onetimecode: "123456" } },
    });
    const r = await handleHttp(req("POST", "/api/auth/otp-send", body), ctx());
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body as string)).toEqual({ error: "not found" });
    // The same answer as any other unknown /api/auth path, so the route has no dispatch of its own.
    const other = await handleHttp(req("POST", "/api/auth/nope", "{}"), ctx());
    expect({ status: other.status, body: JSON.parse(other.body as string) }).toEqual({
      status: 404,
      body: { error: "not found" },
    });
  });
});
