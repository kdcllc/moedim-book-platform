import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;

// The Foundry SDK and the PDF builder are mocked to count how often they are built or loaded; no test reaches the network.
const spies = vi.hoisted(() => ({ sdkBuilt: 0, pdfModuleLoaded: 0, pdfBuilt: 0 }));
vi.mock("@anthropic-ai/foundry-sdk", () => ({
  default: class {
    messages = {
      create: async () => {
        throw new Error("the SDK must not be called in tests");
      },
    };
    constructor() {
      spies.sdkBuilt++;
    }
  },
}));
vi.mock("../../scripts/pdf/book-pdf.mjs", () => {
  spies.pdfModuleLoaded++;
  return {
    buildBookPdf: async () => {
      spies.pdfBuilt++;
      return { file: "x.pdf", pages: 2, bytes: 1, warnings: [] };
    },
  };
});

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/family/book.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
const { runFamilyBook, parseRedo, parseArgs } = mod;
const { fallbackPlan, pageBudgets, personalizedPages } = order;
// @ts-expect-error plain .mjs script, no type declarations
const { expectsLampstand } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_C = "claude-key-123456";
const KEY_I = "image-key-123456";
const REFUSED = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const ID = "levi-test";
const REAL_BOOK = join(__dirname, "..", "fixtures", "books", "hanukkah", "book.json");

const FAMILY = {
  consent: true,
  people: [
    { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
    { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9" },
    { id: "noah", name: "Noah", role: "child", ageGroup: "child-6-9" },
  ],
};

let root: string; // the temporary repo root
let folder: string; // the family's folder
let logs: string[];
let errs: string[];
let claudeCalls: any[];
let fetchCalls: { url: string; prompt: string }[];
let imageCount: number;
let foundation: any;
let pdfCalls: any[];

const work = () => join(root, "orders-work", ID);
const orderDir = () => join(root, "public", "orders", ID);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const calls = (step: string) =>
  (existsSync(join(work(), "calls.jsonl"))
    ? readFileSync(join(work(), "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
  ).filter((c: any) => c.step === step);

function makeFolder(family: any = FAMILY, dir = join(root, "family-folder")) {
  folder = dir;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "family.json"), JSON.stringify(family));
  for (const p of family.people ?? []) {
    mkdirSync(join(folder, "photos", p.id), { recursive: true });
    writeFileSync(
      join(folder, "photos", p.id, "one.png"),
      Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`PHOTO-${p.id}`)]),
    );
  }
}

const config = (keys: boolean | { claude?: boolean; image?: boolean } = true) => ({
  claude: {
    apiKey: (typeof keys === "boolean" ? keys : keys.claude) ? KEY_C : undefined,
    resource: "r",
    deployment: "claude-test",
  },
  image: {
    apiKey: (typeof keys === "boolean" ? keys : keys.image) ? KEY_I : undefined,
    endpoint: "https://img.example.test",
    deployment: "img-dep",
    apiVersion: "2024-02-01",
    auth: "bearer",
  },
  spendCapUsd: 100,
  outDir: root,
  rpm: 600,
});

// Claude mock: answers by the system prompt.
function makeClient(refuseScene?: number) {
  const planNumbers = personalizedPages(foundation).map((p: any) => p.number);
  const plan = fallbackPlan(FAMILY.people, planNumbers, pageBudgets(foundation, [], HANUKKAH_PROFILE));
  return {
    apiKey: KEY_C,
    messages: {
      create: async (req: any) => {
        claudeCalls.push(req);
        const sys = String(req.system);
        let payload: any;
        if (/check one picture that a family/i.test(sys))
          payload = { usable: true, problems: [], ageGroupGuess: "adult" };
        else if (/how one person looks/i.test(sys))
          payload = {
            description: "A warm person with dark hair and brown eyes.",
            hair: "dark",
            eyes: "brown",
            skinTone: "olive",
            glasses: false,
            facialHair: "none",
            expression: "smile",
            apparentAgeGroup: "adult",
          };
        else if (/plan which members/i.test(sys))
          payload = { pages: Object.entries(plan).map(([number, members]) => ({ number: Number(number), members })) };
        else if (/adapt one page/i.test(sys)) {
          const head = JSON.parse(String(req.messages[0].content).split("\n\nProblems")[0]!);
          if (head.page.number === refuseScene)
            return {
              stop_reason: "refusal",
              stop_details: { category: "test" },
              content: [],
              usage: { input_tokens: 100, output_tokens: 0 },
            };
          payload = {
            members: head.membersToShow,
            prompt: `${head.membersToShow.join(" and ")} share the moment by lamplight. Zebra${head.page.number}.`,
            alt: `alt ${head.page.number}`,
          };
        } else if (/count the branches of the Temple lampstand/i.test(sys)) {
          payload = { present: true, branches: 7 };
        } else {
          const head = JSON.parse(req.messages[0].content[0].text);
          const n = head.page.number;
          payload = {
            pass: true,
            peopleCount: 2,
            likeness: Object.fromEntries(head.members.map((m: any) => [m.id, 4])),
            problems: [],
            mouseSpot: head.page.number === 4 ? null : `behind the clay jar on page ${head.page.number}`,
            lampstand: [0, 9, 16, 17, 20].includes(n)
              ? { present: true, branches: 7 }
              : { present: false, branches: null },
          };
        }
        return {
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify(payload) }],
          usage: { input_tokens: 100, output_tokens: 50 },
        };
      },
    },
  };
}

const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

// Image mock: distinct bytes per call; a prompt containing a "refuse" marker is declined.
function makeFetch(refuse?: string, refuseFirstColoring = false) {
  let coloringSeen = 0;
  return async (url: string, init: any) => {
    const prompt = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
    fetchCalls.push({ url, prompt });
    if (refuse && prompt.includes(refuse) && url.includes("edits") && prompt.includes("REFERENCE IMAGES:"))
      return res(400, REFUSED);
    if (refuseFirstColoring && prompt.includes("black-and-white line drawing") && ++coloringSeen === 1)
      return res(400, REFUSED);
    const png = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`IMG-${++imageCount}`)]);
    return res(200, { data: [{ b64_json: png.toString("base64") }] });
  };
}

// Image mock that declines only one person's reference-sheet edit (the character sheet names them as "How to draw <name>:").
function refusingSheetEdit(name: string) {
  const base = makeFetch();
  return async (url: string, init: any) => {
    const prompt = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
    if (url.includes("edits") && prompt.includes(`How to draw ${name}:`)) {
      fetchCalls.push({ url, prompt });
      return res(400, REFUSED);
    }
    return base(url, init);
  };
}

// Default PDF builder mock (the real one is tested in pdf-render.test.ts); the reader copies are the real module, made from the mocked pictures.
const buildPdfMock = async (args: any) => {
  pdfCalls.push(args);
  return { file: join(root, "orders-work", args.orderId, "book.pdf"), pages: 4, bytes: 1, warnings: [] as string[] };
};

function deps(extra: Record<string, unknown> = {}) {
  return {
    buildPdf: buildPdfMock,
    repoRoot: root,
    config: config(),
    client: makeClient(),
    fetchImpl: makeFetch(),
    env: {},
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    err: (m: string) => errs.push(m),
    now: () => Date.UTC(2026, 10, 29, 12),
    ...extra,
  };
}

const run = (options: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  runFamilyBook({ folder, orderId: ID, ...options }, deps(extra));

const tree = (dir: string): string[] => readdirSync(dir).sort();

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const bytesOrNull = (file: string) => (existsSync(file) ? readFileSync(file).toString("base64") : null);
const snapDir = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((f) => [f, sha(join(dir, f))]),
  );
const globalFetch = vi.fn(async () => {
  throw new Error("the global fetch must not be called in tests");
});
// Deps for a run that injects neither the Claude client nor the image fetch: the SDK mock and the stubbed global fetch count what is reached.
const bare = (cfg: unknown, extra: Record<string, unknown> = {}) => ({
  ...deps({ config: cfg, ...extra }),
  client: undefined,
  fetchImpl: undefined,
});
const GUARDED = ["ledger.json", "calls.jsonl", "plan.json", "pages.json", "refusals.json"];
const guarded = () => GUARDED.map((f) => bytesOrNull(join(work(), f)));

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("fetch", globalFetch);
  globalFetch.mockClear();
  spies.sdkBuilt = 0;
  spies.pdfBuilt = 0;
  root = mkdtempSync(join(tmpdir(), "family-book-"));
  mkdirSync(join(root, "public", "book"), { recursive: true });
  cpSync(REAL_BOOK, join(root, "public", "book", "book.json"));
  foundation = json(REAL_BOOK);
  pdfCalls = [];
  logs = [];
  errs = [];
  claudeCalls = [];
  fetchCalls = [];
  imageCount = 0;
  makeFolder();
});

describe("family-book: gates", () => {
  it("prints usage and exits 2 without a folder, with a bad order id, stop-after, redo or cap", async () => {
    for (const bad of [
      { folder: undefined },
      { orderId: "Bad Id" },
      { stopAfter: "pages" },
      { redo: "nonsense" },
      { cap: "-3" },
      { quality: "ultra" },
    ]) {
      errs = [];
      const r = await runFamilyBook({ folder, ...bad }, deps());
      expect(r.exitCode).toBe(2);
      expect(errs.join("\n")).toMatch(/Usage|invalid orderId|--/);
    }
    expect(existsSync(join(root, "orders-work"))).toBe(false);
  });

  it("refuses a family without consent, prints every problem, and calls and writes nothing", async () => {
    makeFolder({
      ...FAMILY,
      consent: undefined,
      people: [...FAMILY.people, { id: "x", name: "", role: "child", ageGroup: "adult" }],
    });
    const r = await run();
    expect(r.exitCode).toBe(1);
    const out = logs.join("\n");
    expect(out).toContain("consent");
    expect(out).toContain("people[3].name");
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(existsSync(join(root, "orders-work"))).toBe(false);
    expect(existsSync(join(root, "public", "orders"))).toBe(false);
  });

  it("stops with the Phase 0 key messages at the first call it needs when a key is missing, and calls nothing", async () => {
    const r = await runFamilyBook({ folder, orderId: ID }, bare(config(false)));
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/No Claude key.*is not set/);
    expect(logs.join("\n")).toMatch(/No image key.*is not set/);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(existsSync(join(work(), "calls.jsonl"))).toBe(false);
    expect(existsSync(join(root, "public", "orders"))).toBe(false);
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });
});

describe("family-book: dry run", () => {
  it("prints the plan and a cost estimate, calls nothing and writes nothing", async () => {
    const before = tree(root);
    const r = await run({ dryRun: true });
    expect(r.exitCode).toBe(0);
    expect(logs.join("\n")).toMatch(/Estimated cost from scratch: \$\d+\.\d\d \(worst case with redraws \$\d+\.\d\d\)/);
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(tree(root)).toEqual(before);
    expect(existsSync(join(root, "public", "orders"))).toBe(false);
  });

  it("lists the lampstand checks of the coloring pages in the plan and makes no call and no write for them", async () => {
    const before = tree(root);
    const r = await run({ dryRun: true });
    expect(r.exitCode).toBe(0);
    const expected = personalizedPages(foundation).filter((p: any) => p.coloring && expectsLampstand(p)).length;
    expect(expected).toBeGreaterThan(0); // precondition: the real book has lampstand pages with a coloring page
    expect(logs.join("\n")).toContain(`G  ${expected} lampstand check(s) of coloring pages`);
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(tree(root)).toEqual(before);
  });

  it("estimateRun adds the coloring checks: more lampstand pages cost more, a book without any adds no check cost", () => {
    const args = {
      family: FAMILY,
      photos: { ima: ["a"], ava: ["a"], noah: ["a"] },
      quality: "medium",
      model: "claude-opus-5-5-fast",
    };
    const base = mod.estimateRun({ ...args, foundation, baseBook: "hanukkah" });
    const strip = (p: any) => ({
      ...p,
      image: {
        ...p.image,
        prompt: String(p.image?.prompt ?? "").replace(/lampstand|menorah|seven-branched/gi, "light"),
      },
    });
    const none = mod.estimateRun({
      ...args,
      foundation: { ...foundation, pages: foundation.pages.map(strip) },
      baseBook: "hanukkah",
    });
    expect(none.lines.join("\n")).toContain("G  0 lampstand check(s)");
    expect(base.expected).toBeGreaterThan(none.expected);
    expect(base.worst).toBeGreaterThanOrEqual(none.worst); // the worst case already allows a check on every coloring page
    expect(Object.keys(base).sort()).toEqual(["expected", "lines", "worst"]);
  });

  it("estimateRun for a book without the lampstand adds no lampstand cost", () => {
    const args = {
      family: FAMILY,
      photos: { ima: ["a"], ava: ["a"], noah: ["a"] },
      foundation,
      quality: "medium",
      model: "claude-opus-5-5-fast",
    };
    const on = mod.estimateRun({ ...args, profile: HANUKKAH_PROFILE });
    const off = mod.estimateRun({ ...args, profile: { ...HANUKKAH_PROFILE, lampstand: false } });
    expect(off.lines.join("\n")).toContain("G  0 lampstand check(s)");
    expect(off.expected).toBeLessThan(on.expected);
    expect(off.worst).toBeLessThan(on.worst);
  });

  it("exits 0 with a warning line when the keys are missing", async () => {
    const r = await runFamilyBook({ folder, orderId: ID, dryRun: true }, bare(config(false)));
    expect(r.exitCode).toBe(0);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.startsWith("warning: ")).length).toBe(2);
    expect(existsSync(join(root, "orders-work"))).toBe(false);
  });

  it("uses the default order id (first adult and date) and still validates the folder", async () => {
    const r = await runFamilyBook({ folder, dryRun: true }, deps());
    expect(r.orderId).toBe("miriam-2026-11-29");
  });
});

describe("family-book: a full run", () => {
  it("writes a valid order book that keeps the story and points to the order's pictures", async () => {
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.summary).toContain(`http://localhost:5173/?order=${ID}`);
    expect(r.summary).toMatch(/^Needs a person to look at: 0 page/);
    expect(r.summary).toContain("Validation: OK");
    const book = json(join(orderDir(), "book.json"));
    for (const [i, page] of book.pages.entries()) {
      for (const key of ["number", "title", "text", "questions", "references"])
        expect(page[key]).toEqual(foundation.pages[i][key]);
    }
    const mine = book.pages.filter((p: any) => String(p.image.file).startsWith(`orders/${ID}/`));
    expect(mine).toHaveLength(11);
    for (const p of mine) {
      expect(existsSync(join(root, "public", p.image.file))).toBe(true);
      expect(p.image.alt).toMatch(/^alt \d+$/);
    }
    // the hidden mouse: a hint on each family page where the quality check found it (not page 4), nowhere else
    for (const p of book.pages) {
      if (p.number !== 4 && mine.includes(p))
        expect(p.hiddenMouse, `page ${p.number}`).toEqual({ hint: `behind the clay jar on page ${p.number}` });
      else expect(p.hiddenMouse, `page ${p.number}`).toBeUndefined();
    }
    expect(mine.some((p: any) => p.number === 4)).toBe(true);
    expect(json(join(work(), "pages.json")).pages["4"].mouseSpot).toBeNull();
    expect(json(join(work(), "pages.json")).pages["0"].mouseSpot).toBe("behind the clay jar on page 0");
    const colored = mine.filter((p: any) => String(p.coloring?.file ?? "").startsWith(`orders/${ID}/coloring/`));
    expect(colored.length).toBe(personalizedPages(foundation).filter((p: any) => p.coloring).length);
    const text = JSON.stringify(book.personalization);
    expect(text).not.toMatch(/photos|orders-work|one\.png|dark hair/);
    expect(book.personalization.people.map((p: any) => p.mode)).toEqual(["reference", "reference", "reference"]);
    expect(r.summary).toContain("Miriam (reference)");
    const state = json(join(work(), "state.json"));
    expect(state.status).toBe("done");
    expect(state.steps.coloring).toBe("done");
  });

  it("writes nothing outside public/orders/<id> and orders-work/<id>, and no photo or sheet under public", async () => {
    await run();
    expect(tree(root)).toEqual(["family-folder", "orders-work", "public"]);
    expect(tree(join(root, "public"))).toEqual(["book", "orders"]);
    expect(tree(join(root, "public", "orders"))).toEqual([ID]);
    expect(tree(orderDir())).toEqual(["book.json", "coloring", "images"]); // the PDF goes under orders-work/<id>/, never here
    expect(tree(join(root, "orders-work"))).toEqual([ID]);
    expect(tree(work())).toEqual(
      expect.arrayContaining([
        "calls.jsonl",
        "descriptions.json",
        "ledger.json",
        "plan.json",
        "scenes.json",
        "sheets",
        "state.json",
      ]),
    );
    expect(tree(join(root, "public", "book"))).toEqual(["book.json"]);
  });

  it("never prints a key", async () => {
    await run();
    const all = [...logs, ...errs].join("\n");
    expect(all).not.toContain(KEY_C);
    expect(all).not.toContain(KEY_I);
  });

  it("exits 1 when the order does not validate, but keeps the book", async () => {
    const bad = join(root, "bad-validator.mjs");
    writeFileSync(bad, 'console.log("PROBLEM: pretend"); process.exit(1);\n');
    const r = await run({}, { validatorScript: bad });
    expect(r.exitCode).toBe(1);
    expect(r.summary).toContain("Validation: FAILED");
    expect(r.summary).toContain("PROBLEM: pretend");
    expect(existsSync(join(orderDir(), "book.json"))).toBe(true);
  });

  it("keeps the foundation picture of a page the image model declines and lists it", async () => {
    const r = await run({}, { fetchImpl: makeFetch("Zebra4.") });
    expect(r.exitCode).toBe(0);
    const book = json(join(orderDir(), "book.json"));
    const page4 = book.pages.find((p: any) => p.number === 4);
    expect(page4.image.file).toBe(foundation.pages.find((p: any) => p.number === 4).image.file);
    expect(r.summary).toMatch(/Not personalized \(kept the book's own picture\): 4/);
    expect(r.summary).toMatch(/^Needs a person to look at: 1 page/);
    expect(book.pages.filter((p: any) => String(p.image.file).startsWith(`orders/${ID}/`))).toHaveLength(10);
  });
});

const masters = (kind: "images" | "coloring") => join(work(), kind);
const publicPics = (kind: "images" | "coloring") => join(orderDir(), kind);

describe("family-book: masters, reader copies and the PDF (step H)", () => {
  it("writes full-size pictures under orders-work/<id>/images|coloring and reader copies the book points to, each at most 400 KB", async () => {
    const r = await run();
    expect(r.exitCode).toBe(0);
    const imgs = readdirSync(masters("images")),
      cols = readdirSync(masters("coloring"));
    expect(imgs).toHaveLength(11);
    expect(cols.length).toBeGreaterThan(0);
    const book = json(join(orderDir(), "book.json"));
    const mine = book.pages.filter((p: any) => String(p.image.file).startsWith(`orders/${ID}/`));
    expect(mine).toHaveLength(11);
    for (const p of mine) {
      const file = join(root, "public", p.image.file);
      expect(existsSync(file)).toBe(true);
      expect(statSync(file).size).toBeLessThanOrEqual(409600);
      expect(imgs).toContain(p.image.file.split("/").pop()); // a master exists for each reader copy
      if (p.coloring?.file?.startsWith(`orders/${ID}/`)) {
        expect(existsSync(join(root, "public", p.coloring.file))).toBe(true);
        expect(statSync(join(root, "public", p.coloring.file)).size).toBeLessThanOrEqual(409600);
      }
    }
    expect(json(join(work(), "state.json")).steps["reader-copies"]).toBe("done");
    expect(json(join(work(), "state.json")).steps.pdf).toBe("done");
    expect(r.summary).toContain(`PDF: orders-work/${ID}/book.pdf (4 pages, 0.0 MB)`);
    expect(Object.keys(json(join(work(), "pages.json")).pages)).toHaveLength(11);
  });

  it("builds the PDF once, with the order id, after validation passes", async () => {
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(pdfCalls).toHaveLength(1);
    expect(pdfCalls[0]).toMatchObject({ repoRoot: root, orderId: ID });
    expect(r.summary.indexOf("Validation: OK")).toBeLessThan(r.summary.indexOf("PDF: "));
  });

  it("builds no PDF when validation fails", async () => {
    const bad = join(root, "bad-validator.mjs");
    writeFileSync(bad, 'console.log("PROBLEM: pretend"); process.exit(1);\n');
    const r = await run({}, { validatorScript: bad });
    expect(r.exitCode).toBe(1);
    expect(pdfCalls).toHaveLength(0);
    expect(json(join(work(), "state.json")).status).toBe("validation failed");
    expect(r.summary).not.toContain("PDF:");
  });

  it("a failing PDF keeps the valid book, exits 1, says pdf failed, redacts keys and names the retry command", async () => {
    const r = await run(
      {},
      {
        buildPdf: async () => {
          throw new Error(`boom with ${KEY_C} inside`);
        },
      },
    );
    expect(r.exitCode).toBe(1);
    expect(json(join(work(), "state.json")).status).toBe("pdf failed");
    expect(json(join(work(), "state.json")).steps.pdf).toBe("failed");
    expect(r.summary).toContain("Validation: OK");
    expect(r.summary).toContain("boom with");
    expect(r.summary).not.toContain(KEY_C);
    expect(r.summary).toContain(`npm run book-pdf -- --order ${ID}`);
    expect(existsSync(join(orderDir(), "book.json"))).toBe(true);
  });

  it("migrates a legacy order (full-size pictures only in public, pages finished) with no AI call", async () => {
    await run();
    const imgBefore = fetchCalls.length,
      claudeBefore = claudeCalls.length;
    // Rebuild the legacy layout: masters back in public, no masters folders, no reader-copy records.
    const names = { images: readdirSync(masters("images")), coloring: readdirSync(masters("coloring")) };
    for (const kind of ["images", "coloring"] as const) {
      rmSync(publicPics(kind), { recursive: true, force: true });
      cpSync(masters(kind), publicPics(kind), { recursive: true });
      rmSync(masters(kind), { recursive: true, force: true });
    }
    rmSync(join(work(), "reader-copies.json"));
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(fetchCalls).toHaveLength(imgBefore);
    expect(claudeCalls).toHaveLength(claudeBefore);
    expect(r.summary).toContain(
      `Moved to full-size masters: ${names.images.length + names.coloring.length} picture(s)`,
    );
    for (const kind of ["images", "coloring"] as const) {
      expect(readdirSync(masters(kind)).sort()).toEqual([...names[kind]].sort());
      for (const f of readdirSync(publicPics(kind)))
        expect(statSync(join(publicPics(kind), f)).size).toBeLessThanOrEqual(409600);
    }
    const book = json(join(orderDir(), "book.json"));
    for (const p of book.pages.filter((x: any) => String(x.image.file).startsWith(`orders/${ID}/`)))
      expect(existsSync(join(root, "public", p.image.file))).toBe(true);
    expect(pdfCalls).toHaveLength(2);
  });

  it("a plain re-run moves nothing and does not print the migration line", async () => {
    await run();
    const r = await run();
    expect(r.summary).not.toContain("Moved to full-size masters");
  });

  it("the dry run lists step H, moves nothing, writes nothing and says how many pictures it would move", async () => {
    await run();
    const rec = join(work(), "reader-copies.json");
    rmSync(rec);
    const before = JSON.stringify([readdirSync(publicPics("images")).sort(), readdirSync(masters("images")).sort()]);
    logs = [];
    const r = await run({ dryRun: true });
    expect(r.exitCode).toBe(0);
    const out = logs.join("\n");
    expect(out).toContain("H  reader copies and print PDF, no AI cost");
    expect(out).toMatch(/Would move \d+ picture\(s\) to full-size masters/);
    expect(JSON.stringify([readdirSync(publicPics("images")).sort(), readdirSync(masters("images")).sort()])).toBe(
      before,
    );
    expect(existsSync(rec)).toBe(false);
    expect(pdfCalls).toHaveLength(1); // only the earlier real run
  });
});

describe("family-book: step H fixes and keys needed only when a call is made", () => {
  it("a dry run leaves the masters, reader copies, reader-copies.json and state.json byte for byte unchanged", async () => {
    await run();
    const files = () =>
      JSON.stringify([
        snapDir(masters("images")),
        snapDir(masters("coloring")),
        snapDir(publicPics("images")),
        snapDir(publicPics("coloring")),
        bytesOrNull(join(work(), "reader-copies.json")),
        bytesOrNull(join(work(), "state.json")),
      ]);
    const before = files();
    for (const redo of [undefined, "pages=4"]) {
      const r = await run({ dryRun: true, redo });
      expect(r.exitCode).toBe(0);
      expect(files()).toBe(before);
    }
  });

  it("--redo pages=4 redraws that master, remakes its reader copy and hands the new master to the PDF", async () => {
    let atPdf: Record<string, string> = {};
    const spy = async (args: any) => {
      atPdf = snapDir(masters("images"));
      return buildPdfMock(args);
    };
    await run({}, { buildPdf: spy });
    const master = () => json(join(work(), "pages.json")).pages["4"].file as string;
    const before = { file: master(), sha: sha(join(masters("images"), master())) };
    const rec = () =>
      json(join(work(), "reader-copies.json")).files[`images/${before.file.replace(/\.[^.]+$/, ".jpg")}`];
    const readerBefore = rec();
    expect(readerBefore).toBeTruthy();
    const r = await run({ redo: "pages=4" }, { buildPdf: spy });
    expect(r.exitCode).toBe(0);
    const after = { file: master(), sha: sha(join(masters("images"), master())) };
    expect(after.sha).not.toBe(before.sha);
    expect(atPdf[after.file]).toBe(after.sha); // the PDF is built from the new master
    const readerAfter = json(join(work(), "reader-copies.json")).files[
      `images/${after.file.replace(/\.[^.]+$/, ".jpg")}`
    ];
    expect(readerAfter.masterSha).toBe(after.sha);
    expect(readerAfter.masterSha).not.toBe(readerBefore.masterSha); // remade from the new master (the 1x1 test picture encodes to the same bytes)
    expect(sha(join(publicPics("images"), after.file.replace(/\.[^.]+$/, ".jpg")))).toBe(readerAfter.readerSha);
  });

  it("points the order book at the new reader names right after a migration, before any later step", async () => {
    await run();
    const bookFile = join(orderDir(), "book.json");
    const book = json(bookFile);
    const legacy = new Map<string, string>(); // reader reference -> legacy full-size name
    for (const kind of ["images", "coloring"] as const) {
      for (const m of readdirSync(masters(kind))) {
        const stem = m.replace(/\.[^.]+$/, "");
        for (const f of readdirSync(publicPics(kind)))
          if (f.replace(/\.[^.]+$/, "") === stem) legacy.set(`orders/${ID}/${kind}/${f}`, `orders/${ID}/${kind}/${m}`);
      }
      rmSync(publicPics(kind), { recursive: true, force: true });
      cpSync(masters(kind), publicPics(kind), { recursive: true });
      rmSync(masters(kind), { recursive: true, force: true });
    }
    rmSync(join(work(), "reader-copies.json"));
    expect([...legacy].some(([a, b]) => a !== b)).toBe(true); // at least one picture changes its name
    for (const p of book.pages)
      for (const part of [p.image, p.coloring]) if (part && legacy.has(part.file)) part.file = legacy.get(part.file);
    writeFileSync(bookFile, JSON.stringify(book));
    const r = await run({ stopAfter: "descriptions" });
    expect(r.exitCode).toBe(0);
    const fixed = json(bookFile);
    const refs = new Set<string>();
    for (const p of fixed.pages)
      for (const part of [p.image, p.coloring]) {
        if (!part || !String(part.file).startsWith(`orders/${ID}/`)) continue;
        expect(existsSync(join(root, "public", part.file))).toBe(true);
        expect(statSync(join(root, "public", part.file)).size).toBeLessThanOrEqual(409600);
        refs.add(part.file);
      }
    for (const [reader, old] of legacy)
      if (reader !== old) {
        expect(refs.has(reader)).toBe(true);
        expect(refs.has(old)).toBe(false);
      }
  });

  it("with every result saved and no key at all, a re-run exits 0, builds the PDF and builds no SDK client and makes no fetch", async () => {
    await run();
    const guardedBefore = guarded();
    pdfCalls = [];
    const r = await runFamilyBook({ folder, orderId: ID }, bare(config(false)));
    expect(r.exitCode).toBe(0);
    expect(pdfCalls).toHaveLength(1);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(guarded()).toEqual(guardedBefore);
    expect(json(join(work(), "state.json")).status).toBe("done");
  });

  it("(a) a Claude call needed with no Claude key stops with the Claude key message and changes no saved result", async () => {
    await run();
    const before = guarded();
    const claudeBefore = claudeCalls.length,
      fetchBefore = fetchCalls.length;
    logs = [];
    const r = await runFamilyBook(
      { folder, orderId: ID, redo: "scenes=4" },
      bare(config({ image: true }), { fetchImpl: makeFetch() }),
    );
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/No Claude key.*is not set/);
    expect(logs.join("\n")).not.toMatch(/No image key/);
    expect(guarded()).toEqual(before);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(claudeCalls).toHaveLength(claudeBefore);
    expect(fetchCalls).toHaveLength(fetchBefore);
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });

  it("(b) an image call needed with no image key stops with the image key message and changes no saved result", async () => {
    await run();
    rmSync(join(work(), "sheets", "ava.png"));
    const before = guarded();
    const claudeBefore = claudeCalls.length,
      fetchBefore = fetchCalls.length;
    logs = [];
    const r = await runFamilyBook(
      { folder, orderId: ID },
      { ...deps({ config: config({ claude: true }) }), fetchImpl: undefined },
    );
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/No image key.*is not set/);
    expect(logs.join("\n")).not.toMatch(/No Claude key/);
    expect(guarded()).toEqual(before);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(spies.sdkBuilt).toBe(0);
    expect(claudeCalls).toHaveLength(claudeBefore);
    expect(fetchCalls).toHaveLength(fetchBefore);
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });

  it("(b2) an image call needed with a key but no image endpoint stops naming AZURE_IMAGE_ENDPOINT and makes no fetch", async () => {
    await run();
    rmSync(join(work(), "sheets", "ava.png"));
    const before = guarded();
    const fetchBefore = fetchCalls.length;
    logs = [];
    const cfg = config();
    cfg.image.endpoint = "";
    const r = await runFamilyBook({ folder, orderId: ID }, { ...deps({ config: cfg }), fetchImpl: undefined });
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/AZURE_IMAGE_ENDPOINT/);
    expect(logs.join("\n")).not.toMatch(/No Claude/);
    expect(guarded()).toEqual(before);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(fetchCalls).toHaveLength(fetchBefore);
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });

  it("(a2) a Claude call needed with a key but neither resource nor base URL stops naming ANTHROPIC_FOUNDRY_RESOURCE and builds no SDK client", async () => {
    await run();
    const before = guarded();
    logs = [];
    const cfg = config({ claude: true, image: true });
    cfg.claude.resource = "";
    const r = await runFamilyBook(
      { folder, orderId: ID, redo: "scenes=4" },
      { ...deps({ config: cfg }), client: undefined },
    );
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/ANTHROPIC_FOUNDRY_RESOURCE/);
    expect(guarded()).toEqual(before);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });

  it("(c) without the Claude client injected, a missing key builds no SDK client, writes no fallback plan and makes no fetch", async () => {
    const r1 = await run({ stopAfter: "sheets" });
    expect(r1.exitCode).toBe(0);
    expect(existsSync(join(work(), "plan.json"))).toBe(false);
    logs = [];
    const r2 = await runFamilyBook({ folder, orderId: ID }, bare(config({ image: true })));
    expect(r2.exitCode).toBe(1);
    expect(logs.join("\n")).toMatch(/No Claude key.*is not set/);
    expect(existsSync(join(work(), "plan.json"))).toBe(false);
    expect(spies.sdkBuilt).toBe(0);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(json(join(work(), "state.json")).status).toBe("stopped: missing key");
  });

  it("loads the PDF module only when a PDF is built, and not for --help or a dry run", async () => {
    expect(spies.pdfModuleLoaded).toBe(0); // book.mjs was imported at the top of this file
    await run({ dryRun: true });
    expect(spies.pdfModuleLoaded).toBe(0);
    const help = spawnSync(process.execPath, [join(__dirname, "..", "..", "scripts", "family", "book.mjs"), "--help"], {
      encoding: "utf8",
    });
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/reader copies/);
    const real = { ...deps(), buildPdf: undefined };
    const r = await runFamilyBook({ folder, orderId: ID }, real); // the default builder imports book-pdf.mjs now
    expect(r.exitCode).toBe(0);
    expect(spies.pdfModuleLoaded).toBe(1);
    expect(spies.pdfBuilt).toBe(1);
  });

  it("the header lists the steps in their real order", () => {
    const head = readFileSync(join(__dirname, "..", "..", "scripts", "family", "book.mjs"), "utf8")
      .split("\n")
      .slice(0, 12)
      .join(" ");
    const at = ["draw coloring pages", "reader copies", "assembles", "validator", "print PDF"].map((t) =>
      head.indexOf(t),
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});

describe("family-book: pauses, resume and redo", () => {
  it("stops after descriptions, then continues without repeating steps A and B", async () => {
    const r1 = await run({ stopAfter: "descriptions" });
    expect(r1.exitCode).toBe(0);
    expect(r1.summary).toContain("descriptions.json");
    expect(existsSync(join(orderDir(), "book.json"))).toBe(false);
    expect(calls("A")).toHaveLength(3);
    expect(calls("B")).toHaveLength(3);
    expect(fetchCalls).toHaveLength(0);
    const r2 = await run();
    expect(r2.exitCode).toBe(0);
    expect(calls("A")).toHaveLength(3);
    expect(calls("B")).toHaveLength(3);
    expect(calls("C")).toHaveLength(3);
  });

  it("keeps a description the family edited when run again", async () => {
    await run({ stopAfter: "descriptions" });
    const file = join(work(), "descriptions.json");
    const d = json(file);
    d.ava = { description: "EDITED-BY-FAMILY: red hair and round glasses.", edited: true };
    writeFileSync(file, JSON.stringify(d));
    await run();
    expect(json(file).ava.description).toContain("EDITED-BY-FAMILY");
    expect(calls("B")).toHaveLength(3);
    const sceneRequests = claudeCalls
      .filter((c) => /adapt one page/i.test(String(c.system)))
      .map((c) => String(c.messages[0].content));
    expect(sceneRequests.some((t) => t.includes("EDITED-BY-FAMILY"))).toBe(true);
  });

  it("redraws only a deleted sheet, the pages that person is on and those pages' coloring pages", async () => {
    await run({ stopAfter: "sheets" });
    expect(calls("C")).toHaveLength(3);
    await run();
    const plan = json(join(work(), "plan.json")).plan;
    const eBefore = calls("E").length,
      gBefore = calls("G").length;
    const forAva = Object.keys(plan)
      .map(Number)
      .filter((n) => plan[n].includes("ava"))
      .sort((a, b) => a - b);
    expect(forAva.length).toBeGreaterThan(1);
    rmSync(join(work(), "sheets", "ava.png"));
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(calls("C")).toHaveLength(4);
    expect(calls("C").at(-1).person).toBe("ava");
    expect(calls("E").length - eBefore).toBe(forAva.length);
    const newE = calls("E")
      .slice(eBefore)
      .map((c: any) => c.page)
      .sort((a: number, b: number) => a - b);
    expect(newE).toEqual(forAva);
    const withColoring = forAva.filter((n) => foundation.pages.find((p: any) => p.number === n).coloring);
    expect(
      calls("G")
        .slice(gBefore)
        .map((c: any) => c.page)
        .sort((a: number, b: number) => a - b),
    ).toEqual(withColoring);
  });

  it("--redo pages=4 redraws page 4 and its coloring page and nothing else", async () => {
    await run();
    const e = calls("E").length,
      f = calls("F").length,
      g = calls("G").length,
      c = calls("C").length,
      b = calls("B").length,
      d = calls("D").length;
    const r = await run({ redo: "pages=4" });
    expect(r.exitCode).toBe(0);
    expect(
      calls("E")
        .slice(e)
        .map((x: any) => x.page),
    ).toEqual([4]);
    expect(
      calls("F")
        .slice(f)
        .map((x: any) => x.page),
    ).toEqual([4]);
    expect(
      calls("G")
        .slice(g)
        .map((x: any) => x.page),
    ).toEqual([4]);
    expect(calls("C")).toHaveLength(c);
    expect(calls("B")).toHaveLength(b);
    expect(calls("D")).toHaveLength(d);
  });

  it("a plain re-run of a finished order calls no AI service", async () => {
    await run();
    const claudeBefore = claudeCalls.length,
      fetchBefore = fetchCalls.length;
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(claudeCalls).toHaveLength(claudeBefore);
    expect(fetchCalls).toHaveLength(fetchBefore);
  });

  it("--redo descriptions=ava describes Ava again and redraws her sheet", async () => {
    await run();
    const b = calls("B").length,
      c = calls("C").length;
    const r = await run({ redo: "descriptions=ava" });
    expect(r.exitCode).toBe(0);
    expect(
      calls("B")
        .slice(b)
        .map((x: any) => x.person),
    ).toEqual(["ava"]);
    expect(
      calls("C")
        .slice(c)
        .map((x: any) => x.person),
    ).toEqual(["ava"]);
  });
});

describe("family-book: --redo continues and never re-sends a refused prompt", () => {
  const spent = () => json(join(work(), "ledger.json")).spentUsd as number;

  it("--redo pages stopped by the cap continues with the same command without drawing a page twice", async () => {
    await run();
    const base = calls("E").length;
    const r1 = await run({ redo: "pages", cap: String(spent() + 0.9) });
    expect(r1.exitCode).toBe(1);
    expect(r1.summary).toContain(`--redo pages`);
    expect(r1.summary).toContain(`--order-id ${ID}`);
    const first = calls("E")
      .slice(base)
      .map((c: any) => c.page);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(11);
    expect(json(join(work(), "state.json")).redo.key).toBe("pages");
    const r2 = await run({ redo: "pages", cap: "100" });
    expect(r2.exitCode).toBe(0);
    const all = calls("E")
      .slice(base)
      .map((c: any) => c.page)
      .sort((a: number, b: number) => a - b);
    expect(all).toEqual(personalizedPages(foundation).map((p: any) => p.number)); // every page exactly once
    expect(json(join(work(), "state.json")).redo).toBeUndefined();
  });

  it("--redo descriptions=ava --stop-after descriptions: the printed command keeps the family's edit and describes nobody twice", async () => {
    await run();
    const b = calls("B").length;
    const r1 = await run({ redo: "descriptions=ava", stopAfter: "descriptions" });
    expect(r1.exitCode).toBe(0);
    expect(calls("B")).toHaveLength(b + 1);
    expect(r1.summary).toContain(`npm run family-book -- ${folder} --order-id ${ID} --redo descriptions=ava`);
    expect(r1.summary).not.toContain("--stop-after");
    const file = join(work(), "descriptions.json");
    const d = json(file);
    d.ava = { description: "EDITED-AFTER-REDO: freckles and a gap-toothed grin.", edited: true };
    writeFileSync(file, JSON.stringify(d));
    const c = calls("C").length;
    const r2 = await run({ redo: "descriptions=ava" });
    expect(r2.exitCode).toBe(0);
    expect(calls("B")).toHaveLength(b + 1);
    expect(json(file).ava.description).toContain("EDITED-AFTER-REDO");
    expect(
      calls("C")
        .slice(c)
        .map((x: any) => x.person),
    ).toEqual(["ava"]); // her sheet is drawn from the edited text
    // a later, new --redo of the same kind starts again
    await run({ redo: "descriptions=ava" });
    expect(calls("B")).toHaveLength(b + 2);
  });

  it("a refused reference sheet is not re-sent by --redo sheets=<id> or --redo descriptions=<id>", async () => {
    await run({}, { fetchImpl: refusingSheetEdit("Ava") });
    expect(json(join(work(), "sheets", "ava.json")).fallback).toBe("refused");
    const isSheetEdit = (c: { url: string; prompt: string }) =>
      c.url.includes("edits") && c.prompt.includes("How to draw Ava:");
    const isSheetDraw = (c: { url: string; prompt: string }) =>
      !c.url.includes("edits") && c.prompt.includes("How to draw Ava:");
    expect(fetchCalls.filter(isSheetEdit)).toHaveLength(1);
    for (const redo of ["sheets=ava", "descriptions=ava"]) {
      const before = fetchCalls.length;
      const r = await run({ redo }, { fetchImpl: refusingSheetEdit("Ava") });
      expect(r.exitCode).toBe(0);
      const sent = fetchCalls.slice(before);
      expect(sent.filter(isSheetEdit)).toHaveLength(0); // the refused edit is not sent again
      expect(sent.filter(isSheetDraw)).toHaveLength(1); // exactly one text-only sheet call
      expect(json(join(work(), "sheets", "ava.json")).fallback).toBe("refused");
    }
  });

  it("quotes a folder path with spaces in the printed continue command", async () => {
    makeFolder(FAMILY, join(root, "my family"));
    const r = await run({ stopAfter: "descriptions" });
    expect(r.exitCode).toBe(0);
    expect(r.summary).toContain(`'${folder}'`);
  });

  it("a page whose picture was refused is not re-sent by --redo pages=<n>", async () => {
    await run({}, { fetchImpl: makeFetch("Zebra4.") });
    const before = calls("E").filter((c: any) => c.page === 4).length;
    expect(before).toBe(1);
    const r = await run({ redo: "pages=4" }); // the image model would now accept it; the request is still not sent
    expect(r.exitCode).toBe(0);
    expect(calls("E").filter((c: any) => c.page === 4)).toHaveLength(before);
    expect(r.summary).toMatch(/Not personalized[^\n]*: 4/);
  });

  it("a refused coloring page is not re-sent by --redo coloring=<n>", async () => {
    const first = personalizedPages(foundation).find((p: any) => p.coloring).number;
    await run({}, { fetchImpl: makeFetch(undefined, true) });
    expect(calls("G").filter((c: any) => c.page === first)).toHaveLength(1);
    const g = calls("G").length;
    const r = await run({ redo: `coloring=${first}` });
    expect(r.exitCode).toBe(0);
    expect(calls("G")).toHaveLength(g);
  });

  it("a declined scene is not re-sent by --redo scenes=<n>", async () => {
    const r1 = await run({}, { client: makeClient(4) });
    expect(r1.exitCode).toBe(1);
    const d = calls("D").filter((c: any) => c.page === 4).length;
    expect(d).toBe(1);
    const total = calls("D").length;
    const r2 = await run({ redo: "scenes=4" }, { client: makeClient(4) });
    expect(r2.exitCode).toBe(1);
    expect(r2.summary).toMatch(/not sent again/);
    expect(calls("D")).toHaveLength(total);
  });
});

describe("family-book: spend cap", () => {
  it("stops at the cap with exit 1 naming the setting, keeps its state, and resumes with a higher cap", async () => {
    const r1 = await run({ cap: "0.5" });
    expect(r1.exitCode).toBe(1);
    expect(r1.summary).toMatch(/spend cap reached/);
    expect(r1.summary).toContain("FAMILY_ORDER_CAP or --cap");
    expect(r1.summary).toMatch(/Spent \$\d+\.\d\d of the \$0\.5 cap/);
    expect(json(join(work(), "state.json")).status).toBe("stopped: spend cap");
    expect(existsSync(join(orderDir(), "book.json"))).toBe(false);
    const doneC = calls("C").length;
    const r2 = await run({ cap: "100" });
    expect(r2.exitCode).toBe(0);
    expect(existsSync(join(orderDir(), "book.json"))).toBe(true);
    expect(calls("A")).toHaveLength(3);
    expect(calls("C").length).toBeLessThanOrEqual(3);
    expect(calls("C").length).toBeGreaterThanOrEqual(doneC);
  });

  it("reads the default cap from FAMILY_ORDER_CAP", async () => {
    const r = await run({}, { env: { FAMILY_ORDER_CAP: "0.3" } });
    expect(r.exitCode).toBe(1);
    expect(r.summary).toMatch(/\$0\.3 cap/);
  });
});

describe("family-book: options", () => {
  it("parseRedo reads lists with values, and rejects unknown steps and bad values", () => {
    expect(parseRedo("")).toEqual({});
    const r = parseRedo("sheets=ava,noah,pages=4,14,coloring,plan", ["ava", "noah"]);
    expect([...r.sheets]).toEqual(["ava", "noah"]);
    expect([...r.pages]).toEqual([4, 14]);
    expect(r.coloring).toBe(true);
    expect(r.plan).toBe(true);
    expect(() => parseRedo("sparkles")).toThrow(/unknown step/);
    expect(() => parseRedo("pages=four")).toThrow(/page number/);
    expect(() => parseRedo("sheets=zed", ["ava"])).toThrow(/person id/);
  });

  it("parseArgs reads the flags and rejects unknown ones", () => {
    expect(
      parseArgs([
        "fam",
        "--dry-run",
        "--cap",
        "5",
        "--order-id",
        "x1",
        "--stop-after",
        "sheets",
        "--redo",
        "pages=4",
        "--quality",
        "low",
      ]),
    ).toEqual({
      folder: "fam",
      dryRun: true,
      cap: "5",
      orderId: "x1",
      stopAfter: "sheets",
      redo: "pages=4",
      quality: "low",
    });
    expect(() => parseArgs(["fam", "--wat"])).toThrow(/unknown option/);
    expect(() => parseArgs(["a", "b"])).toThrow(/unexpected/);
  });
});
