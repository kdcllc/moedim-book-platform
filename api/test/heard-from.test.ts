// The "how they heard" values are written three times (the API cannot import runtime values from src/create); the two
// unexported API copies are read from their source text so they cannot drift from HEARD_FROM.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HEARD_FROM } from "../../src/create/api-types.js";

/** The string list of the one `const HEARD ... = [...]` in an API source file. */
function heardIn(path: string): string[] {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const found = [...source.matchAll(/\bconst HEARD\b[^=]*=\s*\[([^\]]*)\]/g)];
  expect(found, `one HEARD list in ${path}`).toHaveLength(1);
  return [...(found[0]?.[1] ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
}

describe("heard-from values", () => {
  it.each(["../src/adapters/accounts.ts", "../src/auth/routes.ts"])("%s has the same list as HEARD_FROM", (path) => {
    expect(heardIn(path).sort()).toEqual([...HEARD_FROM].sort());
  });
});
