import { describe, expect, it } from "vitest";
import { buildSignInEmail } from "../src/email/template.js";

describe("the sign-in email", () => {
  it("names moedim.dev books in the subject, the first text line and the heading, never Hanukkah", () => {
    const m = buildSignInEmail("dana@example.com", "123456");
    const heading = /<h1[^>]*>([^<]*)<\/h1>/.exec(m.html)?.[1] ?? "";
    for (const part of [m.subject, m.text.split("\n")[0] ?? "", heading]) {
      expect(part).toContain("moedim.dev books");
      expect(part).not.toContain("Hanukkah");
    }
  });
});
