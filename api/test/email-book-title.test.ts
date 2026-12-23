import { describe, expect, it } from "vitest";
import { buildAdminNotice, buildCustomerNotice } from "../src/email/support.js";

describe("support notices name the order's own book", () => {
  it("no title argument reads as before, and null is neutral", () => {
    const hk = buildCustomerNotice("c@example.test", "t1", null, "The Story of Hanukkah");
    expect(hk.text.split("\n")[0]).toBe("The Story of Hanukkah");
    expect(hk.html).toContain(">The Story of Hanukkah</h1>");
    expect(buildAdminNotice("a@example.test", "t1", null).text.split("\n")[0]).toBe("The Story of Hanukkah");
    for (const m of [
      buildAdminNotice("a@example.test", "t1", null, null),
      buildCustomerNotice("c@example.test", "t1", null, "  "),
    ]) {
      expect(m.text.split("\n")[0]).toBe("Your family book");
      expect(m.html).not.toContain("Hanukkah");
    }
  });

  it("another book's title replaces Hanukkah in the text and the html, escaped", () => {
    const admin = buildAdminNotice("a@example.test", "t1", "https://x.example.test", "The Story of <Esther>");
    const customer = buildCustomerNotice("c@example.test", "t1", null, "The Story of Esther");
    expect(admin.text.split("\n")[0]).toBe("The Story of <Esther>");
    expect(admin.html).toContain(">The Story of &lt;Esther&gt;</h1>");
    expect(customer.html).not.toContain("Hanukkah");
    expect(customer.text).not.toContain("Hanukkah");
  });
});
