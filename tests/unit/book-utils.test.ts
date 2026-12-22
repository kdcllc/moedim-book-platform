import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper used by the book scripts, no type declarations
import { freshFileName, loadDotEnv, RISKY_WORDS, textHash } from "../../scripts/book-utils.mjs";

describe("textHash", () => {
  it("changes when the words change and covers questions", () => {
    const a = textHash({ text: ["One."] });
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(textHash({ text: ["One."] })).toBe(a);
    expect(textHash({ text: ["Two."] })).not.toBe(a);
    expect(textHash({ text: ["One."], questions: ["Why?"] })).not.toBe(a);
  });
});

describe("freshFileName", () => {
  it("never returns a name that is taken or already on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "book-"));
    const taken = new Set<string>();
    const first = freshFileName("images", 7, "words", "jpg", taken, dir);
    expect(first).toMatch(/^images\/p07-[0-9a-f]{6}\.jpg$/);
    const second = freshFileName("images", 7, "words", "jpg", taken, dir);
    expect(second).toBe(first.replace(".jpg", "-2.jpg"));
    expect(taken.has(first) && taken.has(second)).toBe(true);
  });
});

describe("loadDotEnv", () => {
  const keys = ["BOOK_TEST_A", "BOOK_TEST_B", "BOOK_TEST_C"];
  afterEach(() => {
    for (const k of keys) delete process.env[k];
  });

  it("reads KEY=value lines, strips quotes, skips comments and keeps values already set", () => {
    const file = join(mkdtempSync(join(tmpdir(), "env-")), ".env");
    writeFileSync(file, '# note\nBOOK_TEST_A="quoted"\nexport BOOK_TEST_B=plain\nBOOK_TEST_C=fromfile\n');
    process.env.BOOK_TEST_C = "already";
    loadDotEnv(file);
    expect(process.env.BOOK_TEST_A).toBe("quoted");
    expect(process.env.BOOK_TEST_B).toBe("plain");
    expect(process.env.BOOK_TEST_C).toBe("already");
  });
});

describe("RISKY_WORDS", () => {
  it("flags words image models refuse", () => {
    expect(RISKY_WORDS.some((r: RegExp) => r.test("soldiers attack"))).toBe(true);
    expect(RISKY_WORDS.some((r: RegExp) => r.test("a gentle lamp"))).toBe(false);
  });
});
