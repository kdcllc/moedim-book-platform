import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createOtpSendHandler } from "../src/email/handler.js";
import { OTP_SEND_EVENT_TYPE, OTP_SEND_SUCCESS, type EmailMessage, type EmailSettings } from "../src/email/ports.js";
import { buildSignInEmail } from "../src/email/template.js";
import { createEntraTokenVerifier } from "../src/email/verify-token.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const EXT = "ext-app-id";
const CALLER = "99045fe1-7639-4a75-9d4a-577b6ca3810f";
const settings: EmailSettings = {
  mode: "fake",
  acsEndpoint: null,
  sender: "noreply@example.test",
  tenantId: TENANT,
  extensionAppId: EXT,
  callerAppId: CALLER,
};

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let verify: ReturnType<typeof createEntraTokenVerifier>;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  jwks = createLocalJWKSet({ keys: [jwk] });
  verify = createEntraTokenVerifier(settings, jwks);
});

interface Opts {
  iss?: string;
  aud?: string;
  azp?: string | null;
  appid?: string;
  exp?: string | number | null;
  key?: CryptoKey;
}
async function token(o: Opts = {}): Promise<string> {
  const claims: Record<string, unknown> = {};
  if (o.azp !== null) claims.azp = o.azp ?? CALLER;
  if (o.appid) claims.appid = o.appid;
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(o.iss ?? `https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
    .setAudience(o.aud ?? EXT)
    .setIssuedAt();
  if (o.exp !== null) jwt.setExpirationTime(o.exp ?? "5m");
  return jwt.sign(o.key ?? privateKey);
}
const bearer = async (o?: Opts) => `Bearer ${await token(o)}`;

describe("createEntraTokenVerifier", () => {
  it("accepts a valid token with a tenant-id host issuer", async () => {
    expect(await verify(await bearer())).toBe(true);
  });
  it("accepts a valid token with a domain-name host issuer", async () => {
    expect(await verify(await bearer({ iss: `https://contoso.ciamlogin.com/${TENANT}/v2.0` }))).toBe(true);
  });
  it("accepts appid when azp is absent", async () => {
    expect(await verify(await bearer({ azp: null, appid: CALLER }))).toBe(true);
  });
  it("accepts an upper-case tenant id in settings", async () => {
    const v = createEntraTokenVerifier({ ...settings, tenantId: TENANT.toUpperCase() }, jwks);
    expect(await v(await bearer())).toBe(true);
  });

  it.each([
    ["wrong tenant id in the path", `https://x.ciamlogin.com/99999999-2222-3333-4444-555555555555/v2.0`],
    ["non-ciamlogin host", `https://x.example.test/${TENANT}/v2.0`],
    ["lookalike host (dots unescaped)", `https://aXciamloginXcom/${TENANT}/v2.0`],
    ["lookalike path (dot unescaped)", `https://x.ciamlogin.com/${TENANT}/v2X0`],
    ["trailing slash", `https://x.ciamlogin.com/${TENANT}/v2.0/`],
    ["v1 issuer", `https://sts.windows.net/${TENANT}/`],
    ["http scheme", `http://x.ciamlogin.com/${TENANT}/v2.0`],
  ])("rejects %s", async (_n, iss) => {
    expect(await verify(await bearer({ iss }))).toBe(false);
  });

  it("rejects a wrong audience, caller, missing caller, expiry and signature", async () => {
    expect(await verify(await bearer({ aud: "someone-else" }))).toBe(false);
    expect(await verify(await bearer({ azp: "other-app" }))).toBe(false);
    expect(await verify(await bearer({ azp: null }))).toBe(false);
    expect(await verify(await bearer({ exp: Math.floor(Date.now() / 1000) - 3600 }))).toBe(false);
    expect(await verify(await bearer({ key: otherKey }))).toBe(false);
  });

  it("rejects a token without exp, a null azp with appid, and a non-RS256 token", async () => {
    expect(await verify(await bearer({ exp: null }))).toBe(false);
    const nullAzp = await new SignJWT({ azp: null, appid: CALLER })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
      .setAudience(EXT)
      .setExpirationTime("5m")
      .sign(privateKey);
    expect(await verify(`Bearer ${nullAzp}`)).toBe(false);
    const hs = await new SignJWT({ azp: CALLER })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(`https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
      .setAudience(EXT)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("0123456789abcdef0123456789abcdef"));
    expect(await verify(`Bearer ${hs}`)).toBe(false);
    const ps = await generateKeyPair("PS256", { extractable: true });
    const psJwk: JWK = { ...(await exportJWK(ps.publicKey)), kid: "k2" }; // no alg, like Entra's JWKS
    const psVerify = createEntraTokenVerifier(settings, createLocalJWKSet({ keys: [psJwk] }));
    const psToken = await new SignJWT({ azp: CALLER })
      .setProtectedHeader({ alg: "PS256", kid: "k2" })
      .setIssuer(`https://${TENANT}.ciamlogin.com/${TENANT}/v2.0`)
      .setAudience(EXT)
      .setExpirationTime("5m")
      .sign(ps.privateKey);
    expect(await psVerify(`Bearer ${psToken}`)).toBe(false);
  });

  it("returns false (never throws) for missing or garbage headers", async () => {
    expect(await verify(undefined)).toBe(false);
    expect(await verify("")).toBe(false);
    expect(await verify(await token())).toBe(false); // no Bearer prefix
    expect(await verify(`Basic ${await token()}`)).toBe(false);
    expect(await verify("Bearer not-a-jwt")).toBe(false);
    expect(await verify("Bearer a.b.c")).toBe(false);
  });
});

describe("buildSignInEmail", () => {
  const msg = buildSignInEmail("someone@example.test", "123456");
  it("carries the code, title, expiry line and publisher in both parts", () => {
    expect(msg.subject).toBe("Your sign-in code for The Story of Hanukkah");
    expect(msg.to).toBe("someone@example.test");
    for (const part of [msg.html, msg.text]) {
      expect(part).toContain("123456");
      expect(part).toContain("The Story of Hanukkah");
      expect(part).toContain("This code expires soon. If it stops working, ask for a new one.");
      expect(part).toContain("If you didn't ask for this code, you can ignore this email.");
      expect(part).toContain("moedim.dev");
    }
    expect(msg.html).toContain('lang="en"');
    expect(msg.html).toContain("<title>");
    expect(msg.html).not.toMatch(/minutes/);
  });
  it("escapes html in to and code, and has no images", () => {
    const m = buildSignInEmail("<script>alert(1)</script>@example.test", "<b>1</b>");
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).not.toContain("<b>1</b>");
    expect(m.html).not.toContain("<img");
  });
});

describe("createOtpSendHandler", () => {
  const EMAIL = "someone@example.test";
  const CODE = "987654";
  const goodBody = (extra: Record<string, unknown> = {}, otp: Record<string, unknown> = {}) =>
    new TextEncoder().encode(
      JSON.stringify({
        type: OTP_SEND_EVENT_TYPE,
        data: {
          tenantId: "t-1",
          authenticationContext: { correlationId: "corr-1" },
          otpContext: { identifier: EMAIL, onetimecode: CODE, ...otp },
          ...extra,
        },
      }),
    );
  function setup(opts: { ok?: boolean; fail?: boolean } = {}) {
    const sent: EmailMessage[] = [];
    const logs: string[] = [];
    const handle = createOtpSendHandler({
      settings,
      verify: async () => opts.ok !== false,
      sender: {
        send: async (m) => {
          sent.push(m);
          if (opts.fail) throw new Error(`boom ${m.to} ${m.text}`);
        },
      },
      log: (l) => logs.push(l),
    });
    return { handle, sent, logs };
  }
  const H = { authorization: "Bearer x" };

  it("answers 401 without reading the body when the token is bad", async () => {
    const { handle, sent } = setup({ ok: false });
    const r = await handle(H, new TextEncoder().encode("{not json"));
    expect(r).toEqual({ status: 401, body: { error: "unauthorized" } });
    expect(sent).toHaveLength(0);
  });

  it("answers 400 for bad bodies", async () => {
    const { handle, sent } = setup();
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
    const cases: Array<Uint8Array | null> = [
      null,
      new TextEncoder().encode("{not json"),
      enc({ type: OTP_SEND_EVENT_TYPE, data: {} }),
      enc([1]),
      goodBody({}, { identifier: "not-an-email" }),
      goodBody({}, { identifier: "a@b@c" }),
      goodBody({}, { identifier: "@" }),
      goodBody({}, { identifier: "a@" }),
      goodBody({}, { identifier: "@b" }),
      goodBody({}, { identifier: `${"a".repeat(250)}@example.test` }),
      goodBody({}, { onetimecode: "" }),
      goodBody({}, { onetimecode: "1".repeat(33) }),
    ];
    for (const c of cases) expect(await handle(H, c)).toEqual({ status: 400, body: { error: "bad request" } });
    expect(sent).toHaveLength(0);
  });

  it("answers 200 and sends one email", async () => {
    const { handle, sent, logs } = setup();
    const r = await handle(H, goodBody());
    expect(r).toEqual({ status: 200, body: OTP_SEND_SUCCESS });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(EMAIL);
    expect(sent[0].text).toContain(CODE);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("corr-1");
  });

  it("accepts a body with no type, and logs one extra line for an unexpected type", async () => {
    const a = setup();
    const noType = JSON.parse(new TextDecoder().decode(goodBody()));
    delete noType.type;
    expect((await a.handle(H, new TextEncoder().encode(JSON.stringify(noType)))).status).toBe(200);
    expect(a.logs).toHaveLength(1);
    const b = setup();
    const odd = { ...noType, type: "x".repeat(300) };
    expect((await b.handle(H, new TextEncoder().encode(JSON.stringify(odd)))).status).toBe(200);
    expect(b.logs).toHaveLength(2);
    expect(b.logs[0]).toBe(`unexpected event type: ${"x".repeat(100)}`);
  });

  it("logs a correlationId with a newline and an email as empty", async () => {
    const { handle, logs } = setup();
    const evil = `c\n${EMAIL}`;
    const r = await handle(H, goodBody({ authenticationContext: { correlationId: evil } }));
    expect(r.status).toBe(200);
    const all = JSON.stringify(logs);
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain("\\n");
    expect(logs[0]).toMatch(/correlationId=$/);
  });

  it("defaults tenantId and correlationId when absent", async () => {
    const { handle, logs } = setup();
    const body = new TextEncoder().encode(JSON.stringify({ data: { otpContext: { identifier: EMAIL, onetimecode: CODE } } }));
    expect((await handle(H, body)).status).toBe(200);
    expect(logs).toHaveLength(1);
  });

  it("answers 500 once without retry when the sender throws", async () => {
    const { handle, sent } = setup({ fail: true });
    const r = await handle(H, goodBody());
    expect(r).toEqual({ status: 500, body: { error: "could not send the sign-in email" } });
    expect(sent).toHaveLength(1);
  });

  it("never logs or answers with the email address or the code", async () => {
    for (const opts of [{}, { fail: true }, { ok: false }]) {
      const { handle, logs } = setup(opts);
      const r = await handle(H, goodBody({}, {}));
      const r2 = await handle(H, goodBody({}, { onetimecode: "" }));
      const all = JSON.stringify([logs, r, r2]);
      expect(all).not.toContain(EMAIL);
      expect(all).not.toContain(CODE);
    }
  });
});
