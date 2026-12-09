// Pure core of POST /api/auth/otp-send: token check, body check, one email. No Functions or ACS imports.
import { buildSignInEmail } from "./template.js";
import { OTP_SEND_EVENT_TYPE, OTP_SEND_SUCCESS, type CreateOtpSendHandler, type OtpSendEvent } from "./ports.js";

const dec = new TextDecoder();

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function looksLikeEmail(s: string): boolean {
  if (s.length === 0 || s.length > 254 || /\s/.test(s)) return false;
  const parts = s.split("@");
  return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
}

export const createOtpSendHandler: CreateOtpSendHandler = (deps) => async (headers, body) => {
  if (!(await deps.verify(headers["authorization"]))) {
    deps.log("otp-send: unauthorized");
    return { status: 401, body: { error: "unauthorized" } };
  }

  let event: OtpSendEvent | null = null;
  let type: unknown;
  try {
    if (body) {
      const parsed: unknown = JSON.parse(dec.decode(body));
      if (isObj(parsed)) {
        type = parsed.type;
        const data = isObj(parsed.data) ? parsed.data : {};
        const otp = isObj(data.otpContext) ? data.otpContext : null;
        const auth = isObj(data.authenticationContext) ? data.authenticationContext : {};
        if (otp && typeof otp.identifier === "string" && typeof otp.onetimecode === "string") {
          const email = otp.identifier;
          const code = otp.onetimecode;
          if (looksLikeEmail(email) && code.length > 0 && code.length <= 32) {
            event = {
              tenantId: typeof data.tenantId === "string" ? data.tenantId : "",
              correlationId:
                typeof auth.correlationId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(auth.correlationId) ? auth.correlationId : "",
              email,
              code,
            };
          }
        }
      }
    }
  } catch {
    event = null;
  }

  if (typeof type === "string" && type !== OTP_SEND_EVENT_TYPE) {
    deps.log(`unexpected event type: ${type.slice(0, 100)}`);
  }

  if (!event) {
    deps.log("otp-send: bad request");
    return { status: 400, body: { error: "bad request" } };
  }

  try {
    await deps.sender.send(buildSignInEmail(event.email, event.code));
  } catch {
    deps.log(`otp-send: send failed correlationId=${event.correlationId}`);
    return { status: 500, body: { error: "could not send the sign-in email" } };
  }
  deps.log(`otp-send: sent correlationId=${event.correlationId}`);
  return { status: 200, body: OTP_SEND_SUCCESS };
};
