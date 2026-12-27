// The databases stack declares the `catalog` Cosmos container (partition /id), read as text (no terraform, no network).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(join(__dirname, "..", "..", "resources/databases/main.tf"), "utf8");

describe("catalog container in resources/databases", () => {
  it("declares catalog with partition key /id", () => {
    expect(main).toMatch(/^\s*catalog\s*=\s*\{\s*partition_key_path\s*=\s*"\/id"\s*\}\s*$/m);
  });

  it("declares books with partition key /id and no TTL", () => {
    expect(main).toMatch(/^\s*books\s*=\s*\{\s*partition_key_path\s*=\s*"\/id"\s*\}\s*$/m);
  });

  it("declares waitlist with partition key /id and no TTL", () => {
    expect(main).toMatch(/^\s*waitlist\s*=\s*\{\s*partition_key_path\s*=\s*"\/id"\s*\}\s*$/m);
  });

  it("keeps every earlier container", () => {
    for (const name of [
      "orders",
      "costs",
      "audit",
      "accounts",
      "settings",
      "support",
      "catalog",
      "codes",
      "sessions",
    ]) {
      expect(main).toMatch(new RegExp(`^\\s*${name}\\s*=\\s*\\{`, "m"));
    }
  });
});

const storageStack = readFileSync(join(__dirname, "..", "..", "resources/storage/main.tf"), "utf8");

describe("books container in resources/storage", () => {
  it("lists books among the data account containers and keeps the earlier ones", () => {
    const m = /containers\s*=\s*\[([^\]]*)\]/.exec(storageStack);
    expect(m).not.toBeNull();
    const names = [...(m?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    for (const n of ["photos", "work", "orders", "pdf", "books"]) expect(names).toContain(n);
  });

  it("deletes only photos/ by rule, never anything under books/", () => {
    const prefixes = [...storageStack.matchAll(/prefix_match\s*=\s*\[([^\]]*)\]/g)].flatMap((x) =>
      [...(x[1] ?? "").matchAll(/"([^"]+)"/g)].map((y) => y[1]),
    );
    expect(prefixes).toEqual(["photos/"]);
    expect(storageStack).not.toMatch(/prefix_match[^\n]*books/);
  });
});
