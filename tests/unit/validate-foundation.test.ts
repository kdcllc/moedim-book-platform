import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("scripts/validate-book.mjs");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

let root: string;
let book: any;

const run = () => {
  const r = spawnSync("node", [SCRIPT, root], { encoding: "utf8" });
  return { code: r.status, out: r.stdout };
};
const referenced = () => book.pages.find((p: any) => p.image?.file).image.file as string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "validate-foundation-"));
  mkdirSync(join(root, "book"), { recursive: true });
  cpSync("tests/fixtures/books/hanukkah/book.json", join(root, "book", "book.json"));
  book = JSON.parse(readFileSync(join(root, "book", "book.json"), "utf8"));
  for (const p of book.pages)
    for (const f of [p.image?.file, p.coloring?.file]) {
      if (!f) continue;
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), PNG);
    }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("validate-book foundation picture budget", () => {
  it("fails a referenced picture of 409601 bytes, rounding the size up", () => {
    const file = referenced();
    writeFileSync(join(root, file), Buffer.alloc(409601));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `${file} is 401 KB (over the 400 KB reader budget; make a smaller reader copy in the admin Books view)`,
    );
  });

  it("fails a referenced coloring page of 409601 bytes, naming that coloring file", () => {
    const page = book.pages.find((p: any) => p.coloring?.file);
    const file = page.coloring.file as string;
    writeFileSync(join(root, file), Buffer.alloc(409601));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${file} is 401 KB`);
    expect(r.out).toContain(`page ${page.number}: ${file}`);
  });

  it("passes a referenced picture of exactly 409600 bytes", () => {
    writeFileSync(join(root, referenced()), Buffer.alloc(409600));
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("reader budget");
  });

  it("does not check a big file the book does not reference", () => {
    mkdirSync(join(root, "images"), { recursive: true });
    const stray = join(root, "images", "unreferenced-stray.png");
    writeFileSync(stray, Buffer.alloc(900000));
    expect(existsSync(stray)).toBe(true);
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("reader budget");
  });
});

describe("validate-book checks field", () => {
  const runWith = (checks: unknown) => {
    writeFileSync(join(root, "book", "book.json"), JSON.stringify({ ...book, checks }));
    return run();
  };

  it("reports a checks field that is not an object, naming it", () => {
    for (const bad of [true, null, []]) {
      const r = runWith(bad);
      expect(r.code).toBe(1);
      expect(r.out).toContain('"checks" must be an object');
    }
  });

  it("reports a lampstand that is not a boolean and an unknown key", () => {
    const r = runWith({ lampstand: "yes", menorah: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain("checks.lampstand must be true or false");
    expect(r.out).toContain('checks: unknown key "menorah"');
  });

  it("accepts a boolean lampstand", () => {
    const r = runWith({ lampstand: true });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("checks");
  });
});
