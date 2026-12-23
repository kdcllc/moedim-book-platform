import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no type declarations
import { validateBook } from "../../scripts/validate-book.mjs";

// The validator checks every book of a catalog (Hanukkah plus public/books/<id>/) in a temp repo.
const SCRIPT = resolve("scripts/validate-book.mjs");
const FIXTURE = resolve("tests/fixtures/books/sample");
const PKG = JSON.parse(readFileSync("package.json", "utf8"));

let repo: string;

const run = (...args: string[]) => {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: repo, encoding: "utf8" });
  return { code: r.status, out: r.stdout };
};
const sampleFile = (...p: string[]) => join(repo, "public", "books", "sample", ...p);
const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("expected a value");
  return v;
};
type SampleBook = { version: string; pages: { text: string[] }[] };
const editSample = (tweak: (b: SampleBook) => void) => {
  const b: SampleBook = JSON.parse(readFileSync(sampleFile("book.json"), "utf8"));
  tweak(b);
  writeFileSync(sampleFile("book.json"), JSON.stringify(b, null, 2));
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "books-"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", version: PKG.version }));
  mkdirSync(join(repo, "public", "book"), { recursive: true });
  cpSync("tests/fixtures/books/hanukkah/book.json", join(repo, "public", "book", "book.json"));
  cpSync(FIXTURE, sampleFile(), { recursive: true });
  editSample((b) => {
    b.version = PKG.version;
  });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("validate-book across the catalog", () => {
  it("checks Hanukkah and then the sample book", () => {
    const r = run("public");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^\d+ pages checked/m);
    expect(r.out).toContain("[sample] 2 pages checked. Pictures: 2. Coloring pages: 1.");
    expect(r.out.indexOf("pages checked")).toBeLessThan(r.out.indexOf("[sample]"));
  });

  it("prefixes a problem in the sample book with [sample]", () => {
    editSample((b) => {
      must(b.pages[1]).text = [];
    });
    const r = run("public");
    expect(r.code).toBe(1);
    expect(r.out).toContain("PROBLEM: [sample] page 1: no text");
  });

  it("--book sample checks only that book", () => {
    const r = run("public", "--book", "sample");
    expect(r.code).toBe(0);
    expect(r.out).toContain("[sample] 2 pages checked");
    expect(r.out.match(/pages checked/g)).toHaveLength(1);
  });

  it("--book hanukkah checks only Hanukkah, with no prefix", () => {
    editSample((b) => {
      must(b.pages[1]).text = [];
    });
    const r = run("public", "--book", "hanukkah");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("[sample]");
  });

  it("an unknown or invalid --book value exits 1", () => {
    for (const bad of ["nope", "Bad Id", ""]) {
      const r = run("public", "--book", bad);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`PROBLEM: unknown book ${bad}`);
    }
  });

  it("fails a sample picture over the 400 KB reader budget", () => {
    writeFileSync(sampleFile("images", "p01.jpg"), Buffer.alloc(401 * 1024));
    const r = run("public", "--book", "sample");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PROBLEM: \[sample\] page 1: images\/p01\.jpg is 401 KB/);
  });

  it("does not require the book version to equal package.json", () => {
    editSample((b) => {
      b.version = "0.0.1";
    });
    const r = run("public", "--book", "sample");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("differs from package.json");
  });

  it("with no book folder present says so and exits 0; a named missing book exits 1", () => {
    rmSync(join(repo, "public"), { recursive: true, force: true });
    mkdirSync(join(repo, "public"));
    const none = run("public");
    expect(none.code).toBe(0);
    expect(none.out).toContain("No book folder is present");
    const named = run("public", "--book", "sample");
    expect(named.code).toBe(1);
    expect(named.out).toContain("PROBLEM: unknown book sample");
  });

  it("fails a sample picture that points outside the sample's own folder", () => {
    for (const file of [
      "../../images/p01.jpg", // Hanukkah's folder
      "images/../p01.jpg",
      "coloring/p01.png", // a coloring page named as a picture
      "/images/p01.jpg",
      "books/sample/images/p01.jpg", // the public/-relative form
    ]) {
      editSample((b) => {
        (b.pages[1] as unknown as { image: { file: string } }).image.file = file;
      });
      const r = run("public", "--book", "sample");
      expect(r.code).toBe(1);
      expect(r.out).toContain(`PROBLEM: [sample] page 1: ${file} is outside this book's own folder (images/)`);
    }
  });

  it("fails a sample coloring page outside coloring/", () => {
    editSample((b) => {
      (b.pages[1] as unknown as { coloring: { file: string } }).coloring.file = "images/p01.png";
    });
    const r = run("public", "--book", "sample");
    expect(r.code).toBe(1);
    expect(r.out).toContain("PROBLEM: [sample] page 1: images/p01.png is outside this book's own folder (coloring/)");
  });

  it("resolves a sample picture against the sample's own folder, not public/", () => {
    // The file exists at public/books/sample/images/p01.jpg; a copy at public/images/p01.jpg must not be what counts.
    rmSync(sampleFile("images", "p01.jpg"));
    mkdirSync(join(repo, "public", "images"), { recursive: true });
    writeFileSync(join(repo, "public", "images", "p01.jpg"), "x");
    const r = run("public", "--book", "sample");
    expect(r.out).toContain("warning: [sample] page 1: picture not made yet (images/p01.jpg)");
  });

  it("warns, without failing, when the root is not a public/ folder", () => {
    cpSync(join(repo, "public"), join(repo, "site"), { recursive: true });
    const r = run("site");
    expect(r.code).toBe(0);
    expect(r.out).toContain("WARNING: site is not a public/ folder; checking Hanukkah only");
    expect(r.out).not.toContain("[sample]");
  });

  it("keeps the fixture out of this repo's public/ folder", () => {
    expect(existsSync(resolve("public", "books", "sample"))).toBe(false);
  });
});

describe("validate-book --order against a base book", () => {
  const writeOrder = (baseBook: string | undefined, version: string, pages: unknown[] = []) => {
    const dir = join(repo, "public", "orders", "o1");
    mkdirSync(dir, { recursive: true });
    const sample = JSON.parse(readFileSync(sampleFile("book.json"), "utf8"));
    const pz: Record<string, unknown> = {
      orderId: "o1",
      foundationVersion: version,
      createdAt: "2026-01-01T00:00:00Z",
      people: [{ id: "dad", name: "Dad", role: "abba", ageGroup: "adult" }],
      pages,
    };
    if (baseBook !== undefined) pz.baseBook = baseBook;
    writeFileSync(join(dir, "book.json"), JSON.stringify({ ...sample, version, personalization: pz }));
  };
  it("validates an order against the base book it names", () => {
    writeOrder("sample", PKG.version);
    const r = run("public", "--order", "o1");
    expect(r.code).toBe(0);
    expect(r.out).toContain("order o1: 2 pages checked");
  });

  it("compares the order's text with the named base book, not Hanukkah's", () => {
    writeOrder("sample", PKG.version);
    // The order copied the sample text; change it in the base book and the order no longer matches.
    editSample((b) => {
      must(b.pages[1]).text = ["Pip found a lantern and carried it home. Then it was dark."];
    });
    const r = run("public", "--order", "o1");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`page 1: "text" differs from the foundation`);
    expect(r.out).not.toContain("not in the foundation book");
  });

  it("fails when the base book is not in the catalog", () => {
    writeOrder("missing-book", PKG.version);
    const r = run("public", "--order", "o1");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PROBLEM: order o1: base book "missing-book" is not in the catalog`);
  });

  it("an order without baseBook is checked against Hanukkah", () => {
    // Hanukkah has its own version, apart from the app's.
    writeOrder(undefined, JSON.parse(readFileSync(join(repo, "public", "book", "book.json"), "utf8")).version);
    const r = run("public", "--order", "o1");
    expect(r.code).toBe(1);
    expect(r.out).toContain("differs from the foundation");
  });

  it("the default run also checks the orders present", () => {
    writeOrder("missing-book", PKG.version);
    const r = run("public");
    expect(r.code).toBe(1);
    expect(r.out).toContain("order o1:");
  });
});

describe("validateBook (pure rules)", () => {
  const book = () => JSON.parse(readFileSync(sampleFile("book.json"), "utf8"));

  it("passes the sample book given the names that exist", () => {
    const r = validateBook(book(), new Set(["images/p00.jpg", "images/p01.jpg", "coloring/p01.png"]), {
      catalogId: "sample",
    });
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ pages: 2, pictures: 2, coloring: 1 });
  });

  it("warns about a picture not in the set and fails a name outside the book's own folder", () => {
    const missing = validateBook(book(), new Set(["images/p00.jpg"]), { catalogId: "sample" });
    expect(missing.warnings.join("\n")).toContain("picture not made yet (images/p01.jpg)");
    const b = book();
    b.pages[1].image.file = "images/../x.jpg";
    const bad = validateBook(b, new Set(), { catalogId: "sample" });
    expect(bad.problems.join("\n")).toContain("outside this book's own folder");
  });

  it("reports a missing or non x.y.z version, and ignores package.json", () => {
    const files = new Set(["images/p00.jpg", "images/p01.jpg", "coloring/p01.png"]);
    const withVersion = (v: unknown) => {
      const b = book();
      if (v === undefined) delete b.version;
      else b.version = v;
      return validateBook(b, files, { catalogId: "sample" }).problems.join("\n");
    };
    expect(withVersion(undefined)).toContain('needs a "version"');
    expect(withVersion("1.0")).toContain('needs a "version"');
    expect(withVersion("1.0.0")).toBe("");
    expect(withVersion("0.0.1")).toBe("");
  });
});

describe("validate-book: the family profile", () => {
  const profile = {
    setting: "a walled hill town of a made-up kingdom",
    clothing: "plain woollen robes",
    heroes: ["pip"],
    notes: ["Guards wear grey cloaks."],
    mouse: { name: "garden mouse", look: "a little mouse in a green cap" },
  };
  const withFamily = (family: unknown) => {
    editSample((b) => {
      Object.assign(b, { family });
    });
    return run("public", "--book", "sample");
  };

  it("accepts a book without a family profile and one with a valid profile", () => {
    expect(run("public", "--book", "sample").code).toBe(0);
    expect(withFamily(profile).code).toBe(0);
    expect(withFamily({ ...profile, heroes: [], notes: [] }).code).toBe(0);
  });

  it.each([
    ["an empty setting", { ...profile, setting: "" }, "family.setting must be 1 to 300 characters"],
    [
      "a clothing text over 500 characters",
      { ...profile, clothing: "c".repeat(501) },
      "family.clothing must be 1 to 500",
    ],
    [
      "a hero that is not in the cast",
      { ...profile, heroes: ["nobody"] },
      'family.heroes: "nobody" is not in the cast',
    ],
    ["eleven notes", { ...profile, notes: Array(11).fill("note") }, "family.notes must be a list of at most 10"],
    [
      "a mouse name over 40 characters",
      { ...profile, mouse: { name: "m".repeat(41), look: "x" } },
      "family.mouse must be",
    ],
    ["an unknown key", { ...profile, extra: 1 }, 'family: unknown key "extra"'],
  ])("rejects %s", (_label, family, message) => {
    const r = withFamily(family);
    expect(r.code).toBe(1);
    expect(r.out).toContain(message);
  });
});
