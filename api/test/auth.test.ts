import { describe, expect, it } from "vitest";
import { SIGN_IN_PROVIDER, readDevPrincipal, readSwaPrincipal, selectPrincipalReader } from "../src/core/auth.js";
import type { CoreRequest } from "../src/ports.js";

const req = (headers: Record<string, string> = {}, remoteHost = "10.0.0.1"): CoreRequest => ({
  method: "GET",
  path: "/api/orders/x",
  query: {},
  headers,
  body: null,
  remoteHost,
});
const principal = (over: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({ identityProvider: "familyid", userId: "u-1", userDetails: "mim@example.test", userRoles: ["anonymous", "authenticated"], ...over })).toString("base64");
const withHeader = (v: string) => req({ "x-ms-client-principal": v });

describe("readSwaPrincipal", () => {
  it("decodes a valid familyid principal", () => {
    expect(readSwaPrincipal(withHeader(principal()))).toEqual({ userId: "u-1", email: "mim@example.test" });
  });

  it("gives a null email when userDetails is missing or empty", () => {
    expect(readSwaPrincipal(withHeader(principal({ userDetails: undefined })))?.email).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userDetails: "" })))?.email).toBeNull();
  });

  it("is null without the header", () => {
    expect(readSwaPrincipal(req())).toBeNull();
    expect(readSwaPrincipal(withHeader(""))).toBeNull();
  });

  it("is null for malformed base64 and for malformed JSON", () => {
    expect(readSwaPrincipal(withHeader("!!!not base64!!!"))).toBeNull();
    expect(readSwaPrincipal(withHeader(Buffer.from("{nope").toString("base64")))).toBeNull();
    expect(readSwaPrincipal(withHeader(Buffer.from("null").toString("base64")))).toBeNull();
    expect(readSwaPrincipal(withHeader(Buffer.from('"text"').toString("base64")))).toBeNull();
  });

  it("is null without the authenticated role, with no roles or with a non-array roles value", () => {
    expect(readSwaPrincipal(withHeader(principal({ userRoles: ["anonymous"] })))).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userRoles: [] })))).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userRoles: "authenticated" })))).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userRoles: undefined })))).toBeNull();
  });

  it("is null without a userId", () => {
    expect(readSwaPrincipal(withHeader(principal({ userId: "" })))).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userId: 5 })))).toBeNull();
    expect(readSwaPrincipal(withHeader(principal({ userId: undefined })))).toBeNull();
  });

  it("only the familyid provider is accepted; any other (github, aad, none) is null", () => {
    expect(SIGN_IN_PROVIDER).toBe("familyid");
    for (const identityProvider of ["github", "aad", "twitter", "FamilyId", "", undefined]) {
      expect(readSwaPrincipal(withHeader(principal({ identityProvider }))), String(identityProvider)).toBeNull();
    }
  });
});

describe("readDevPrincipal", () => {
  it("accepts the local machine", () => {
    for (const host of ["127.0.0.1", "::1", "localhost", "LOCALHOST"]) {
      expect(readDevPrincipal(req({}, host))).toEqual({ userId: "dev-user", email: null });
    }
  });

  it("refuses any other host", () => {
    for (const host of ["10.0.0.1", "192.168.1.5", "example.test", "127.0.0.2", ""]) {
      expect(readDevPrincipal(req({}, host)), host).toBeNull();
    }
  });
});

describe("selectPrincipalReader", () => {
  it("dev mode selects the dev reader and ignores the SWA header", () => {
    const read = selectPrincipalReader({ AUTH_MODE: "dev" });
    expect(read).toBe(readDevPrincipal);
    expect(read(withHeader(principal()))).toBeNull();   // remote host, no dev access
    expect(read(req({}, "127.0.0.1"))?.userId).toBe("dev-user");
  });

  it("everything else selects the SWA reader", () => {
    for (const env of [{}, { AUTH_MODE: "swa" }, { AUTH_MODE: "" }, { AUTH_MODE: undefined }]) {
      expect(selectPrincipalReader(env)).toBe(readSwaPrincipal);
    }
    expect(selectPrincipalReader({})(req({}, "127.0.0.1"))).toBeNull();
  });
});
