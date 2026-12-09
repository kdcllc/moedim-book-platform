import { describe, expect, it } from "vitest";
import { OTP_SEND_EVENT_TYPE, OTP_SEND_SUCCESS, readEmailSettings } from "../src/email/ports.js";

const base = {
  EMAIL_MODE: "acs",
  EMAIL_SENDER: "noreply@example.test",
  ACS_ENDPOINT: "https://acs.example.test",
  OTP_TENANT_ID: "tenant-1",
  OTP_EXTENSION_APP_ID: "app-1",
};

describe("readEmailSettings", () => {
  it("reads a complete acs configuration with the caller-app default", () => {
    expect(readEmailSettings(base)).toEqual({
      mode: "acs",
      acsEndpoint: "https://acs.example.test",
      sender: "noreply@example.test",
      tenantId: "tenant-1",
      extensionAppId: "app-1",
      callerAppId: "99045fe1-7639-4a75-9d4a-577b6ca3810f",
    });
  });

  it("honours OTP_CALLER_APP_ID", () => {
    expect(readEmailSettings({ ...base, OTP_CALLER_APP_ID: "other" })?.callerAppId).toBe("other");
  });

  it("is off when EMAIL_MODE is absent or unknown", () => {
    expect(readEmailSettings({ ...base, EMAIL_MODE: undefined })).toBeNull();
    expect(readEmailSettings({ ...base, EMAIL_MODE: "" })).toBeNull();
    expect(readEmailSettings({ ...base, EMAIL_MODE: "smtp" })).toBeNull();
    expect(readEmailSettings({})).toBeNull();
  });

  it.each(["EMAIL_SENDER", "OTP_TENANT_ID", "OTP_EXTENSION_APP_ID", "ACS_ENDPOINT"])(
    "returns null when %s is missing or empty (acs mode)",
    (key) => {
      expect(readEmailSettings({ ...base, [key]: undefined })).toBeNull();
      expect(readEmailSettings({ ...base, [key]: "" })).toBeNull();
    },
  );

  it("fake mode needs no ACS_ENDPOINT and reports it as null", () => {
    const s = readEmailSettings({ ...base, EMAIL_MODE: "fake", ACS_ENDPOINT: "https://ignored.example.test" });
    expect(s?.mode).toBe("fake");
    expect(s?.acsEndpoint).toBeNull();
    expect(readEmailSettings({ ...base, EMAIL_MODE: "fake", ACS_ENDPOINT: undefined, EMAIL_SENDER: "" })).toBeNull();
  });
});

describe("OnOtpSend constants", () => {
  it("match the Entra contract", () => {
    expect(OTP_SEND_EVENT_TYPE).toBe("microsoft.graph.authenticationEvent.emailOtpSend");
    expect(OTP_SEND_SUCCESS.data.actions[0]["@odata.type"]).toBe("microsoft.graph.OtpSend.continueWithDefaultBehavior");
  });
});
