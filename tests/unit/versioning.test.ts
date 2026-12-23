import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs scripts, no type declarations
import { compareVersions } from "../../scripts/version-is-newer.mjs";
import { needsResave } from "../../src/data";

describe("compareVersions", () => {
  it("orders by numeric parts, not as text", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("1.2.0", "1.2.1")).toBe(-1);
    expect(compareVersions("2.0.0", "1.99.99")).toBe(1);
    expect(compareVersions("1.2.0-beta", "1.2.0")).toBe(0);
  });
});

describe("needsResave", () => {
  it("re-saves only a book that was saved for another version", () => {
    expect(needsResave(null, "1.2.0")).toBe(false);
    expect(needsResave("1.2.0", "1.2.0")).toBe(false);
    expect(needsResave("1.1.1", "1.2.0")).toBe(true);
  });
});

describe("npm version", () => {
  it("no longer runs a script that changes a book file", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.scripts.version).toBeUndefined();
  });
});
