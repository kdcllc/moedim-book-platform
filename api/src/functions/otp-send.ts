// POST /api/auth/otp-send: the Entra OnOtpSend callout. Registers no function: handleHttp dispatches here.
import type { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { createEmailSender } from "../email/index.js";
import { createOtpSendHandler } from "../email/handler.js";
import { readEmailSettings, type EmailSender, type EmailSettings, type OtpSendResult, type OtpTokenVerifier } from "../email/ports.js";
import { createEntraTokenVerifier } from "../email/verify-token.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (status: number, body: unknown): HttpResponseInit => ({ status, headers: JSON_HEADERS, body: JSON.stringify(body) });

interface Overrides {
  env?: Record<string, string | undefined>;
  verify?: OtpTokenVerifier;
  sender?: EmailSender;
}

// One set per process (the env does not change while the host runs).
let cached: { settings: EmailSettings | null; verify?: OtpTokenVerifier; sender?: EmailSender } | undefined;

type Handler = (headers: Record<string, string>, body: Uint8Array | null) => Promise<OtpSendResult>;

export async function handleOtpSend(request: HttpRequest, context: InvocationContext, overrides?: Overrides): Promise<HttpResponseInit> {
  try {
    const env = overrides?.env ?? process.env;
    let settings: EmailSettings | null;
    let verify: OtpTokenVerifier | undefined;
    let sender: EmailSender | undefined;
    if (overrides) {
      settings = readEmailSettings(env);
      if (settings) {
        verify = overrides.verify ?? createEntraTokenVerifier(settings);
        sender = overrides.sender ?? createEmailSender(settings, env);
      }
    } else {
      cached ??= { settings: readEmailSettings(env) };
      settings = cached.settings;
      if (settings) {
        verify = cached.verify ??= createEntraTokenVerifier(settings);
        sender = cached.sender ??= createEmailSender(settings, env);
      }
    }
    if (!settings || !verify || !sender) return reply(503, { error: "sign-in email is not configured" });

    const handler: Handler = createOtpSendHandler({ settings, verify, sender, log: m => context.log(m) });
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const raw = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
    const res = await handler(headers, raw && raw.length ? raw : null);
    return reply(res.status, res.body);
  } catch (e) {
    context.error(`unexpected error in otp-send: ${e instanceof Error ? e.constructor.name : typeof e}`);
    return reply(500, { error: "something went wrong" });
  }
}
