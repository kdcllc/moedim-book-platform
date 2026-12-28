// The run's progress: onProgress calls and orders-work/<id>/progress.json while a mocked 2-person run goes through the pipeline.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;

// The Foundry SDK is mocked so no test reaches the network.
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
const { runFamilyBook, createProgressTracker } = (await import("../../scripts/family/book.mjs")) as Record<string, any>;
// biome-ignore format: @ts-expect-error must stay on the line it covers
// @ts-expect-error plain .mjs script, no type declarations
const { fallbackPlan, pageBudgets, personalizedPages } = (await import("../../scripts/family/order.mjs")) as Record<string, any>;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const REFUSED = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const ID = "levi-progress";
const REAL_BOOK = join(__dirname, "..", "fixtures", "books", "hanukkah", "book.json");
const FAMILY = {
  consent: true,
  people: [
    { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
    { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9" },
  ],
};

type Item = {
  step: string;
  index: number;
  total: number;
  label: string;
  itemStartedAt: string;
  avgItemMs: number | null;
};
let root: string, folder: string, foundation: any;
let events: Array<Item | null>;
let fileAtEvent: Array<any>; // progress.json as read inside each non-null onProgress call
let errs: string[];
let clock: number;

const work = () => join(root, "orders-work", ID);
const progressFile = () => join(work(), "progress.json");
const json = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const items = (step?: string) => events.filter((e): e is Item => !!e && (!step || e.step === step));
const pageNumbers = () => personalizedPages(foundation).map((p: any) => p.number as number);

function makeFolder() {
  folder = join(root, "family-folder");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "family.json"), JSON.stringify(FAMILY));
  for (const p of FAMILY.people) {
    mkdirSync(join(folder, "photos", p.id), { recursive: true });
    writeFileSync(
      join(folder, "photos", p.id, "one.png"),
      Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`PHOTO-${p.id}`)]),
    );
  }
}

const config = () => ({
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
});

function makeClient(opts: { refusePhotoOf?: string; refuseScene?: number } = {}) {
  const plan = fallbackPlan(FAMILY.people, pageNumbers(), pageBudgets(foundation, [], HANUKKAH_PROFILE));
  return {
    apiKey: "claude-key-123456",
    messages: {
      create: async (req: any) => {
        const sys = String(req.system);
        const refusal = {
          stop_reason: "refusal",
          stop_details: { category: "test" },
          content: [],
          usage: { input_tokens: 100, output_tokens: 0 },
        };
        let payload: any;
        if (/check one picture that a family/i.test(sys)) {
          const ageText = JSON.stringify(req.messages[0].content);
          if (opts.refusePhotoOf && ageText.includes(`described by the family as ${opts.refusePhotoOf}`))
            return refusal;
          payload = { usable: true, problems: [], ageGroupGuess: "adult" };
        } else if (/how one person looks/i.test(sys)) {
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
        } else if (/plan which members/i.test(sys)) {
          payload = { pages: Object.entries(plan).map(([number, members]) => ({ number: Number(number), members })) };
        } else if (/adapt one page/i.test(sys)) {
          const head = JSON.parse(String(req.messages[0].content).split("\n\nProblems")[0]!);
          if (head.page.number === opts.refuseScene) return refusal;
          payload = {
            members: head.membersToShow,
            prompt: `${head.membersToShow.join(" and ")} share the moment. Zebra${head.page.number}.`,
            alt: `alt ${head.page.number}`,
          };
        } else if (/count the branches of the Temple lampstand/i.test(sys)) {
          payload = { present: true, branches: 7 };
        } else {
          const head = JSON.parse(req.messages[0].content[0].text);
          payload = {
            pass: true,
            peopleCount: 2,
            likeness: Object.fromEntries(head.members.map((m: any) => [m.id, 4])),
            problems: [],
            mouseSpot: `behind the jar on page ${head.page.number}`,
            lampstand: { present: true, branches: 7 },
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
function makeFetch(refuse?: string) {
  let n = 0;
  return async (url: string, init: any) => {
    const prompt = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
    if (refuse && prompt.includes(refuse) && url.includes("edits") && prompt.includes("REFERENCE IMAGES:"))
      return res(400, REFUSED);
    const png = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`IMG-${++n}`)]);
    return res(200, { data: [{ b64_json: png.toString("base64") }] });
  };
}

function deps(extra: Record<string, unknown> = {}) {
  return {
    buildPdf: async (a: any) => ({
      file: join(root, "orders-work", a.orderId, "book.pdf"),
      pages: 4,
      bytes: 1,
      warnings: [] as string[],
    }),
    repoRoot: root,
    config: config(),
    client: makeClient(),
    fetchImpl: makeFetch(),
    env: {},
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: () => {},
    err: (m: string) => errs.push(m),
    now: () => (clock += 1000), // every reading is 1 s later, so every item has a positive duration
    onProgress: (c: Item | null) => {
      events.push(c ? { ...c } : null);
      if (c) fileAtEvent.push(existsSync(progressFile()) ? json(progressFile()) : null);
    },
    ...extra,
  };
}
const run = (options: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  runFamilyBook({ folder, orderId: ID, ...options }, deps(extra));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "family-progress-"));
  mkdirSync(join(root, "public", "book"), { recursive: true });
  cpSync(REAL_BOOK, join(root, "public", "book", "book.json"));
  foundation = json(REAL_BOOK);
  events = [];
  fileAtEvent = [];
  errs = [];
  clock = Date.UTC(2026, 10, 29, 12);
  makeFolder();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("runFamilyBook progress: a full 2-person run", () => {
  it("calls onProgress in step order with the right index, total and label", async () => {
    const r = await run();
    expect(r.exitCode).toBe(0);
    const order = [...new Set(items().map((i) => i.step))];
    expect(order).toEqual(["photos", "descriptions", "sheets", "scenes", "pages", "coloring"]);
    // the steps appear as contiguous runs, in pipeline order
    expect(items().map((i) => i.step)).toEqual(
      [...items().map((i) => i.step)].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );

    for (const step of ["photos", "descriptions", "sheets"]) {
      expect(
        items(step).map((i) => [i.index, i.total, i.label]),
        step,
      ).toEqual([
        [1, 2, "Miriam"],
        [2, 2, "Ava"],
      ]);
    }
    const pages = pageNumbers();
    for (const step of ["scenes", "pages"]) {
      const got = items(step);
      expect(
        got.map((i) => i.index),
        step,
      ).toEqual(pages.map((_: number, i: number) => i + 1));
      expect(
        got.every((i) => i.total === pages.length),
        step,
      ).toBe(true);
      expect(
        got.map((i) => i.label),
        step,
      ).toEqual(pages.map((n: number) => (n === 0 ? "the cover" : `Page ${n}`)));
    }
    expect(pages[0]).toBe(0); // precondition: the real book personalizes its cover, so "the cover" is exercised
    expect(items("pages")[0]!.label).toBe("the cover");
    for (const i of items()) expect(Date.parse(i.itemStartedAt)).toBeGreaterThanOrEqual(Date.UTC(2026, 10, 29, 12));
  });

  it("avgItemMs is null on the first item of a step, then a positive number", async () => {
    await run();
    for (const step of ["photos", "descriptions", "sheets", "scenes", "pages"]) {
      const got = items(step);
      expect(got[0]!.avgItemMs, `${step} first`).toBeNull();
      expect(typeof got[1]!.avgItemMs, `${step} second`).toBe("number");
      expect(got[1]!.avgItemMs!).toBeGreaterThan(0);
    }
  });

  it("progress.json holds the same item during each call, and is gone when the run is done", async () => {
    await run();
    expect(fileAtEvent.length).toBe(items().length);
    items().forEach((item, i) => expect(fileAtEvent[i]).toEqual({ v: 1, ...item }));
    expect(existsSync(progressFile())).toBe(false);
    expect(events.at(-1)).toBeNull();
  });

  it("calls onProgress(null) right after the last item of each per-item step", async () => {
    await run();
    for (const step of ["photos", "descriptions", "sheets", "scenes", "pages", "coloring"]) {
      const last = events
        .map((e, i) => (e?.step === step ? i : -1))
        .filter((i) => i >= 0)
        .at(-1)!;
      expect(last, step).toBeGreaterThanOrEqual(0);
      expect(events[last + 1], `after the last ${step} item`).toBeNull();
    }
  });
});

describe("runFamilyBook progress: kept items", () => {
  it("a second identical run works on nothing: no item is reported", async () => {
    await run();
    events = [];
    fileAtEvent = [];
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(items()).toHaveLength(0);
    expect(existsSync(progressFile())).toBe(false);
  });

  it("after a stop at descriptions, the next run counts only the sheets and later items", async () => {
    await run({ stopAfter: "descriptions" });
    events = [];
    fileAtEvent = [];
    await run();
    expect(items("photos")).toHaveLength(0);
    expect(items("descriptions")).toHaveLength(0);
    expect(items("sheets").map((i) => [i.index, i.total])).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it("a redo of one person's description counts that person only (total 1)", async () => {
    await run();
    events = [];
    fileAtEvent = [];
    await run({ redo: "descriptions=ava" });
    expect(items("descriptions").map((i) => [i.index, i.total, i.label])).toEqual([[1, 1, "Ava"]]);
    expect(items("sheets").map((i) => [i.index, i.total, i.label])).toEqual([[1, 1, "Ava"]]);
  });

  it("a page redo mixing drawn pages with refused and unchanged ones plans total = the pages that begin", async () => {
    await run({}, { fetchImpl: makeFetch("Zebra4.") }); // page 4's picture is refused and recorded; the others are drawn
    expect(json(join(work(), "pages.json")).pages["4"].refused).toBe(true); // precondition
    // pages=5: page 4 is kept (refused before) and every other page is unchanged, so only page 5 is drawn
    events = [];
    fileAtEvent = [];
    expect((await run({ redo: "pages=5" })).exitCode).toBe(0);
    expect(items("pages").map((i) => [i.label, i.index, i.total])).toEqual([["Page 5", 1, 1]]);
    // pages=4,5: both begin (page 4's record is reset, its request is then found refused and not sent), total matches
    events = [];
    fileAtEvent = [];
    expect((await run({ redo: "pages=4,5" })).exitCode).toBe(0);
    const got = items("pages");
    expect(got.map((i) => i.label)).toEqual(["Page 4", "Page 5"]);
    expect(got.map((i) => i.total)).toEqual([2, 2]);
  });

  it("checkPhotos does not count a person whose only uncached photo was refused before", async () => {
    const first = await run({}, { client: makeClient({ refusePhotoOf: "adult" }) }); // Miriam's photo is declined; Ava's is never reached
    expect(first.exitCode).toBe(1);
    expect(existsSync(join(work(), "refusals.json"))).toBe(true);
    events = [];
    fileAtEvent = [];
    const r = await run();
    expect(r.exitCode).toBe(0);
    // Miriam's request is not sent again, so only Ava is checked: one item of one (not "1 of 2")
    expect(items("photos").map((i) => [i.index, i.total, i.label])).toEqual([[1, 1, "Ava"]]);
  });
});

describe("runFamilyBook progress: progress.json is removed on every way out", () => {
  it("after --stop-after", async () => {
    const r = await run({ stopAfter: "descriptions" });
    expect(r.exitCode).toBe(0);
    expect(items("descriptions")).toHaveLength(2); // precondition: an item was in progress during the run
    expect(existsSync(progressFile())).toBe(false);
    expect(events.at(-1)).toBeNull();
  });

  it("after a failure in the middle of a step", async () => {
    const r = await run({}, { client: makeClient({ refuseScene: 4 }) });
    expect(r.exitCode).toBe(1);
    expect(items("scenes").length).toBeGreaterThan(0); // precondition: the run got as far as a scene item
    expect(fileAtEvent.at(-1)).toMatchObject({ step: "scenes" });
    expect(existsSync(progressFile())).toBe(false);
    expect(events.at(-1)).toBeNull();
  });

  it("clears a leftover file of an earlier run before it starts", async () => {
    mkdirSync(work(), { recursive: true });
    writeFileSync(
      progressFile(),
      JSON.stringify({
        v: 1,
        step: "pages",
        index: 1,
        total: 1,
        label: "old",
        itemStartedAt: "2020-01-01T00:00:00Z",
        avgItemMs: null,
      }),
    );
    await run({ stopAfter: "descriptions" });
    expect(events[0]).toBeNull();
    expect(existsSync(progressFile())).toBe(false);
  });
});

describe("runFamilyBook progress: onProgress that throws", () => {
  it("does not fail the run, and the problem is reported once", async () => {
    const calls: number[] = [];
    const r = await run(
      {},
      {
        onProgress: () => {
          calls.push(1);
          throw new Error("boom");
        },
      },
    );
    expect(r.exitCode).toBe(0);
    expect(calls.length).toBeGreaterThan(10); // called for every item, not only until the first throw
    expect(errs.filter((m) => m.includes("progress cannot be shown"))).toHaveLength(1);
    expect(errs.join("\n")).toContain("boom");
    expect(existsSync(join(root, "public", "orders", ID, "book.json"))).toBe(true);
  });
});

describe("createProgressTracker", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tracker-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("averages the finished items of a step; plan(0) clears; begin without plan still works", () => {
    let t = 1000;
    const seen: Array<Item | null> = [];
    const tr = createProgressTracker({ workDir: dir, onProgress: (c: Item | null) => seen.push(c), now: () => t });
    tr.plan("pages", 3);
    tr.begin("pages", "Page 1");
    t += 100;
    tr.begin("pages", "Page 2");
    t += 300;
    tr.begin("pages", "Page 3");
    const avgs = seen.filter(Boolean).map((c) => c!.avgItemMs);
    expect(avgs).toEqual([null, 100, 200]);
    tr.end("pages");
    expect(seen.at(-1)).toBeNull();
    expect(existsSync(join(dir, "progress.json"))).toBe(false);
    seen.length = 0;
    tr.plan("scenes", 0);
    expect(seen).toEqual([null]);
    tr.begin("coloring", "Page 9"); // never planned: total is at least the index
    expect(seen.at(-1)).toMatchObject({ step: "coloring", index: 1, total: 1 });
  });

  it("total grows when more items begin than were planned (index never above total)", () => {
    const seen: Item[] = [];
    const tr = createProgressTracker({ workDir: dir, onProgress: (c: Item | null) => c && seen.push(c), now: () => 5 });
    tr.plan("pages", 1);
    tr.begin("pages", "A");
    tr.begin("pages", "B");
    expect(seen.map((c) => [c.index, c.total])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it("a failing file write (workDir is a file) is reported once and onProgress still gets the item", () => {
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "x");
    const errors: string[] = [];
    const seen: Array<Item | null> = [];
    const tr = createProgressTracker({
      workDir: join(blocker, "sub"),
      onProgress: (c: Item | null) => seen.push(c),
      err: (m: string) => errors.push(m),
      now: () => 1,
    });
    tr.begin("pages", "A");
    tr.begin("pages", "B");
    expect(errors).toHaveLength(1);
    expect(seen.filter(Boolean)).toHaveLength(2);
  });
});
