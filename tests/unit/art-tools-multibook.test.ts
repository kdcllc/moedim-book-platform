import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const ac = (await import("../../scripts/art-copies.mjs")) as {
  artPaths: (root: string, id?: string) => Record<string, string>;
};
// @ts-expect-error plain .mjs script, no type declarations
const cl = (await import("../../scripts/check-lampstand.mjs")) as {
  parseArgs: (argv: string[]) => { opts?: Record<string, unknown>; error?: string };
};

const REPO = join(__dirname, "..", "..");
const GENERATE = join(REPO, "scripts", "generate-images.sh");
const ART_COPIES = join(REPO, "scripts", "art-copies.mjs");
const LAMPSTAND = join(REPO, "scripts", "check-lampstand.mjs");
const FIXTURE = join(REPO, "tests", "fixtures", "books", "sample", "book.json");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "art-multibook-"));
  // The sample fixture as a catalog book (its picture names are relative to the book's own folder).
  const book = JSON.parse(readFileSync(FIXTURE, "utf8"));
  mkdirSync(join(root, "public", "books", "sample"), { recursive: true });
  writeFileSync(join(root, "public", "books", "sample", "book.json"), JSON.stringify(book, null, 2));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// No key, no endpoint, no network: a dry run calls nothing.
const cleanEnv = () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (typeof v === "string" && !k.startsWith("AZURE_") && k !== "BOOK" && k !== "BOOK_ID") env[k] = v;
  return env;
};
const gen = (args: string[], extra: [string, string][] = []) =>
  spawnSync("bash", [GENERATE, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...cleanEnv(), ...Object.fromEntries(extra) },
  });

describe("generate-images.sh --book / BOOK_ID", () => {
  it("--dry-run --book sample names the sample book file and art folder", () => {
    const r = gen(["--dry-run", "--book", "sample"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(join(root, "public", "books", "sample", "book.json"));
    expect(r.stdout).toContain(join(root, "art", "books", "sample"));
    expect(r.stdout).toContain("images/p01.jpg");
    expect(existsSync(join(root, "art"))).toBe(false);
  });

  it("BOOK_ID=sample does the same, and --book wins over BOOK_ID", () => {
    const r = gen(["--dry-run"], [["BOOK_ID", "sample"]]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(join(root, "public", "books", "sample", "book.json"));
    expect(r.stdout).toContain(join(root, "art", "books", "sample"));
    const w = gen(["--dry-run", "--book", "sample"], [["BOOK_ID", "no/such"]]);
    expect(w.status).toBe(0);
    expect(w.stdout).toContain(join(root, "art", "books", "sample"));
  });

  it("a flag with no value exits 2 instead of looping", () => {
    for (const flag of ["--book", "--only", "--pages"]) {
      const r = spawnSync("bash", [GENERATE, "--dry-run", flag], {
        cwd: root,
        encoding: "utf8",
        env: cleanEnv(),
        timeout: 10000,
      });
      expect(r.error, flag).toBeUndefined();
      expect(r.status, flag).toBe(2);
      expect(r.stderr).toContain("needs a value");
    }
  });

  it("an invalid id exits non-zero with 'bad book id' before any network call", () => {
    for (const args of [
      ["--book", "Bad/Id"],
      ["--book", ""],
      ["--book", "../x"],
    ]) {
      const r = gen(["--dry-run", ...args]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("bad book id");
    }
    const e = gen([], [["BOOK_ID", "UPPER"]]);
    expect(e.status).not.toBe(0);
    expect(e.stderr).toContain("bad book id");
  });
});

describe("artPaths", () => {
  it("keeps Hanukkah's paths and the sample book's come from bookPaths", () => {
    expect(ac.artPaths("/r")).toEqual({
      imagesDir: "/r/public/images",
      coloringDir: "/r/public/coloring",
      masterImagesDir: "/r/art/images",
      masterColoringDir: "/r/art/coloring",
      readerCopiesFile: "/r/art/reader-copies.json",
      workDir: "/r/art",
    });
    expect(ac.artPaths("/r", "hanukkah")).toEqual(ac.artPaths("/r"));
    expect(ac.artPaths("/r", "sample")).toEqual({
      imagesDir: "/r/public/books/sample/images",
      coloringDir: "/r/public/books/sample/coloring",
      masterImagesDir: "/r/art/books/sample/images",
      masterColoringDir: "/r/art/books/sample/coloring",
      readerCopiesFile: "/r/art/books/sample/reader-copies.json",
      workDir: "/r/art/books/sample",
    });
  });
});

describe("art-copies --book", () => {
  it("makes the sample reader copies under public/books/sample/ and records them in art/books/sample/", async () => {
    const big = await sharp({ create: { width: 600, height: 900, channels: 3, background: "#456" } })
      .jpeg()
      .toBuffer();
    const png = await sharp({ create: { width: 600, height: 900, channels: 3, background: "#fff" } })
      .png()
      .toBuffer();
    for (const [dir, name, data] of [
      ["images", "p00.jpg", big],
      ["images", "p01.jpg", big],
      ["coloring", "p01.png", png],
    ] as const) {
      mkdirSync(join(root, "art", "books", "sample", dir), { recursive: true });
      writeFileSync(join(root, "art", "books", "sample", dir, name), data);
    }
    const r = spawnSync("node", [ART_COPIES, "--root", root, "--book", "sample"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    for (const f of ["images/p00.jpg", "images/p01.jpg", "coloring/p01.png"])
      expect(existsSync(join(root, "public", "books", "sample", f))).toBe(true);
    const record = JSON.parse(readFileSync(join(root, "art", "books", "sample", "reader-copies.json"), "utf8"));
    expect(Object.keys(record.files).sort()).toEqual(["coloring/p01.png", "images/p00.jpg", "images/p01.jpg"]);
    // Nothing leaks into Hanukkah's folders.
    expect(existsSync(join(root, "public", "images"))).toBe(false);
    expect(existsSync(join(root, "art", "reader-copies.json"))).toBe(false);
    expect(existsSync(join(root, "art", "images"))).toBe(false);
  });

  it("rejects a bad id and reports a missing book with exit 2", () => {
    const bad = spawnSync("node", [ART_COPIES, "--root", root, "--book", "Bad/Id"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("bad book id");
    const none = spawnSync("node", [ART_COPIES, "--root", root, "--book", "nothere"], { encoding: "utf8" });
    expect(none.status).toBe(2);
    expect(none.stderr).toContain("public/books/nothere/book.json");
  });
});

describe("check-lampstand --book", () => {
  it("parseArgs takes an id or a .json path and rejects a bad value", () => {
    expect(cl.parseArgs(["--book", "sample"]).opts).toMatchObject({ bookId: "sample", book: "public/book/book.json" });
    expect(cl.parseArgs(["--book", "x/book.json"]).opts).toMatchObject({ book: "x/book.json" });
    expect(cl.parseArgs(["--book", "x/book.json"]).opts?.bookId).toBeUndefined();
    expect(cl.parseArgs(["--book", "Bad/Id"]).error).toMatch(/--book/);
    expect(cl.parseArgs(["--book"]).error).toMatch(/id or a path/);
  });

  it("--dry-run --book sample resolves the sample book and its art folder, calling nothing", () => {
    const env = cleanEnv();
    const r = spawnSync("node", [LAMPSTAND, "--dry-run", "--book", "sample"], { cwd: root, encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Dry run: nothing was called or written.");
    expect(r.stderr).toBe("");
    const missing = spawnSync("node", [LAMPSTAND, "--dry-run", "--book", "nothere"], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("public/books/nothere/book.json");
  });

  it("lists a lampstand page under art/books/<id>/ for a book that names one", () => {
    const file = join(root, "public", "books", "lamp", "book.json");
    mkdirSync(join(root, "public", "books", "lamp"), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        pages: [{ number: 2, image: { file: "images/p02.jpg", prompt: "The golden lampstand glows." } }],
      }),
    );
    const r = spawnSync("node", [LAMPSTAND, "--dry-run", "--book", "lamp"], {
      cwd: root,
      encoding: "utf8",
      env: cleanEnv(),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("page 2 picture: art/books/lamp/images/p02.jpg  (missing)");
  });
});
