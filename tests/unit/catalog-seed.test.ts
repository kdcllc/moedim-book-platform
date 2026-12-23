import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no type declarations
import { CATALOG_LANGUAGE, CATALOG_VERSION, LIMITS } from "../../scripts/catalog/seed.mjs";
import {
  CATALOG_AGES_MAX,
  CATALOG_SUBTITLE_MAX,
  CATALOG_TITLE_MAX,
  CATALOG_LANGUAGE as CONTRACT_LANGUAGE,
  CATALOG_VERSION as CONTRACT_VERSION,
} from "../../src/create/api-types";

// catalog:seed runs against a temp repo and a temp fs root; no Azure, no network.

const SEED = resolve("scripts/catalog/seed.mjs");
const FIXTURE = resolve("tests/fixtures/books/sample");

let repo: string;
let root: string;

const seed = (args: string[] = [], extraEnv: [string, string][] = []) => {
  const r = spawnSync("node", [SEED, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: Object.fromEntries([["PATH", process.env.PATH ?? ""], ["HOME", repo], ["STORE_FS_ROOT", root], ...extraEnv]),
  });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
};
const entryFile = (id: string) => join(root, "catalog", `${id}.json`);
const entry = (id: string) => JSON.parse(readFileSync(entryFile(id), "utf8"));

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "seed-repo-"));
  root = mkdtempSync(join(tmpdir(), "seed-store-"));
  mkdirSync(join(repo, "public", "book"), { recursive: true });
  writeFileSync(
    join(repo, "public", "book", "book.json"),
    JSON.stringify({
      title: "The Story of Hanukkah",
      version: "1.2.3",
      pages: [{ image: { file: "images/p00.jpg" } }],
    }),
  );
  cpSync(FIXTURE, join(repo, "public", "books", "sample"), { recursive: true });
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe("catalog:seed", () => {
  it("makes a valid entry from an over-long title and a bad language", () => {
    const file = join(repo, "public", "books", "sample", "book.json");
    const book = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({
        ...book,
        title: `  ${"T".repeat(300)}  `,
        subtitle: "S".repeat(300),
        ages: "A".repeat(90),
        language: "english",
        version: "one",
      }),
    );
    expect(seed(["--book", "sample"]).code).toBe(0);
    const e = entry("sample");
    expect(e.title).toBe("T".repeat(CATALOG_TITLE_MAX));
    expect(e.subtitle).toBe("S".repeat(CATALOG_SUBTITLE_MAX));
    expect(e.ages).toBe("A".repeat(CATALOG_AGES_MAX));
    expect(e.language).toBe("en");
    expect(e.version).toBe("0.0.0");
  });

  it("uses the same limits as the contract", () => {
    expect(LIMITS).toEqual({ title: CATALOG_TITLE_MAX, subtitle: CATALOG_SUBTITLE_MAX, ages: CATALOG_AGES_MAX });
    expect(CATALOG_VERSION.source).toBe(CONTRACT_VERSION.source);
    expect(CATALOG_LANGUAGE.source).toBe(CONTRACT_LANGUAGE.source);
  });

  it("first run creates Hanukkah and sample with the stated defaults", () => {
    const r = seed();
    expect(r.code).toBe(0);
    const h = entry("hanukkah");
    expect(h).toMatchObject({
      id: "hanukkah",
      status: "published",
      personalizable: true,
      version: "1.2.3",
      sortOrder: 0,
    });
    expect(h.bundle).toEqual({ kind: "static", bookUrl: "/book/book.json" });
    const s = entry("sample");
    expect(s).toMatchObject({
      id: "sample",
      title: "The Sample Lantern",
      subtitle: "A made-up test book",
      language: "en",
      version: "1.0.0",
      status: "draft",
      personalizable: false,
      sortOrder: 10,
      coverImage: "/books/sample/images/p00.jpg",
    });
    expect(s.bundle).toEqual({ kind: "static", bookUrl: "/books/sample/book.json" });
  });

  it("does not invent an entry for a missing book", () => {
    rmSync(join(repo, "public", "book"), { recursive: true, force: true });
    const r = seed();
    expect(r.code).toBe(0);
    expect(existsSync(entryFile("hanukkah"))).toBe(false);
    expect(existsSync(entryFile("sample"))).toBe(true);
    expect(seed(["--book", "hanukkah"]).code).toBe(1);
  });

  it("a second run changes nothing and says so", () => {
    seed();
    const before = [readFileSync(entryFile("hanukkah"), "utf8"), readFileSync(entryFile("sample"), "utf8")];
    const r = seed();
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing to change");
    expect([readFileSync(entryFile("hanukkah"), "utf8"), readFileSync(entryFile("sample"), "utf8")]).toEqual(before);
  });

  it("keeps an admin-edited status and title, and updates only the version", () => {
    seed();
    const edited = { ...entry("sample"), status: "published", title: "Admin Title", sortOrder: 5, version: "0.9.0" };
    writeFileSync(entryFile("sample"), JSON.stringify(edited));
    const r = seed();
    expect(r.code).toBe(0);
    expect(r.out).toContain("update sample version 0.9.0 -> 1.0.0");
    expect(entry("sample")).toMatchObject({
      status: "published",
      title: "Admin Title",
      sortOrder: 5,
      version: "1.0.0",
    });
  });

  it("--dry-run writes nothing but says what it would do", () => {
    const r = seed(["--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("would create hanukkah");
    expect(r.out).toContain("would create sample");
    expect(existsSync(join(root, "catalog"))).toBe(false);
  });

  it("--book sample seeds only sample", () => {
    expect(seed(["--book", "sample"]).code).toBe(0);
    expect(existsSync(entryFile("sample"))).toBe(true);
    expect(existsSync(entryFile("hanukkah"))).toBe(false);
  });

  it("exits 2 for bad arguments and 1 for an unknown book", () => {
    expect(seed(["--nope"]).code).toBe(2);
    expect(seed(["--book", "Bad Id"]).code).toBe(2);
    expect(seed(["--book", "ghost"]).code).toBe(1);
  });

  it("--help prints usage with the flags and exit codes", () => {
    const r = seed(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--dry-run");
    expect(r.out).toContain("Exit codes");
  });

  it("STORE=azure without COSMOS_ENDPOINT exits 1", () => {
    const r = seed([], [["STORE", "azure"]]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("COSMOS_ENDPOINT");
    expect(existsSync(join(root, "catalog"))).toBe(false);
  });

  it("never prints a URL scheme host", () => {
    const outs = [seed(), seed(), seed(["--dry-run"]), seed(["--help"]), seed([], [["STORE", "azure"]])].map(
      (r) => r.out,
    );
    for (const o of outs) expect(o).not.toContain("https://");
  });
});
