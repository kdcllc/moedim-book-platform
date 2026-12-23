import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs scripts, no type declarations
import { syncBookVersion, withVersion } from "../../scripts/sync-book-version.mjs";
// @ts-expect-error plain .mjs scripts, no type declarations
import { compareVersions } from "../../scripts/version-is-newer.mjs";
import { needsResave } from "../../src/data";

describe("withVersion", () => {
  it("puts version right after subtitle and keeps the other keys in order", () => {
    const out = withVersion({ title: "T", subtitle: "S", language: "en", pages: [] }, "1.2.0");
    expect(Object.keys(out)).toEqual(["title", "subtitle", "version", "language", "pages"]);
    expect(out.version).toBe("1.2.0");
  });

  it("puts version after title when there is no subtitle, and replaces an old version", () => {
    const out = withVersion({ version: "0.9.0", title: "T", pages: [] }, "1.0.0");
    expect(Object.keys(out)).toEqual(["title", "version", "pages"]);
    expect(out.version).toBe("1.0.0");
  });
});

describe("syncBookVersion", () => {
  function files(pkgVersion: string, book: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "version-"));
    const pkg = join(dir, "package.json");
    const bookPath = join(dir, "book.json");
    writeFileSync(pkg, JSON.stringify({ name: "x", version: pkgVersion }));
    writeFileSync(bookPath, JSON.stringify(book, null, 2) + "\n");
    return { pkg, bookPath };
  }

  it("copies the package version into book.json, formatted like the project writes it", () => {
    const { pkg, bookPath } = files("2.0.1", { title: "T", subtitle: "S", pages: [] });
    expect(syncBookVersion(pkg, bookPath)).toEqual({ version: "2.0.1", changed: true });
    const text = readFileSync(bookPath, "utf8");
    expect(JSON.parse(text).version).toBe("2.0.1");
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2) + "\n");
  });

  it("leaves book.json untouched when the version already matches", () => {
    const { pkg, bookPath } = files("1.0.0", { title: "T", version: "1.0.0", pages: [] });
    const before = readFileSync(bookPath, "utf8");
    expect(syncBookVersion(pkg, bookPath)).toEqual({ version: "1.0.0", changed: false });
    expect(readFileSync(bookPath, "utf8")).toBe(before);
  });

  it("fails clearly when package.json has no version", () => {
    const { pkg, bookPath } = files("", { title: "T", pages: [] });
    expect(() => syncBookVersion(pkg, bookPath)).toThrow(/no "version"/);
  });
});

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
