import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Cross-task outcomes of the platform cleanup: the legacy rule, the lampstand opt-in and no Hanukkah special cases.
vi.mock("@anthropic-ai/foundry-sdk", () => ({
  default: class {
    messages = {
      create: async () => {
        throw new Error("the SDK must not be called in tests");
      },
    };
  },
}));

// biome-ignore lint/suspicious/noExplicitAny: plain .mjs modules and JSON have no types
type Any = Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const lib = (await import("../../scripts/family/lib.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const profileMod = (await import("../../scripts/family/profile.mjs")) as Any;

const REPO = join(__dirname, "..", "..");
const json = (...p: string[]): Any => JSON.parse(readFileSync(join(REPO, ...p), "utf8"));
const fixture = () => json("tests", "fixtures", "books", "hanukkah", "book.json");

describe("legacy rule and a book's own profile", () => {
  it("the fixture under base hanukkah equals a copy carrying the legacy values, and another base is not ready", () => {
    const old = fixture();
    expect(old.family).toBeUndefined();
    expect(old.checks).toBeUndefined();
    const values = json("scripts", "family", "legacy-hanukkah-profile.json");
    const own = { ...fixture(), family: values, checks: { lampstand: true } };
    const legacy = profileMod.familyProfile(old, "hanukkah");
    expect(legacy).toEqual(profileMod.familyProfile(own, "hanukkah"));
    expect(legacy).toEqual({ ...values, lampstand: true });
    expect(() => profileMod.familyProfile(old, "ruth")).toThrow(/"ruth" is not ready for families/);
    expect(profileMod.familyProfile(own, "ruth")).toEqual(legacy);
  });
});

describe("the lampstand opt-in reaches the rendered family prompts", () => {
  const names = readdirSync(join(REPO, "prompts", "family"))
    .filter((f) => f.endsWith(".md") && f !== "lampstand-check.md")
    .map((f) => f.slice(0, -3));
  const book = (lampstand: boolean) => ({
    family: {
      setting: "the river town of Reedford in a made-up kingdom",
      clothing: "plain linen tunics with a rope belt",
      heroes: ["reeve"],
      notes: ["Town guards wear grey cloaks."],
      mouse: { name: "reed mouse", look: "a little mouse in a straw hat" },
    },
    checks: { lampstand },
  });
  const render = (lampstand: boolean) => {
    const profile = profileMod.familyProfile(book(lampstand), "reedford");
    return names.map((n) => lib.loadPrompt(n, profile).text as string);
  };

  it("unticked: no prompt mentions the lampstand", () => {
    expect(names).toEqual(expect.arrayContaining(["page-scene", "quality-check", "coloring"]));
    render(false).forEach((text, i) => {
      expect(text, names[i]).not.toMatch(/lampstand|menorah|\bseven\b/i);
    });
  });

  it("ticked: the scene, check and coloring prompts ask for seven", () => {
    const texts = render(true);
    for (const n of ["page-scene", "quality-check", "coloring"]) {
      expect(texts[names.indexOf(n)], n).toMatch(/lampstand/i);
      expect(texts[names.indexOf(n)], n).toMatch(/\bseven\b/i);
    }
  });
});

// ---------------------------------------------------------------- guard over product files

const LITERAL = /['"`]hanukkah['"`]/;
/** The exact files, and the exact lines in them, that keep the agreed rules. */
const ALLOWED: Record<string, RegExp[]> = {
  // DEFAULT_BOOK_ID definitions (and the comments on the old-order rule)
  "src/create/api-types.ts": [/export const DEFAULT_BOOK_ID = "hanukkah";/, /^\s*\/\*\*.*"hanukkah"/],
  "scripts/book-paths.mjs": [/export const DEFAULT_BOOK_ID = "hanukkah";/, /const fixture = join\(.*"hanukkah"/],
  "api/src/ports.ts": [/^\s*\/\*\*.*"hanukkah"/],
  // old-order fallbacks
  "api/src/core/admin.ts": [/baseBook \?\? "hanukkah"/],
  "api/src/core/support.ts": [/order\.baseBook \?\? "hanukkah"/],
  "api/src/core/handler.ts": [/order\.baseBook \?\? "hanukkah"/],
  // legacy rule
  "scripts/family/profile.mjs": [/const legacy = !own && baseBook === "hanukkah";/],
  "scripts/family/README.md": [/Legacy rule: base book `hanukkah`/],
};
const REMOVED = [
  "scripts/build-book.mjs",
  "scripts/write-prompts.mjs",
  "scripts/generate-images.sh",
  "scripts/art-copies.mjs",
  "scripts/check-lampstand.mjs",
  "scripts/family/make-test-family.mjs",
  "scripts/family/probe.mjs",
  "scripts/family/pages.mjs",
  ".claude/skills/add-page/SKILL.md",
  ".claude/skills/generate-images/SKILL.md",
];

/** "file:line" of every Hanukkah literal that no allowed rule covers. */
function strayLiterals(files: Array<[string, string]>): string[] {
  return files.flatMap(([file, text]) =>
    text
      .split("\n")
      .flatMap((line, i) =>
        LITERAL.test(line) && !(ALLOWED[file] ?? []).some((re) => re.test(line)) ? [`${file}:${i + 1}`] : [],
      ),
  );
}

function productFiles(dir: string): Array<[string, string]> {
  return readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "dist" ? [] : productFiles(path);
    return [[relative(REPO, join(REPO, path)), readFileSync(join(REPO, path), "utf8")] as [string, string]];
  });
}

describe("no Hanukkah special case in product files", () => {
  const files = ["src", "api/src", "scripts"].flatMap(productFiles);

  it("has the literal only where an agreed rule keeps it", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(strayLiterals(files)).toEqual([]);
    // every allow-list pattern still matches a line with the literal in its file, so none goes stale
    for (const [file, patterns] of Object.entries(ALLOWED)) {
      const lines = (files.find(([f]) => f === file)?.[1] ?? "").split("\n");
      for (const re of patterns)
        expect(
          lines.some((line) => LITERAL.test(line) && re.test(line)),
          `${file} ${re}`,
        ).toBe(true);
    }
  });

  it("the guard reports a new literal, in a new file or in an allowed one", () => {
    expect(strayLiterals([["src/home/main.ts", 'const x = "hanukkah";']])).toEqual(["src/home/main.ts:1"]);
    expect(strayLiterals([["api/src/core/admin.ts", "if (id === 'hanukkah') skip();"]])).toEqual([
      "api/src/core/admin.ts:1",
    ]);
  });

  it("none of the removed tools is back", () => {
    expect(REMOVED.filter((f) => existsSync(join(REPO, f)))).toEqual([]);
  });
});
