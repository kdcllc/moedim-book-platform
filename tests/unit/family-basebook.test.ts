import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  Record<string, unknown>
>;

// The Foundry SDK is mocked; no test reaches the network or makes a paid call.
vi.mock("@anthropic-ai/foundry-sdk", () => ({
  default: class {
    messages = {
      create: async () => {
        throw new Error("the SDK must not be called in tests");
      },
    };
  },
}));
vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const { runFamilyBook } = (await import("../../scripts/family/book.mjs")) as {
  runFamilyBook: (o: Record<string, unknown>, d: Record<string, unknown>) => Promise<{ exitCode: number }>;
};
// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as {
  buildOrderBook: (f: unknown, p: unknown, r?: unknown, profile?: unknown) => { personalization: { baseBook: string } };
  validateFamily: (f: unknown) => { problems: string[] };
  makePersonalization: (a: Record<string, unknown>) => { baseBook: string; foundationVersion: string };
};

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PEOPLE = [{ id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" }];
const REAL = join(__dirname, "..", "..");
// A synthetic profile for the sample book (its own facts, nothing of Hanukkah).
const PROFILE = {
  setting: "a walled hill town of a made-up kingdom, about 300 years ago",
  clothing: "plain woollen robes and cloth caps",
  heroes: [],
  notes: [],
  mouse: { name: "garden mouse", look: "a little mouse in a green cap with a tiny watering can" },
};
const addProfile = (file: string) => {
  const b = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...b, family: PROFILE }));
};

let root: string;
let folder: string;
let logs: string[];
let calls: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "family-basebook-"));
  mkdirSync(join(root, "public", "book"), { recursive: true });
  cpSync(join(REAL, "tests", "fixtures", "books", "hanukkah", "book.json"), join(root, "public", "book", "book.json"));
  cpSync(join(REAL, "tests", "fixtures", "books", "sample"), join(root, "public", "books", "sample"), {
    recursive: true,
  });
  addProfile(join(root, "public", "books", "sample", "book.json"));
  logs = [];
  calls = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function makeFolder(extra: Record<string, unknown> = {}) {
  folder = join(root, "family-folder");
  mkdirSync(join(folder, "photos", "ima"), { recursive: true });
  writeFileSync(join(folder, "family.json"), JSON.stringify({ consent: true, people: PEOPLE, ...extra }));
  writeFileSync(join(folder, "photos", "ima", "one.png"), Buffer.from(PNG_B64, "base64"));
}

function deps() {
  return {
    repoRoot: root,
    config: {
      claude: { apiKey: "claude-key-123456", resource: "r", deployment: "claude-test" },
      image: {
        apiKey: "image-key-123456",
        endpoint: "https://img.example.test",
        deployment: "img-dep",
        apiVersion: "2024-02-01",
        auth: "bearer",
      },
      spendCapUsd: 100,
      outDir: root,
      rpm: 600,
    },
    client: {
      apiKey: "claude-key-123456",
      messages: {
        create: async () => {
          calls++;
          throw new Error("no call expected");
        },
      },
    },
    fetchImpl: async () => {
      calls++;
      throw new Error("no call expected");
    },
    log: (m: string) => logs.push(m),
    err: (m: string) => logs.push(m),
    now: () => Date.UTC(2026, 0, 2),
  };
}

describe("family-book base book", () => {
  it("a dry run with baseBook sample reads the sample foundation and prints the base book id", async () => {
    makeFolder({ baseBook: "sample" });
    const r = await runFamilyBook({ folder, orderId: "lev-1", dryRun: true }, deps());
    expect(r.exitCode).toBe(0);
    expect(logs.join("\n")).toContain("Base book: sample");
    const sampleLine = logs.find((l) => /personalized page/.test(l));
    expect(sampleLine).toContain("0 personalized page(s)");
    expect(calls).toBe(0);
  });

  it("a base book with no family profile stops before any call and says it is not ready for families", async () => {
    makeFolder({ baseBook: "sample" });
    const file = join(root, "public", "books", "sample", "book.json");
    const b = JSON.parse(readFileSync(file, "utf8"));
    delete b.family;
    writeFileSync(file, JSON.stringify(b));
    const r = await runFamilyBook({ folder, orderId: "lev-1", dryRun: true }, deps());
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain('PROBLEM: the book "sample" is not ready for families');
    expect(calls).toBe(0);
  });

  it("a profile that holds a risky word stops before any call and names the field", async () => {
    makeFolder({ baseBook: "sample" });
    const file = join(root, "public", "books", "sample", "book.json");
    const b = JSON.parse(readFileSync(file, "utf8"));
    b.family.clothing = "robes stained with blood";
    writeFileSync(file, JSON.stringify(b));
    const r = await runFamilyBook({ folder, orderId: "lev-1", dryRun: true }, deps());
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/clothing holds the word "blood"/);
    expect(calls).toBe(0);
  });

  it("an unknown baseBook stops before any call", async () => {
    makeFolder({ baseBook: "nope" });
    const r = await runFamilyBook({ folder, orderId: "lev-1" }, deps());
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("PROBLEM: unknown base book nope");
    expect(calls).toBe(0);
  });

  it("a malformed baseBook stops as an unknown base book and stops with no call", async () => {
    makeFolder({ baseBook: "../x" });
    const r = await runFamilyBook({ folder, orderId: "lev-1" }, deps());
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("PROBLEM: unknown base book ../x");
    expect(calls).toBe(0);
  });

  it("a base book that is not on disk says to run book:pull, with no call, for sample and for hanukkah", async () => {
    // a repo root that holds no book at all
    rmSync(join(root, "public"), { recursive: true, force: true });
    for (const baseBook of ["sample", "hanukkah"]) {
      logs = [];
      makeFolder({ baseBook });
      const r = await runFamilyBook({ folder, orderId: "lev-1" }, deps());
      expect(r.exitCode).toBe(1);
      expect(logs.join("\n")).toContain(
        `PROBLEM: unknown base book ${baseBook}: it is not on disk; run npm run book:pull -- ${baseBook}`,
      );
    }
    expect(calls).toBe(0);
  });

  it("works from a repo root that holds only the stored base book (no Hanukkah): a dry run plans a 6-page book", async () => {
    rmSync(join(root, "public"), { recursive: true, force: true });
    const book = JSON.parse(readFileSync(join(REAL, "tests", "fixtures", "books", "sample", "book.json"), "utf8"));
    book.family = PROFILE;
    book.pages = Array.from({ length: 6 }, (_, n) => ({
      number: n,
      title: `Page ${n}`,
      text: [],
      image: { file: `images/p0${n}.jpg`, alt: "a", prompt: `A scribe, scene ${n}.`, cast: ["scribe", "family"] },
      ...(n ? { coloring: { file: `coloring/p0${n}.png` } } : {}),
    }));
    mkdirSync(join(root, "public", "books", "scribe"), { recursive: true });
    writeFileSync(join(root, "public", "books", "scribe", "book.json"), JSON.stringify(book));
    makeFolder({ baseBook: "scribe" });
    const r = await runFamilyBook({ folder, orderId: "lev-1", dryRun: true }, deps());
    expect(r.exitCode).toBe(0);
    const out = logs.join("\n");
    expect(out).toContain("Base book: scribe");
    expect(out).toContain("6 personalized page(s)");
    // no page of this book expects a lampstand: no lampstand check is planned
    expect(out).toContain("G  0 lampstand check(s)");
    expect(calls).toBe(0);
  });

  it("the default dry run uses hanukkah", async () => {
    makeFolder();
    const r = await runFamilyBook({ folder, orderId: "lev-1", dryRun: true }, deps());
    expect(r.exitCode).toBe(0);
    expect(logs.join("\n")).toContain("Base book: hanukkah");
    expect(logs.find((l) => /personalized page/.test(l))).not.toContain(" 0 personalized page(s)");
  });

  it("a misspelled baseBook key suggests baseBook; other unknown keys keep the legacy message", () => {
    const f = { consent: true, people: PEOPLE };
    for (const key of ["basebook", "base_book", "BaseBook", "base-book"])
      expect(order.validateFamily({ ...f, [key]: "sample" }).problems).toEqual([
        `${key}: unknown key (did you mean baseBook?)`,
      ]);
    expect(order.validateFamily({ ...f, color: "red" }).problems).toEqual([
      "color: unknown key (allowed: consent, people, titleLine, dedication, orderId)",
    ]);
    expect(order.validateFamily({ ...f, baseBook: "sample" }).problems).toEqual([]);
  });

  it("personalization always carries baseBook (hanukkah by default)", () => {
    const base = { orderId: "o", foundation: { version: "1.2.3" }, plan: {}, createdAt: "t" };
    const dflt = order.makePersonalization({ ...base, family: { people: PEOPLE } });
    expect(dflt.baseBook).toBe("hanukkah");
    expect(dflt.foundationVersion).toBe("1.2.3");
    const other = order.makePersonalization({ ...base, family: { people: PEOPLE, baseBook: "sample" } });
    expect(other.baseBook).toBe("sample");
    // the book the pipeline writes (buildOrderBook is what assembly calls) carries it
    const foundation = { version: "1.2.3", pages: [] };
    expect(order.buildOrderBook(foundation, dflt, {}, HANUKKAH_PROFILE).personalization.baseBook).toBe("hanukkah");
  });
});
