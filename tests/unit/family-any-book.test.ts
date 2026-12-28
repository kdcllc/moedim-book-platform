import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Family books for any book: every book's prompts come from its family profile (or the legacy data file),
// another book's whole run on fakes never says anything of Hanukkah, and a finished order resumes with no paid call.
vi.mock("@anthropic-ai/foundry-sdk", () => ({
  default: class {
    messages = {
      create: async () => {
        throw new Error("the SDK must not be called in tests");
      },
    };
  },
}));
vi.mock("../../scripts/pdf/book-pdf.mjs", () => ({
  buildBookPdf: async () => ({ file: "x.pdf", pages: 2, bytes: 1, warnings: [] }),
}));
vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// biome-ignore lint/suspicious/noExplicitAny: plain .mjs modules and JSON have no types
type Any = Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const lib = (await import("../../scripts/family/lib.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const profileMod = (await import("../../scripts/family/profile.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const pagesMod = (await import("../../scripts/family/book-pages.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const orderMod = (await import("../../scripts/family/order.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const mouseMod = (await import("../../scripts/family/mouse-spot.mjs")) as Any;
// @ts-expect-error plain .mjs script, no type declarations
const bookMod = (await import("../../scripts/family/book.mjs")) as Any;

const REAL = join(__dirname, "..", "..");
/** The member budgets of the Hanukkah fixture for PEOPLE. */
const GOLDEN = {
  budgets: { "0": 2, "3": 4, "4": 4, "5": 4, "7": 4, "10": 4, "14": 2, "16": 2, "17": 2, "19": 4, "20": 3 },
};
const HANUKKAH_BOOK = join(REAL, "tests", "fixtures", "books", "hanukkah", "book.json");
const PEOPLE = [
  { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
  { id: "kid", name: "Noa", role: "child", ageGroup: "child-6-9" },
  { id: "savta", name: "Rivka", role: "savta", ageGroup: "older-adult" },
];

const PROMPTS = [
  "photo-check",
  "appearance",
  "character-sheet",
  "member-plan",
  "page-scene",
  "quality-check",
  "consistency",
  "lampstand-check",
  "coloring",
];
const LEGACY = profileMod.LEGACY_HANUKKAH_PROFILE;
const { lampstand: _lampstand, ...LEGACY_FAMILY } = LEGACY;
const migrated = () => ({
  ...JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8")),
  family: LEGACY_FAMILY,
  checks: { lampstand: true },
});

describe("Hanukkah family prompts come from the generic builder", () => {
  it("a book with its own family and the fixture under the legacy rule render the same text", () => {
    const fixture = JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8"));
    expect(fixture.family).toBeUndefined();
    const own = profileMod.familyProfile(migrated(), "hanukkah");
    const legacy = profileMod.familyProfile(fixture, "hanukkah");
    const all: string[] = [];
    for (const name of PROMPTS) {
      const text = lib.loadPrompt(name, own).text;
      expect(lib.loadPrompt(name, legacy).text, name).toBe(text);
      all.push(text);
    }
    expect(all.join("\n")).toContain(LEGACY.setting);
    expect(all.join("\n")).not.toMatch(/Hanukkah picture book|hanukkiyah/i);
  });

  it("lampstand rules appear only for a profile with lampstand", () => {
    for (const name of PROMPTS.filter((n) => n !== "lampstand-check")) {
      expect(lib.loadPrompt(name, { ...LEGACY, lampstand: false }).text, name).not.toMatch(/lampstand/i);
    }
    expect(JSON.stringify(profileMod.profileFacts({ ...LEGACY, lampstand: false }).periodDetails)).not.toMatch(
      /lampstand/i,
    );
    for (const name of ["page-scene", "quality-check", "coloring"])
      expect(lib.loadPrompt(name, LEGACY).text, name).toMatch(/seven/i);
    expect(lib.loadPrompt("page-scene", LEGACY).text).toContain("seven lamps on seven branches");
    expect(lib.loadPrompt("quality-check", LEGACY).text).toContain("exactly seven branches");
  });

  it("lampstand follows the book's checks; only the legacy rule assumes it", () => {
    const book = (extra: Any) => familyOf({ family: PROFILE, ...extra });
    const familyOf = (b: Any) => profileMod.familyProfile(b, "reedtown").lampstand;
    expect(book({})).toBe(false);
    expect(book({ checks: { lampstand: true } })).toBe(true);
    expect(profileMod.familyProfile({}, "hanukkah").lampstand).toBe(true);
    expect(profileMod.familyProfile({ checks: {} }, "hanukkah").lampstand).toBe(false);
    expect(profileMod.familyProfile({ family: PROFILE }, "hanukkah").lampstand).toBe(false);
  });
});

// ---------------------------------------------------------------- a synthetic book that is not Hanukkah

const PROFILE = {
  setting: "the walled river town of Reedford in a made-up kingdom, about 700 years ago",
  clothing: "plain linen tunics with a rope belt, straw hats and wooden clogs {{name}}",
  heroes: ["reeve"],
  notes: ["Town guards wear grey cloaks and carry long staffs."],
  mouse: { name: "reed mouse", look: "a little mouse in a straw hat with a tiny basket" },
};
const syntheticBook = (extra: Any = {}) => ({
  title: "The Story of Reedford",
  version: "1.0.0",
  language: "en",
  imageStyle: "Soft watercolor storybook illustration.",
  coloringStyle: "Clean black outlines.",
  promptRules: ["Keep it gentle.", "At most four people with clearly visible faces."],
  cast: {
    reeve: "The reeve, a tall man with a grey beard and a green coat.",
    family: "A generic family of four in plain linen clothes.",
    modern: "A modern family in everyday clothes.",
  },
  family: PROFILE,
  pages: [
    {
      number: 0,
      title: "The Story of Reedford",
      text: [],
      image: img(0, ["reeve", "family"], "The family at the river gate of Reedford, with the reeve."),
    },
    {
      number: 1,
      title: "The Market",
      text: ["The market by the river was busy."],
      image: img(1, ["family"], "The family buys bread at the market stall."),
      coloring: { file: "coloring/p01.png" },
    },
    {
      number: 2,
      title: "Today",
      text: ["Today the family tells the story."],
      image: img(2, ["modern"], "A modern kitchen where the family sits together."),
      coloring: { file: "coloring/p02.png" },
    },
  ],
  ...extra,
});
function img(n: number, cast: string[], prompt: string) {
  return { file: `images/p0${n}.jpg`, alt: "a picture", prompt, cast };
}

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const ID = "reed-test";
const BANNED = /Hanukkah|Maccabee|Judah|Mattathias|Antiochus|Judea|165 BC|Greek|hanukkiyah/i;

let root: string;
let claude: { system: string; content: string }[];
let images: string[];
let logs: string[];

const res = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
function deps(book: "reed" | "hanukkah") {
  const client = {
    apiKey: "claude-key-123456",
    messages: {
      create: async (req: Any) => {
        const sys = String(req.system);
        const content =
          typeof req.messages[0].content === "string"
            ? req.messages[0].content
            : JSON.stringify(req.messages[0].content);
        claude.push({ system: sys, content });
        let payload: Any;
        if (/check one picture that a family/i.test(sys))
          payload = { usable: true, problems: [], ageGroupGuess: "adult" };
        else if (/how one person looks/i.test(sys))
          payload = {
            description: "A warm person with dark hair.",
            hair: "dark",
            eyes: "brown",
            skinTone: "olive",
            glasses: false,
            facialHair: "none",
            expression: "smile",
            apparentAgeGroup: "adult",
          };
        else if (/plan which members/i.test(sys)) {
          const head = JSON.parse(content.split("\n\nProblems")[0] as string);
          payload = {
            pages: head.pages.map((p: Any) => ({ number: p.number, members: head.people.map((q: Any) => q.id) })),
          };
        } else if (/adapt one page/i.test(sys)) {
          const head = JSON.parse(content.split("\n\nProblems")[0] as string);
          payload = {
            members: head.membersToShow,
            prompt: `${head.membersToShow.join(" and ")} share the moment. Zebra${head.page.number}.`,
            alt: `alt ${head.page.number}`,
          };
        } else if (/count the branches of the Temple lampstand/i.test(sys))
          payload = { present: false, branches: null };
        else {
          const head = JSON.parse((req.messages[0].content[0] as Any).text);
          payload = {
            pass: true,
            peopleCount: 2,
            likeness: Object.fromEntries(head.members.map((m: Any) => [m.id, 4])),
            problems: [],
            mouseSpot: `behind the basket on page ${head.page.number}`,
            lampstand: { present: false, branches: null },
          };
        }
        // the SDK's wire format uses snake_case keys
        const wire = { stop: "end_turn", inTok: 100, outTok: 50 };
        return Object.assign(
          { content: [{ type: "text", text: JSON.stringify(payload) }] },
          JSON.parse(
            `{"stop_reason":"${wire.stop}","usage":{"input_tokens":${wire.inTok},"output_tokens":${wire.outTok}}}`,
          ),
        );
      },
    },
  };
  let n = 0;
  const fetchImpl = async (_url: string, init: Any) => {
    const prompt = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
    images.push(prompt);
    const png = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`IMG-${book}-${++n}`)]);
    return res(200, JSON.parse(`{"data":[{"b64_json":"${png.toString("base64")}"}]}`));
  };
  return {
    buildPdf: async () => ({ file: join(root, "x.pdf"), pages: 1, bytes: 1, warnings: [] as string[] }),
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
    client,
    fetchImpl,
    env: {},
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    err: (m: string) => logs.push(m),
    now: () => Date.UTC(2026, 10, 29, 12),
  };
}

function makeFolder(extra: Any = {}) {
  const folder = join(root, "family-folder");
  mkdirSync(join(folder, "photos", "ima"), { recursive: true });
  writeFileSync(join(folder, "family.json"), JSON.stringify({ consent: true, people: PEOPLE.slice(0, 2), ...extra }));
  writeFileSync(
    join(folder, "photos", "ima", "one.png"),
    Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("PHOTO-ima")]),
  );
  mkdirSync(join(folder, "photos", "kid"), { recursive: true });
  writeFileSync(
    join(folder, "photos", "kid", "one.png"),
    Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("PHOTO-kid")]),
  );
  return folder;
}

const globalFetch = vi.fn(async () => {
  throw new Error("the global fetch must not be called in tests");
});

beforeEach(() => {
  vi.stubGlobal("fetch", globalFetch);
  root = mkdtempSync(join(tmpdir(), "family-any-book-"));
  claude = [];
  images = [];
  logs = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("a family run of a book that is not Hanukkah", () => {
  it("runs the whole pipeline on fakes and no request holds a Hanukkah word", async () => {
    const dir = join(root, "public", "books", "reedtown");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "book.json"), JSON.stringify(syntheticBook()));
    const folder = makeFolder({ baseBook: "reedtown" });
    const r = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("reed"));
    expect(logs.join("\n")).not.toMatch(/PROBLEM/);
    expect(r.exitCode).toBe(0);
    expect(claude.length).toBeGreaterThan(5);
    expect(images.length).toBeGreaterThan(5);
    for (const c of claude) {
      expect(c.system, c.system.slice(0, 80)).not.toMatch(BANNED);
      expect(c.content).not.toMatch(BANNED);
    }
    for (const p of images) expect(p).not.toMatch(BANNED);
    // the book's own facts reach the prompts
    const sceneSystem = claude.find((c) => /adapt one page/i.test(c.system))?.system ?? "";
    expect(sceneSystem).toContain("the walled river town of Reedford");
    expect(sceneSystem).toContain("Town guards wear grey cloaks");
    expect(sceneSystem).toContain("reed mouse");
    expect(images.some((p) => p.includes("straw hats and wooden clogs {{name}}"))).toBe(true);
    // the order book names the mouse and keeps the profile out
    const book = JSON.parse(readFileSync(join(root, "public", "orders", ID, "book.json"), "utf8"));
    expect(book.family).toBeUndefined();
    const named = book.pages.filter((p: Any) => p.hiddenMouse);
    expect(named.length).toBeGreaterThan(0);
    for (const p of named) expect(p.hiddenMouse.name).toBe("reed mouse");
  });

  it("stops before any call when the book has no profile, and when a profile field holds a risky word", async () => {
    const dir = join(root, "public", "books", "reedtown");
    mkdirSync(dir, { recursive: true });
    const folder = makeFolder({ baseBook: "reedtown" });
    const noProfile: Any = syntheticBook();
    delete noProfile.family;
    writeFileSync(join(dir, "book.json"), JSON.stringify(noProfile));
    const a = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("reed"));
    expect(a.exitCode).toBe(1);
    expect(logs.join("\n")).toContain('the book "reedtown" is not ready for families');
    writeFileSync(
      join(dir, "book.json"),
      JSON.stringify(syntheticBook({ family: { ...PROFILE, notes: ["Guards attack the gate."] } })),
    );
    logs = [];
    const b = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("reed"));
    expect(b.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/notes holds the word "attack"/);
    expect(claude.length + images.length).toBe(0);
  });
});

describe("family profile rules", () => {
  it("gives an old Hanukkah book the legacy profile, a book its own, and refuses a book with neither", () => {
    const hk = JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8"));
    expect(profileMod.familyProfile(hk, "hanukkah")).toEqual(LEGACY);
    expect(profileMod.familyProfile(syntheticBook(), "reedtown")).toEqual({ ...PROFILE, lampstand: false });
    expect(() => profileMod.familyProfile(hk, "purim")).toThrow(/not ready for families/);
  });

  it("checks a modern page against the book's setting words, and its own scene words stay allowed", () => {
    const modern = { image: { cast: ["modern"] } };
    const historical = { image: { cast: ["family"] } };
    const ok = (page: Any, prompt: string) =>
      pagesMod.checkScene(page, PEOPLE, { members: ["ima", "kid"], prompt, alt: "x" }, PROFILE);
    expect(ok(modern, "Miriam and Noa sit in a kitchen in Reedford.").join("|")).toContain("remove");
    expect(ok(modern, "Miriam and Noa sit in a modern kitchen.")).toEqual([]);
    expect(ok(historical, "Miriam and Noa stand at the river gate today.").join("|")).toContain("remove");
    expect(ok(historical, "Miriam and Noa stand at the river gate in Reedford.")).toEqual([]);
    // a hanukkiyah is no problem on another book's historical page
    expect(ok(historical, "Miriam and Noa light a hanukkiyah.")).toEqual([]);
  });

  it("another book's rendered prompts hold none of the Hanukkah words", () => {
    for (const name of PROMPTS) {
      expect(lib.loadPrompt(name, PROFILE).text, name).not.toMatch(BANNED);
    }
    expect(mouseMod.pickMouseSpots("x", [1], profileMod.profileFacts(PROFILE).mouseParts)[1].sentence).not.toMatch(
      /shield|spear/,
    );
  });

  it("the Hanukkah book's own family field wins over the legacy values", () => {
    const hk = { ...JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8")), family: PROFILE };
    expect(profileMod.familyProfile(hk, "hanukkah")).toEqual({ ...PROFILE, lampstand: false });
  });

  it("pageBudgets and buildOrderBook never read a book's own family field: the profile is the caller's", () => {
    const hk = JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8"));
    const own = { ...hk, family: { ...PROFILE, heroes: [] } };
    expect(orderMod.pageBudgets(own, PEOPLE, LEGACY)).toEqual(GOLDEN.budgets);
    expect(orderMod.pageBudgets(own, PEOPLE, PROFILE)).not.toEqual(GOLDEN.budgets);
    const replaced = { 4: { image: { file: "orders/o/images/p4.png" }, hiddenMouse: { hint: "behind a jar" } } };
    const pz = {
      orderId: "o",
      baseBook: "hanukkah",
      foundationVersion: "1.0.0",
      createdAt: "x",
      people: [],
      pages: [],
    };
    const plain = orderMod.buildOrderBook(own, pz, replaced, LEGACY);
    expect(plain.family).toBeUndefined();
    expect(plain.pages.find((p: Any) => p.number === 4).hiddenMouse).toEqual({ hint: "behind a jar" });
    const named = orderMod.buildOrderBook(own, pz, replaced, PROFILE);
    expect(named.pages.find((p: Any) => p.number === 4).hiddenMouse.name).toBe("reed mouse");
  });

  it("pageBudgets and buildOrderBook refuse a call with no profile", () => {
    const hk = JSON.parse(readFileSync(HANUKKAH_BOOK, "utf8"));
    expect(() => orderMod.pageBudgets(hk, PEOPLE)).toThrow(/needs the book's family profile/);
    expect(() => orderMod.buildOrderBook(hk, {}, {})).toThrow(/needs the book's family profile/);
  });

  it("hero names read as names, never as ids, and braces in profile text stay literal", () => {
    const p = { ...PROFILE, heroes: ["town-reeve", "old_miller"] };
    const t = lib.loadPrompt("page-scene", p).text;
    expect(t).toContain("Town reeve, Old miller");
    expect(t).not.toMatch(/town-reeve|old_miller/);
    const sheet = lib.loadPrompt(
      "character-sheet",
      { ...PROFILE, clothing: "robes {{name}} and {{description}}" },
      { shield: true },
    ).text;
    expect(profileMod.unshield(sheet.replace(/\{\{(\w+)\}\}/g, "<$1>"))).toContain(
      "robes {{name}} and {{description}}",
    );
  });

  it("an unknown prompt token is an error, not text sent to a model", () => {
    expect(() => profileMod.renderPrompt("hello [[nope]]", PROFILE)).toThrow(/unknown prompt token/);
  });
});

describe("a finished Hanukkah order resumed after this change", () => {
  it("makes zero paid calls and leaves the book as it was", async () => {
    const dir = join(root, "public", "book");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "book.json"), readFileSync(HANUKKAH_BOOK));
    const folder = makeFolder();
    const first = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("hanukkah"));
    expect(first.exitCode).toBe(0);
    expect(claude.length).toBeGreaterThan(5);
    const bookFile = join(root, "public", "orders", ID, "book.json");
    const before = createHash("sha256").update(readFileSync(bookFile)).digest("hex");
    expect(
      JSON.parse(readFileSync(bookFile, "utf8")).pages.some((p: Any) => p.hiddenMouse && "name" in p.hiddenMouse),
    ).toBe(false);
    claude = [];
    images = [];
    const second = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("hanukkah"));
    expect(second.exitCode).toBe(0);
    expect(claude.length).toBe(0);
    expect(images.length).toBe(0);
    // an order pins an immutable version, so a pinned book never gains `family`: resumed again, still no call
    writeFileSync(join(dir, "book.json"), readFileSync(HANUKKAH_BOOK));
    const third = await bookMod.runFamilyBook({ folder, orderId: ID }, deps("hanukkah"));
    expect(third.exitCode).toBe(0);
    expect(claude.length + images.length).toBe(0);
    expect(createHash("sha256").update(readFileSync(bookFile)).digest("hex")).toBe(before);
    expect(existsSync(join(root, "orders-work", ID, "plan.json"))).toBe(true);
  });

  it("redoes no paid work for scenes and pictures written before the profile had its own texts", async () => {
    const dir = join(root, "public", "book");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "book.json"), readFileSync(HANUKKAH_BOOK));
    const folder = makeFolder();
    expect((await bookMod.runFamilyBook({ folder, orderId: ID }, deps("hanukkah"))).exitCode).toBe(0);
    const work = join(root, "orders-work", ID);
    const readJson = (name: string) => JSON.parse(readFileSync(join(work, name), "utf8"));
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    // the old mouse sentence named more of the mouse
    const scenes = readJson("scenes.json");
    for (const scene of Object.values<Any>(scenes.pages))
      scene.mouseHidingSpot.sentence = scene.mouseHidingSpot.sentence.replace(
        /so only .* peek out\.$/,
        "so only its head, ears, tiny shield and the tip of its spear peek out.",
      );
    writeFileSync(join(work, "scenes.json"), JSON.stringify(scenes));
    // the old picture request of a historical page named a shorter outfit
    const state = readJson("pages.json");
    let historical = 0;
    for (const rec of Object.values<Any>(state.pages)) {
      const sent = images.find((p) => sha(p) === rec.promptSha) as string;
      expect(sent).toBeDefined();
      if (sent.endsWith("(modern clothing).")) continue;
      historical++;
      rec.promptSha = sha(
        sent.replace(/(in the outfit this scene needs) \(.*\)\.$/s, "$1 (Judean clothing of about 165 BC)."),
      );
    }
    expect(historical).toBeGreaterThan(0);
    writeFileSync(join(work, "pages.json"), JSON.stringify(state));
    const bookFile = join(root, "public", "orders", ID, "book.json");
    const before = sha(readFileSync(bookFile, "utf8"));
    claude = [];
    images = [];
    expect((await bookMod.runFamilyBook({ folder, orderId: ID }, deps("hanukkah"))).exitCode).toBe(0);
    expect(claude.length).toBe(0);
    expect(images.length).toBe(0);
    expect(sha(readFileSync(bookFile, "utf8"))).toBe(before);
  });
});
