import { describe, expect, it } from "vitest";
import { readSupportEmailSettings } from "../src/email/support.js";

const base = {
  EMAIL_MODE: "acs",
  EMAIL_SENDER: "noreply@example.test",
  ACS_ENDPOINT: "https://acs.example.test",
};

describe("readSupportEmailSettings (the shared sender's settings)", () => {
  it("reads a complete acs configuration with exactly mode, acsEndpoint and sender", () => {
    expect(readSupportEmailSettings(base)).toEqual({
      mode: "acs",
      acsEndpoint: "https://acs.example.test",
      sender: "noreply@example.test",
    });
  });

  it("is off when EMAIL_MODE is absent or unknown", () => {
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: undefined })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: "" })).toBeNull();
    expect(readSupportEmailSettings({ ...base, EMAIL_MODE: "smtp" })).toBeNull();
    expect(readSupportEmailSettings({})).toBeNull();
  });

  it.each(["EMAIL_SENDER", "ACS_ENDPOINT"])("returns null when %s is missing or empty (acs mode)", (key) => {
    expect(readSupportEmailSettings({ ...base, [key]: undefined })).toBeNull();
    expect(readSupportEmailSettings({ ...base, [key]: "" })).toBeNull();
  });

  it("fake mode needs no ACS_ENDPOINT and reports it as null", () => {
    const s = readSupportEmailSettings({ ...base, EMAIL_MODE: "fake", ACS_ENDPOINT: "https://ignored.example.test" });
    expect(s?.mode).toBe("fake");
    expect(s?.acsEndpoint).toBeNull();
    expect(
      readSupportEmailSettings({ ...base, EMAIL_MODE: "fake", ACS_ENDPOINT: undefined, EMAIL_SENDER: "" }),
    ).toBeNull();
  });
});
