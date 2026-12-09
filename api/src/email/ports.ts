// Frozen contract of the sign-in email feature (Entra OnOtpSend custom extension -> ACS Email).
// Tasks 02 (core), 03 (sender and function) and 04 build against these names. The only runtime code is
// readEmailSettings. Fields may gain optional members only.

/** The `type` of the Entra callout for the one-time-passcode send event. */
export const OTP_SEND_EVENT_TYPE = "microsoft.graph.authenticationEvent.emailOtpSend";

/** The success answer Entra expects: send nothing more, continue with the default behaviour. */
export const OTP_SEND_SUCCESS = {
  data: {
    "@odata.type": "microsoft.graph.OnOtpSendResponseData",
    actions: [{ "@odata.type": "microsoft.graph.OtpSend.continueWithDefaultBehavior" }],
  },
} as const;

/** The parsed Entra callout. */
export interface OtpSendEvent {
  tenantId: string;
  /** `data.authenticationContext.correlationId`, or "" when absent. */
  correlationId: string;
  /** `data.otpContext.identifier` */
  email: string;
  /** `data.otpContext.onetimecode` */
  code: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Throws on failure. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Resolves true only for a valid Entra-issued token for this extension. */
export type OtpTokenVerifier = (authorizationHeader: string | undefined) => Promise<boolean>;

export interface EmailSettings {
  mode: "acs" | "fake";
  /** null in fake mode. */
  acsEndpoint: string | null;
  sender: string;
  tenantId: string;
  extensionAppId: string;
  callerAppId: string;
}

export interface OtpSendResult {
  status: number;
  body: unknown;
}

export interface OtpSendHandlerDeps {
  settings: EmailSettings;
  verify: OtpTokenVerifier;
  sender: EmailSender;
  log: (message: string) => void;
}

export type CreateOtpSendHandler = (
  deps: OtpSendHandlerDeps,
) => (headers: Record<string, string>, body: Uint8Array | null) => Promise<OtpSendResult>;

/** Entra's authentication events service app (the `azp`/`appid` of its tokens). */
export const DEFAULT_OTP_CALLER_APP_ID = "99045fe1-7639-4a75-9d4a-577b6ca3810f";

/** The settings, or null when the feature is off or incomplete. No defaults except the caller app id. */
export function readEmailSettings(env: Record<string, string | undefined>): EmailSettings | null {
  const mode = env.EMAIL_MODE;
  if (mode !== "acs" && mode !== "fake") return null;
  const sender = env.EMAIL_SENDER;
  const tenantId = env.OTP_TENANT_ID;
  const extensionAppId = env.OTP_EXTENSION_APP_ID;
  if (!sender || !tenantId || !extensionAppId) return null;
  let acsEndpoint: string | null = null;
  if (mode === "acs") {
    if (!env.ACS_ENDPOINT) return null;
    acsEndpoint = env.ACS_ENDPOINT;
  }
  return {
    mode,
    acsEndpoint,
    sender,
    tenantId,
    extensionAppId,
    callerAppId: env.OTP_CALLER_APP_ID || DEFAULT_OTP_CALLER_APP_ID,
  };
}
