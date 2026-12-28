import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/family/book-pages.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { createLedger, SpendCapError } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { pickMouseSpots } = (await import("../../scripts/family/mouse-spot.mjs")) as Record<string, any>;
const { readQc } = mod;
// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE, pageBadWords } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;
/** Every call gets the legacy Hanukkah profile unless it names another. */
const withProfile = (fn: string) => (args: Record<string, any>) =>
  mod[fn]({ profile: LEGACY_HANUKKAH_PROFILE, ...args });
const planMembers = withProfile("planMembers");
const writeScenes = withProfile("writeScenes");
const drawPages = withProfile("drawPages");
const drawColoring = withProfile("drawColoring");
const qcSchema = (ids: string[]) => mod.qcSchema(ids, LEGACY_HANUKKAH_PROFILE);
const PAGE_BAD_WORDS = pageBadWords(LEGACY_HANUKKAH_PROFILE);

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_C = "claude-key-123456";
const KEY_I = "image-key-123456";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const okImage = () => res(200, { data: [{ b64_json: PNG_B64 }] });
const REFUSED = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const PARAM_ERROR = '{"error":{"message":"Unknown parameter: \'output_format\'.","type":"invalid_request_error"}}';

const BOOK = {
  imageStyle: "WATERCOLOR-STYLE-X",
  coloringStyle: "OUTLINE-STYLE-X",
  promptRules: ["rule one"],
  cast: {
    family: "GENERIC FAMILY TEXT",
    modern: "GENERIC MODERN TEXT",
    judea: "JUDEA CAST TEXT",
    judah: "JUDAH CAST LINE",
    brothers: "BROTHERS CAST LINE",
    temple: "TEMPLE CAST LINE",
    lampstand: "LAMPSTAND CAST LINE",
  },
  pages: [
    {
      number: 0,
      title: "Cover",
      text: "cover words",
      image: { prompt: "COVER original scene", cast: ["judea", "family"] },
    },
    {
      number: 14,
      title: "Safe in the Caves",
      text: "words 14",
      image: { prompt: "CAVE original scene", cast: ["judea", "judah", "brothers", "family"] },
      coloring: { prompt: "c14" },
    },
    {
      number: 19,
      title: "A Great Miracle",
      text: "words 19",
      image: { prompt: "A cozy kitchen at night with candles.", cast: ["modern"] },
      coloring: { prompt: "c19" },
    },
    {
      number: 20,
      title: "Remembering",
      text: "words 20",
      image: {
        prompt: "A living room. Above them, in one cloud the Temple gleams on its hill.",
        cast: ["modern", "judah", "temple", "lampstand"],
      },
      coloring: { prompt: "c20" },
    },
  ],
};

const family = {
  consent: true,
  people: [
    { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
    { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9" },
    { id: "noah", name: "Noah", role: "child", ageGroup: "child-6-9" },
  ],
};
const VALID_PLAN = {
  0: ["ima", "ava", "noah"],
  14: ["ava", "noah"],
  19: ["ima", "ava", "noah"],
  20: ["ima", "ava", "noah"],
};
const descriptions = { ima: "dark curls, brown eyes", ava: "red hair, glasses", noah: "short brown hair" };

let dir: string;
let paths: any;
let logs: string[];
let claudeCalls: any[];
let fetchCalls: { url: string; form: FormData }[];

const config = () => ({
  claude: { apiKey: KEY_C, resource: "r", deployment: "claude-test" },
  image: {
    apiKey: KEY_I,
    endpoint: "https://img.example.test",
    deployment: "img-dep",
    apiVersion: "2024-02-01",
    auth: "bearer",
  },
  spendCapUsd: 100,
  outDir: dir,
  rpm: 600,
});

type Replies = {
  plan?: any[];
  scene?: Record<number, any[]>;
  qc?: any[];
  refuse?: { plan?: boolean; scene?: boolean };
};

// Claude mock: answers by the system prompt. plan/scene/qc replies are queues; the last entry repeats.
function makeClient(replies: Replies = {}) {
  const plan = [...(replies.plan ?? [])];
  const scene = Object.fromEntries(Object.entries(replies.scene ?? {}).map(([k, v]) => [k, [...v]]));
  const qc = [...(replies.qc ?? [])];
  const next = (q: any[]) => (q.length > 1 ? q.shift() : q[0]);
  return {
    apiKey: KEY_C,
    messages: {
      create: async (req: any) => {
        claudeCalls.push(req);
        const sys = String(req.system);
        let payload: any;
        if (
          (replies.refuse?.plan && /plan which members/i.test(sys)) ||
          (replies.refuse?.scene && /adapt one page/i.test(sys))
        ) {
          return {
            stop_reason: "refusal",
            stop_details: { category: "test" },
            content: [],
            usage: { input_tokens: 100, output_tokens: 0 },
          };
        }
        if (/plan which members/i.test(sys)) {
          payload = plan.length
            ? next(plan)
            : { pages: Object.entries(VALID_PLAN).map(([number, members]) => ({ number: Number(number), members })) };
        } else if (/adapt one page/i.test(sys)) {
          const head = JSON.parse(String(req.messages[0].content).split("\n\nProblems")[0]!);
          const n = head.page.number;
          payload = scene[n]?.length
            ? next(scene[n])
            : {
                members: head.membersToShow,
                prompt: `${head.membersToShow.join(" and ")} share the moment by lamplight.`,
                alt: `alt ${n}`,
              };
        } else if (/count the branches of the Temple lampstand/i.test(sys)) {
          payload = { present: true, branches: 7 };
        } else {
          const head = JSON.parse(req.messages[0].content[0].text);
          const ids = head.members.map((m: any) => m.id);
          const r = qc.length ? next(qc) : { pass: true, problems: [] };
          const n = head.page.number;
          payload = {
            pass: r.pass,
            peopleCount: 2,
            likeness: Object.fromEntries(ids.map((id: string) => [id, 4])),
            problems: r.problems ?? [],
            mouseSpot: "mouseSpot" in r ? r.mouseSpot : null,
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

function makeFetch(responses: any[] = []) {
  const queue = [...responses];
  return async (url: string, init: any) => {
    fetchCalls.push({ url, form: init.body });
    return queue.length > 1 ? queue.shift() : (queue[0] ?? okImage());
  };
}

function deps(extra: Record<string, unknown> = {}) {
  return {
    config: config(),
    client: makeClient(),
    fetchImpl: makeFetch(),
    ledger: createLedger({ dir: join(dir, "ledger"), capUsd: 100 }),
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    ...extra,
  };
}

function makeSheets(tag = "a") {
  mkdirSync(paths.sheetsDir, { recursive: true });
  const out: Record<string, any> = {};
  for (const p of family.people) {
    const f = join(paths.sheetsDir, `${p.id}.png`);
    writeFileSync(f, Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`SHEET-${p.id}-${tag}`)]));
    out[p.id] = { file: f, mode: "described" };
  }
  return out;
}

const scenesFor = (plan: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(plan).map(([n, members]) => [
      n,
      { members, prompt: `SCENE ${n}: ${members.join(" and ")} together.`, alt: `alt ${n}` },
    ]),
  );
const imagePrompts = () => fetchCalls.map((c) => String(c.form.get("prompt")));
const ledgerLines = () =>
  readFileSync(join(dir, "ledger", "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const qcCalls = () => claudeCalls.filter((c) => /check one picture/i.test(String(c.system)));
const draw = (extra: Record<string, unknown> = {}, d = deps()) =>
  drawPages({
    family,
    book: BOOK,
    scenes: scenesFor({ 14: VALID_PLAN[14] }),
    sheets: makeSheets(),
    descriptions,
    paths,
    deps: d,
    ...extra,
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "book-pages-"));
  const workDir = join(dir, "work");
  paths = {
    workDir,
    imagesDir: join(dir, "images"),
    coloringDir: join(dir, "coloring"),
    sheetsDir: join(workDir, "sheets"),
  };
  logs = [];
  claudeCalls = [];
  fetchCalls = [];
});

describe("exports", () => {
  it("exports the four steps and the forbidden-word list", () => {
    for (const k of ["planMembers", "writeScenes", "drawPages", "drawColoring"]) expect(typeof mod[k]).toBe("function");
    expect(PAGE_BAD_WORDS.length).toBeGreaterThan(5);
  });
});

describe("planMembers", () => {
  it("re-asks once with the problems, then uses the fallback plan", async () => {
    const bad = {
      pages: [
        { number: 0, members: ["ima"] },
        { number: 14, members: ["ima"] },
        { number: 19, members: ["ima"] },
        { number: 20, members: ["ima"] },
      ],
    };
    const d = deps({ client: makeClient({ plan: [bad, bad] }) });
    const r = await planMembers({ family, book: BOOK, paths, deps: d });
    expect(r.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(2);
    expect(String(claudeCalls[1].messages.at(-1).content)).toMatch(/Problems|problems/);
    expect(logs.some((l) => /fallback/.test(l))).toBe(true);
    expect(JSON.parse(readFileSync(join(paths.workDir, "plan.json"), "utf8")).source).toBe("fallback");
    for (const n of [0, 14, 19, 20]) expect(r.plan[n].length).toBeGreaterThan(0);
  });

  it("rejects a plan over a page's budget (page 14 has room for 2) and accepts the corrected answer", async () => {
    const over = {
      pages: [
        { number: 0, members: ["ima", "ava"] },
        { number: 14, members: ["ava", "noah", "ima"] },
        { number: 19, members: ["noah", "ava"] },
        { number: 20, members: ["ima", "noah"] },
      ],
    };
    const good = {
      pages: Object.entries(VALID_PLAN).map(([number, members]) => ({ number: Number(number), members })),
    };
    const d = deps({ client: makeClient({ plan: [over, good] }) });
    const r = await planMembers({ family, book: BOOK, paths, deps: d });
    expect(r.source).toBe("claude");
    expect(r.plan[14]).toEqual(["ava", "noah"]);
    expect(claudeCalls).toHaveLength(2);
    expect(String(claudeCalls[1].messages.at(-1).content)).toMatch(/page 14: needs 1 to 2/);
  });

  it("does not re-ask a declined plan request: it is sent once, then the fallback plan is used", async () => {
    const d = deps({ client: makeClient({ refuse: { plan: true } }) });
    const r = await planMembers({ family, book: BOOK, paths, deps: d });
    expect(r.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(1);
    expect(logs.some((l) => /declined/.test(l))).toBe(true);
  });

  it("saves plan.json, reuses it, and asks again on redo", async () => {
    const d = deps();
    await planMembers({ family, book: BOOK, paths, deps: d });
    await planMembers({ family, book: BOOK, paths, deps: d });
    expect(claudeCalls).toHaveLength(1);
    await planMembers({ family, book: BOOK, paths, deps: d, redo: true });
    expect(claudeCalls).toHaveLength(2);
  });
});

describe("writeScenes", () => {
  const write = (replies: Replies, plan: Record<string, string[]> = VALID_PLAN, extra: Record<string, unknown> = {}) =>
    writeScenes({
      family,
      book: BOOK,
      plan,
      descriptions,
      paths,
      deps: deps({ client: makeClient(replies) }),
      ...extra,
    });
  const scene = (members: string[], prompt: string) => ({ members, prompt, alt: "alt" });

  it("rejects a scene that leaves a child out", async () => {
    await expect(
      write({ scene: { 19: [scene(["ima", "noah"], "Miriam and Noah light the candles.")] } }, { 19: VALID_PLAN[19] }),
    ).rejects.toThrow(/Ava \(ava\) must be in the picture/);
  });

  it("keeps page 20's Temple daydream (it is in the book's own scene)", async () => {
    const out = await write(
      {
        scene: {
          20: [
            scene(
              ["ima", "ava", "noah"],
              "Miriam, Ava and Noah snuggle on the rug while the Temple gleams in a daydream cloud above them.",
            ),
          ],
        },
      },
      { 20: VALID_PLAN[20] },
    );
    expect(out[20].prompt).toMatch(/Temple/);
    expect(claudeCalls).toHaveLength(1);
  });

  it("rejects a setting word that the book's own scene on page 19 does not have", async () => {
    const bad = scene(["noah", "ava"], "Noah and Ava light candles while the hills of Judea rise behind them.");
    await expect(write({ scene: { 19: [bad] } }, { 19: VALID_PLAN[19] })).rejects.toThrow(/Judea/);
    expect(claudeCalls).toHaveLength(2); // asked once, re-asked once
  });

  it("rejects a setting word on page 20 even though the Temple is allowed there", async () => {
    const bad = scene(
      ["ima", "noah"],
      "Miriam and Noah watch the Temple daydream where the hills of Judea lie far away.",
    );
    await expect(write({ scene: { 20: [bad] } }, { 20: VALID_PLAN[20] })).rejects.toThrow(/Judea/);
  });

  it("rejects scene members that differ from the plan, and accepts the corrected answer on the re-ask", async () => {
    const wrong = scene(["ima", "ava"], "Miriam and Ava share the moment.");
    const right = scene(["ava", "noah"], "Ava and Noah share the moment.");
    const out = await write({ scene: { 14: [wrong, right] } }, { 14: VALID_PLAN[14] });
    expect(out[14].members).toEqual(["ava", "noah"]);
    expect(claudeCalls).toHaveLength(2);
    expect(String(claudeCalls[1].messages.at(-1).content)).toMatch(/planned/);
  });

  it("sends a declined scene request exactly once across two runs, then stops naming the page; redo may ask again", async () => {
    const d = deps({ client: makeClient({ refuse: { scene: true } }) });
    const run = (extra: Record<string, unknown> = {}) =>
      writeScenes({ family, book: BOOK, plan: { 14: VALID_PLAN[14] }, descriptions, paths, deps: d, ...extra });
    await expect(run()).rejects.toThrow(/page 14.*declined/);
    expect(claudeCalls).toHaveLength(1); // not re-asked inside the run
    await expect(run()).rejects.toThrow(/page 14.*not sent again/);
    expect(claudeCalls).toHaveLength(1); // not re-sent on the next run
    await expect(run({ redo: true })).rejects.toThrow(/declined/);
    expect(claudeCalls).toHaveLength(2);
  });

  it("reuses a page's scene while its members and descriptions are unchanged; a new description rewrites it", async () => {
    const d = deps();
    await writeScenes({ family, book: BOOK, plan: { 14: VALID_PLAN[14] }, descriptions, paths, deps: d });
    await writeScenes({ family, book: BOOK, plan: { 14: VALID_PLAN[14] }, descriptions, paths, deps: d });
    expect(claudeCalls).toHaveLength(1);
    await writeScenes({
      family,
      book: BOOK,
      plan: { 14: VALID_PLAN[14] },
      descriptions: { ...descriptions, ava: "red hair, no glasses" },
      paths,
      deps: d,
    });
    expect(claudeCalls).toHaveLength(2);
    await writeScenes({
      family,
      book: BOOK,
      plan: { 14: VALID_PLAN[14] },
      descriptions: { ...descriptions, ava: "red hair, no glasses" },
      paths,
      deps: d,
      redo: true,
    });
    expect(claudeCalls).toHaveLength(3);
    expect(existsSync(join(paths.workDir, "scenes.json"))).toBe(true);
  });

  it("sends each page's code-picked mouseHidingSpot (seeded by the order folder name) in the scene request", async () => {
    const plan = { 14: VALID_PLAN[14], 19: VALID_PLAN[19], 20: VALID_PLAN[20] };
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: deps() });
    const spots = pickMouseSpots("work", [14, 19, 20]);
    expect(claudeCalls).toHaveLength(3);
    for (const c of claudeCalls) {
      const head = JSON.parse(String(c.messages[0].content).split("\n\nProblems")[0]!);
      expect(head.mouseHidingSpot).toEqual(spots[head.page.number]);
      expect(head.mouseHidingSpot.sentence).toMatch(/^Hide the mouse /);
    }
    const saved = JSON.parse(readFileSync(join(paths.workDir, "scenes.json"), "utf8"));
    expect(saved.pages["19"].mouseHidingSpot).toEqual(spots[19]);
  });

  it("reuses a saved scene with the same spot; rewrites one with a different or missing spot", async () => {
    const plan = { 14: VALID_PLAN[14] };
    const d = deps();
    const file = join(paths.workDir, "scenes.json");
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: d });
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: d });
    expect(claudeCalls).toHaveLength(1); // same spot: reused
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.pages["14"].mouseHidingSpot = { ...saved.pages["14"].mouseHidingSpot, place: "a different object" };
    writeFileSync(file, JSON.stringify(saved));
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: d });
    expect(claudeCalls).toHaveLength(2); // different spot: rewritten
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: d });
    expect(claudeCalls).toHaveLength(2); // and now saved with the new pick
    delete saved.pages["14"].mouseHidingSpot;
    writeFileSync(file, JSON.stringify(saved));
    await writeScenes({ family, book: BOOK, plan, descriptions, paths, deps: d });
    expect(claudeCalls).toHaveLength(3); // an old scene without a spot is not reused
  });
});

describe("drawPages", () => {
  it("builds the prompt from the book's own cast lines and style, with the family overriding the generic family", async () => {
    const out = await draw();
    const p = imagePrompts()[0]!;
    expect(p).toContain("STYLE: WATERCOLOR-STYLE-X");
    expect(p).toContain("JUDAH CAST LINE");
    expect(p).toContain("BROTHERS CAST LINE");
    expect(p).toContain("JUDEA CAST TEXT");
    expect(p).not.toContain("GENERIC FAMILY TEXT");
    expect(p).toMatch(/Ava, child \(child-6-9\): red hair, glasses/);
    expect(p).toContain("SCENE: SCENE 14");
    expect(fetchCalls[0]!.url).toContain("/openai/v1/images/edits");
    expect(fetchCalls[0]!.form.get("size")).toBe("1024x1536");
    expect(fetchCalls[0]!.form.get("quality")).toBe("high");
    expect(fetchCalls[0]!.form.getAll("image[]")).toHaveLength(2); // two member sheets
    expect(out[14]).toMatchObject({ file: "page-14.jpg", attempts: 1, pass: true, needsHuman: false, format: "jpeg" });
    expect(existsSync(join(paths.imagesDir, "page-14.jpg"))).toBe(true);
  });

  it("asks for jpeg at 85; one 400 parameter error is resent once without those fields and saved as png", async () => {
    const d = deps({ fetchImpl: makeFetch([res(400, PARAM_ERROR), okImage()]) });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]!.form.get("output_format")).toBe("jpeg");
    expect(fetchCalls[0]!.form.get("output_compression")).toBe("85");
    expect(fetchCalls[1]!.form.get("output_format")).toBeNull();
    expect(fetchCalls[1]!.form.get("output_compression")).toBeNull();
    expect(out[14]).toMatchObject({ file: "page-14.png", format: "png", needsHuman: false });
    expect(out[14].refused).toBeUndefined();
    expect(existsSync(join(paths.imagesDir, "page-14.png"))).toBe(true);
  });

  it("redraws a failing picture twice at retryQuality with the problems added, then flags the page for a person", async () => {
    const d = deps({ client: makeClient({ qc: [{ pass: false, problems: ["Ava has no glasses"] }] }) });
    const out = await draw({ quality: "high", retryQuality: "medium" }, d);
    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls.map((c) => c.form.get("quality"))).toEqual(["high", "medium", "medium"]);
    expect(imagePrompts()[1]).toContain("Fix these problems from the last try: Ava has no glasses");
    expect(qcCalls()).toHaveLength(3);
    expect(out[14]).toMatchObject({ attempts: 3, pass: false, needsHuman: true, problems: ["Ava has no glasses"] });
  });

  it("stops redrawing as soon as a redraw passes", async () => {
    const d = deps({ client: makeClient({ qc: [{ pass: false, problems: ["x"] }, { pass: true }] }) });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(2);
    expect(out[14]).toMatchObject({ attempts: 2, pass: true, needsHuman: false });
  });

  it("never re-sends a refused prompt: needsHuman with refused, and not again on a re-run or redo", async () => {
    const d = deps({ fetchImpl: makeFetch([res(400, REFUSED)]) });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(1);
    expect(out[14]).toMatchObject({ needsHuman: true, refused: true, file: null });
    expect(qcCalls()).toHaveLength(0);
    await draw({}, d);
    await draw({ redo: true }, d);
    expect(fetchCalls).toHaveLength(1);
  });

  it("reuses a finished page on a re-run; a changed sheet redraws it; a changed scene redraws it; redo redraws it", async () => {
    const d = deps();
    const scenes = scenesFor({ 14: VALID_PLAN[14] });
    const common = { family, book: BOOK, scenes, descriptions, paths, deps: d };
    await drawPages({ ...common, sheets: makeSheets("a") });
    await drawPages({ ...common, sheets: makeSheets("a") });
    expect(fetchCalls).toHaveLength(1);
    await drawPages({ ...common, sheets: makeSheets("b") });
    expect(fetchCalls).toHaveLength(2);
    await drawPages({
      ...common,
      scenes: { 14: { ...scenes[14], prompt: "A brand new scene." } },
      sheets: makeSheets("b"),
    });
    expect(fetchCalls).toHaveLength(3);
    await drawPages({ ...common, sheets: makeSheets("b"), redo: true });
    expect(fetchCalls).toHaveLength(4);
  });

  it("stops with the spend cap error and keeps the pages already drawn", async () => {
    const scenes = scenesFor({ 14: VALID_PLAN[14], 19: VALID_PLAN[19] });
    const ledger = createLedger({ dir: join(dir, "ledger"), capUsd: 0.4 });
    await expect(
      drawPages({ family, book: BOOK, scenes, sheets: makeSheets(), descriptions, paths, deps: deps({ ledger }) }),
    ).rejects.toBeInstanceOf(SpendCapError);
    const saved = JSON.parse(readFileSync(join(paths.workDir, "pages.json"), "utf8"));
    expect(saved.pages["14"].file).toBe("page-14.jpg");
    expect(saved.pages["19"]).toBeUndefined();
  });
});

describe("the hidden mouse (best-effort)", () => {
  it("asks the quality check for mouseSpot (a string or null, required) and stores it in pages.json", async () => {
    const d = deps({
      client: makeClient({ qc: [{ pass: true, mouseSpot: "peeking out from behind the clay jar on the right" }] }),
    });
    const out = await draw({}, d);
    const schema = qcCalls()[0].output_config.format.schema;
    expect(schema.required).toContain("mouseSpot");
    expect(schema.properties.mouseSpot).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(out[14].mouseSpot).toBe("peeking out from behind the clay jar on the right");
    const saved = JSON.parse(readFileSync(join(paths.workDir, "pages.json"), "utf8"));
    expect(saved.pages["14"].mouseSpot).toBe("peeking out from behind the clay jar on the right");
  });

  it("a missing mouse (mouseSpot null) passes and is not redrawn", async () => {
    const d = deps({ client: makeClient({ qc: [{ pass: true, mouseSpot: null }] }) });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(1);
    expect(out[14]).toMatchObject({ pass: true, attempts: 1, needsHuman: false, mouseSpot: null });
  });

  it("a check that fails only for the mouse passes without a redraw; mouse problems are dropped from real ones", async () => {
    const d = deps({
      client: makeClient({
        qc: [{ pass: false, problems: ["There is no hidden mouse.", "Two mice are visible."], mouseSpot: null }],
      }),
    });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(1);
    expect(qcCalls()).toHaveLength(1);
    expect(out[14]).toMatchObject({ pass: true, attempts: 1, needsHuman: false, problems: [], mouseSpot: null });

    fetchCalls = [];
    claudeCalls = [];
    const d2 = deps({
      client: makeClient({
        qc: [
          { pass: false, problems: ["Ava has no glasses", "The mouse is missing"] },
          { pass: true, mouseSpot: "under the bench" },
        ],
      }),
    });
    const out2 = await draw({ redo: true }, d2);
    expect(fetchCalls).toHaveLength(2);
    expect(imagePrompts()[1]).toContain("Fix these problems from the last try: Ava has no glasses");
    expect(imagePrompts()[1]).not.toMatch(/mouse/i);
    expect(out2[14]).toMatchObject({ pass: true, attempts: 2, mouseSpot: "under the bench" });
  });

  it("a mouse on a face fails the check and is redrawn with that problem in the fix", async () => {
    const d = deps({
      client: makeClient({
        qc: [
          { pass: false, problems: ["The mouse sits over Noah's face."] },
          { pass: true, mouseSpot: "on the shelf" },
        ],
      }),
    });
    const out = await draw({}, d);
    expect(fetchCalls).toHaveLength(2);
    expect(imagePrompts()[1]).toContain("Fix these problems from the last try: The mouse sits over Noah's face.");
    expect(out[14]).toMatchObject({ pass: true, attempts: 2, mouseSpot: "on the shelf" });
  });

  it("a quality check that cannot run after a redraw leaves no hint from the earlier picture", async () => {
    const base = makeClient({ qc: [{ pass: false, problems: ["Ava has no glasses"], mouseSpot: "under the bench" }] });
    let qcSeen = 0;
    const client = {
      ...base,
      messages: {
        create: async (req: any) => {
          if (/check one picture/i.test(String(req.system)) && ++qcSeen === 2) throw new Error("qc service down");
          return base.messages.create(req);
        },
      },
    };
    const out = await draw({}, deps({ client }));
    expect(fetchCalls).toHaveLength(2);
    expect(out[14]).toMatchObject({ pass: false, needsHuman: true, mouseSpot: null });
    expect(out[14].problems[0]).toMatch(/^the quality check could not run/);
  });

  it("readQc: a too-long or unsafe hint becomes null; whitespace is tidied; a plain fail stays a fail", () => {
    expect(readQc({ pass: true, problems: [], mouseSpot: "x".repeat(161) }).mouseSpot).toBeNull();
    expect(readQc({ pass: true, problems: [], mouseSpot: "next to the dead tree" }).mouseSpot).toBeNull();
    expect(readQc({ pass: true, problems: [], mouseSpot: "  under the\n table " }).mouseSpot).toBe("under the table");
    expect(readQc({ pass: false, problems: [] })).toEqual({ pass: false, problems: [], mouseSpot: null });
    // a mouse on a face or a person breaks the picture rules: kept, so the picture fails and is redrawn
    expect(readQc({ pass: false, problems: ["a mouse sits on Ava's face"] })).toEqual({
      pass: false,
      problems: ["a mouse sits on Ava's face"],
      mouseSpot: null,
    });
    expect(readQc({ pass: false, problems: ["The mouse covers part of a person."] }).pass).toBe(false);
    // a problem that names another issue alongside the mouse is kept
    expect(readQc({ pass: false, problems: ["Ava has no glasses and the mouse is missing"] }).problems).toEqual([
      "Ava has no glasses and the mouse is missing",
    ]);
    // problems only about the mouse being missing, extra or where it is are dropped
    expect(
      readQc({
        pass: false,
        problems: ["There is no hidden mouse.", "Two mice are visible", "The mouse is too hard to find."],
      }),
    ).toEqual({ pass: true, problems: [], mouseSpot: null });
    expect(qcSchema(["a"]).required).toEqual(["pass", "peopleCount", "likeness", "problems", "mouseSpot", "lampstand"]);
  });
});

describe("pacing and format fallback guards", () => {
  it("waits on the pacer once per Claude call and once per image call across D-plan, D, E, F and G", async () => {
    let waits = 0;
    const d = deps({
      pacer: {
        wait: async () => {
          waits++;
        },
      },
    });
    const { plan } = await planMembers({ family, book: BOOK, paths, deps: d });
    const scenes = await writeScenes({ family, book: BOOK, plan: { 14: plan[14] }, descriptions, paths, deps: d });
    const pages = await drawPages({ family, book: BOOK, scenes, sheets: makeSheets(), descriptions, paths, deps: d });
    await drawColoring({ book: BOOK, pages, paths, deps: d });
    expect(claudeCalls).toHaveLength(3); // D-plan, D, F
    expect(fetchCalls).toHaveLength(2); // E, G
    expect(waits).toBe(claudeCalls.length + fetchCalls.length);
  });

  it("does not resend a refusal whose body mentions output_format", async () => {
    const body =
      '{"error":{"code":"content_policy_violation","message":"rejected: output_format jpeg request blocked by the safety system"}}';
    const out = await draw({}, deps({ fetchImpl: makeFetch([res(400, body)]) }));
    expect(fetchCalls).toHaveLength(1);
    expect(out[14]).toMatchObject({ needsHuman: true, refused: true, format: "jpeg" });
  });
});

describe("drawColoring", () => {
  const setup = async () => {
    const d = deps();
    const pages = await drawPages({
      family,
      book: BOOK,
      scenes: scenesFor({ 0: VALID_PLAN[0], 14: VALID_PLAN[14] }),
      sheets: makeSheets(),
      descriptions,
      paths,
      deps: d,
    });
    fetchCalls.length = 0;
    return { d, pages };
  };

  it("draws no coloring page for page 0, and uses only the page picture as the reference", async () => {
    const { d, pages } = await setup();
    const out = await drawColoring({ book: BOOK, pages, paths, deps: d });
    expect(Object.keys(out)).toEqual(["14"]);
    expect(out[14].file).toBe("coloring-14.jpg");
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.form.getAll("image")).toHaveLength(1);
    expect(fetchCalls[0]!.form.getAll("image[]")).toHaveLength(0);
    const sent = Buffer.from(await (fetchCalls[0]!.form.get("image") as File).arrayBuffer());
    expect(sent.equals(readFileSync(join(paths.imagesDir, "page-14.jpg")))).toBe(true);
    expect(String(fetchCalls[0]!.form.get("prompt"))).toContain("STYLE: OUTLINE-STYLE-X");
    expect(fetchCalls[0]!.form.get("quality")).toBe("medium");
    expect(existsSync(join(paths.coloringDir, "coloring-14.jpg"))).toBe(true);
  });

  it("reuses a coloring page while its picture is unchanged; a redrawn page picture redraws its coloring page", async () => {
    const { d, pages } = await setup();
    await drawColoring({ book: BOOK, pages, paths, deps: d });
    await drawColoring({ book: BOOK, pages, paths, deps: d });
    expect(fetchCalls).toHaveLength(1);
    // redraw page 14 from a changed sheet: new picture bytes, so the coloring page is drawn again
    fetchCalls.length = 0;
    const png2 = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("OTHER")]).toString("base64");
    const d2 = deps({ ledger: d.ledger, fetchImpl: makeFetch([res(200, { data: [{ b64_json: png2 }] }), okImage()]) });
    const pages2 = await drawPages({
      family,
      book: BOOK,
      scenes: scenesFor({ 14: VALID_PLAN[14] }),
      sheets: makeSheets("changed"),
      descriptions,
      paths,
      deps: d2,
    });
    expect(fetchCalls).toHaveLength(1);
    await drawColoring({ book: BOOK, pages: pages2, paths, deps: d2 });
    expect(fetchCalls).toHaveLength(2);
    expect(String(fetchCalls[1]!.form.get("prompt"))).toMatch(/line drawing/i);
  });

  it("does not re-send a refused coloring page", async () => {
    const { pages } = await setup();
    const d = deps({ fetchImpl: makeFetch([res(400, REFUSED)]) });
    const out = await drawColoring({ book: BOOK, pages, paths, deps: d });
    expect(out).toEqual({});
    await drawColoring({ book: BOOK, pages, paths, deps: d, redo: true });
    expect(fetchCalls).toHaveLength(1);
  });
});

describe("cost log", () => {
  it("names the steps D-plan, D, E, F and G with the page number", async () => {
    const d = deps();
    const { plan } = await planMembers({ family, book: BOOK, paths, deps: d });
    const scenes = await writeScenes({ family, book: BOOK, plan: { 14: plan[14] }, descriptions, paths, deps: d });
    const pages = await drawPages({ family, book: BOOK, scenes, sheets: makeSheets(), descriptions, paths, deps: d });
    await drawColoring({ book: BOOK, pages, paths, deps: d });
    const lines = ledgerLines();
    expect(lines.map((l) => [l.step, l.page])).toEqual(
      [
        ["D-plan", undefined],
        ["D", 14],
        ["E", 14],
        ["F", 14],
        ["G", 14],
      ].map(([s, p]) => [s, p]),
    );
    expect(lines.every((l) => l.script === "book-pages")).toBe(true);
  });
});

// ---------------------------------------------------------------- resume never re-sends a refused request or repeats paid work

/** A ledger that stops (spend cap) at the (n+1)th reservation. Reservations come in order: image, check, image, check ... */
function capAfter(n: number) {
  const real = createLedger({ dir: join(dir, "ledger"), capUsd: 100 });
  let count = 0;
  return {
    ...real,
    reserve: (x: number) => {
      if (++count > n) throw new SpendCapError("spend cap reached (test)");
      return real.reserve(x);
    },
  };
}
const savedPages = () => JSON.parse(readFileSync(join(paths.workDir, "pages.json"), "utf8")).pages;

describe("resume after a stop", () => {
  it("(d) a cap stop at a redraw's image reserve keeps the checked first picture; the resume makes one image call and one check", async () => {
    const failFirst = { qc: [{ pass: false, problems: ["Ava has no glasses"] }, { pass: true }] };
    await expect(draw({}, deps({ client: makeClient(failFirst), ledger: capAfter(2) }))).rejects.toBeInstanceOf(
      SpendCapError,
    );
    expect(fetchCalls).toHaveLength(1);
    expect(qcCalls()).toHaveLength(1);
    expect(savedPages()["14"]).toMatchObject({ inProgress: true, file: "page-14.jpg", checked: true, attempts: 1 });
    expect(savedPages()["14"].fileSha).toMatch(/^[0-9a-f]{64}$/);
    fetchCalls.length = 0;
    claudeCalls.length = 0;
    const out = await draw({}, deps({ client: makeClient({ qc: [{ pass: true }] }) }));
    expect(fetchCalls).toHaveLength(1);
    expect(qcCalls()).toHaveLength(1);
    expect(fetchCalls[0]!.form.get("quality")).toBe("medium");
    expect(imagePrompts()[0]).toContain("Fix these problems from the last try: Ava has no glasses");
    expect(out[14]).toMatchObject({ attempts: 2, pass: true, needsHuman: false });
    expect(out[14].inProgress).toBeUndefined();
    expect(savedPages()["14"].inProgress).toBeUndefined();
    // finished: a further run does nothing
    await draw({}, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(qcCalls()).toHaveLength(1);
  });

  it("(g) a cap stop at attempt 0's quality-check reserve: the resume checks the saved picture without redrawing it", async () => {
    await expect(draw({}, deps({ ledger: capAfter(1) }))).rejects.toBeInstanceOf(SpendCapError);
    expect(fetchCalls).toHaveLength(1);
    expect(qcCalls()).toHaveLength(0);
    expect(savedPages()["14"]).toMatchObject({ inProgress: true, file: "page-14.jpg", checked: false, attempts: 1 });
    fetchCalls.length = 0;
    const out = await draw({}, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(qcCalls()).toHaveLength(1);
    expect(out[14]).toMatchObject({ file: "page-14.jpg", attempts: 1, pass: true, needsHuman: false });
    expect(out[14].inProgress).toBeUndefined();
  });

  it("(g) a resumed check that fails continues with the redraws and ends flagged, never unchecked", async () => {
    await expect(draw({}, deps({ ledger: capAfter(1) }))).rejects.toBeInstanceOf(SpendCapError);
    fetchCalls.length = 0;
    const out = await draw({}, deps({ client: makeClient({ qc: [{ pass: false, problems: ["wrong"] }] }) }));
    expect(fetchCalls).toHaveLength(2);
    expect(qcCalls()).toHaveLength(3);
    expect(out[14]).toMatchObject({ attempts: 3, pass: false, needsHuman: true });
  });

  it("a changed saved picture or changed inputs is not resumed", async () => {
    await expect(draw({}, deps({ ledger: capAfter(1) }))).rejects.toBeInstanceOf(SpendCapError);
    writeFileSync(join(paths.imagesDir, "page-14.jpg"), "tampered");
    fetchCalls.length = 0;
    await draw({}, deps());
    expect(fetchCalls).toHaveLength(1);
  });

  it("reads a record without inProgress as final, and a dropped in-progress record keeps only refusedShas", async () => {
    await draw();
    const before = fetchCalls.length;
    await draw();
    expect(fetchCalls).toHaveLength(before);
    const f = join(paths.workDir, "pages.json");
    const st = JSON.parse(readFileSync(f, "utf8"));
    st.pages["14"] = { refusedShas: [] };
    writeFileSync(f, JSON.stringify(st));
    await draw();
    expect(fetchCalls).toHaveLength(before + 1);
  });
});

describe("declined requests are recorded", () => {
  it("(f) a declined member plan is sent once even when plan.json is deleted and redo is set", async () => {
    const d = deps({ client: makeClient({ refuse: { plan: true } }) });
    const r1 = await planMembers({ family, book: BOOK, paths, deps: d });
    expect(r1.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(1);
    expect(existsSync(join(paths.workDir, "refusals.json"))).toBe(true);
    rmSync(join(paths.workDir, "plan.json"));
    const r2 = await planMembers({ family, book: BOOK, paths, deps: d, redo: true });
    expect(r2.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(1);
    // a different family is a different request
    await planMembers({
      family: { ...family, people: family.people.slice(0, 2) },
      book: BOOK,
      paths,
      deps: d,
      redo: true,
    });
    expect(claudeCalls).toHaveLength(2);
  });

  it("(g) a declined plan re-ask is recorded and not sent again, even on redo with plan.json deleted", async () => {
    const bad = { pages: [0, 14, 19, 20].map((number) => ({ number, members: ["nobody"] })) };
    const inner = makeClient({ plan: [bad] });
    const client = {
      ...inner,
      messages: {
        create: async (req: any) =>
          /Problems with your earlier answer/.test(String(req.messages.at(-1).content))
            ? (claudeCalls.push(req),
              {
                stop_reason: "refusal",
                stop_details: { category: "test" },
                content: [],
                usage: { input_tokens: 100, output_tokens: 0 },
              })
            : inner.messages.create(req),
      },
    };
    const d = deps({ client });
    const r1 = await planMembers({ family, book: BOOK, paths, deps: d });
    expect(r1.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(2);
    expect(Object.keys(JSON.parse(readFileSync(join(paths.workDir, "refusals.json"), "utf8")).requests)).toHaveLength(
      1,
    );
    rmSync(join(paths.workDir, "plan.json"));
    const r2 = await planMembers({ family, book: BOOK, paths, deps: d, redo: true });
    expect(r2.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(3);
    expect(logs.some((l) => /re-ask before/.test(l))).toBe(true);
    const saved = JSON.parse(readFileSync(join(paths.workDir, "refusals.json"), "utf8")).requests;
    expect(Object.values(saved)).toEqual([{ step: "D-plan" }]);
    // the 3rd call is the first ask again: no feedback text
    expect(String(claudeCalls[2].messages.at(-1).content)).not.toMatch(/Problems with your earlier answer/);
    expect(String(claudeCalls[1].messages.at(-1).content)).toMatch(/Problems with your earlier answer/);
  });

  it("a refused re-ask is not re-sent when a later first answer has different problems", async () => {
    const bad1 = { pages: [0, 14, 19, 20].map((number) => ({ number, members: ["nobody"] })) };
    const bad2 = { pages: [0, 14, 19, 20].map((number) => ({ number, members: ["someone-else"] })) };
    const inner = makeClient({ plan: [bad1, bad2] });
    const client = {
      ...inner,
      messages: {
        create: async (req: any) =>
          /Problems with your earlier answer/.test(String(req.messages.at(-1).content))
            ? (claudeCalls.push(req),
              {
                stop_reason: "refusal",
                stop_details: { category: "test" },
                content: [],
                usage: { input_tokens: 100, output_tokens: 0 },
              })
            : inner.messages.create(req),
      },
    };
    const d = deps({ client });
    await planMembers({ family, book: BOOK, paths, deps: d });
    expect(claudeCalls).toHaveLength(2);
    rmSync(join(paths.workDir, "plan.json"));
    const r2 = await planMembers({ family, book: BOOK, paths, deps: d, redo: true });
    expect(r2.source).toBe("fallback");
    // only the first ask is sent again; the re-ask (different feedback) is not
    expect(claudeCalls).toHaveLength(3);
    expect(logs.some((l) => /re-ask before/.test(l))).toBe(true);
  });

  it("(h) a different family is a different re-ask request and is sent normally", async () => {
    const bad = { pages: [0, 14, 19, 20].map((number) => ({ number, members: ["nobody"] })) };
    const inner = makeClient({ plan: [bad] });
    const client = {
      ...inner,
      messages: {
        create: async (req: any) =>
          /Problems with your earlier answer/.test(String(req.messages.at(-1).content))
            ? (claudeCalls.push(req),
              {
                stop_reason: "refusal",
                stop_details: { category: "test" },
                content: [],
                usage: { input_tokens: 100, output_tokens: 0 },
              })
            : inner.messages.create(req),
      },
    };
    const d = deps({ client });
    await planMembers({ family, book: BOOK, paths, deps: d });
    expect(claudeCalls).toHaveLength(2);
    await planMembers({
      family: { ...family, people: family.people.slice(0, 2) },
      book: BOOK,
      paths,
      deps: d,
      redo: true,
    });
    expect(claudeCalls).toHaveLength(4);
  });

  it("(F14) a Phase 1b exact-text re-ask key alone stops the re-ask from being sent again", async () => {
    const bad = { pages: [0, 14, 19, 20].map((number) => ({ number, members: ["nobody"] })) };
    const first = deps({ client: makeClient({ plan: [bad] }) });
    await planMembers({ family, book: BOOK, paths, deps: first });
    expect(claudeCalls).toHaveLength(2);
    const reask = claudeCalls[1];
    expect(String(reask.messages.at(-1).content)).toMatch(/Problems with your earlier answer/);
    // the Phase 1b key: sha256(prompt.text + NUL + head + "\n\nProblems..." + feedback lines) = system + NUL + content
    const exact = createHash("sha256")
      .update(`${reask.system}\u0000${reask.messages.at(-1).content}`)
      .digest("hex");
    rmSync(join(paths.workDir, "plan.json"));
    writeFileSync(
      join(paths.workDir, "refusals.json"),
      JSON.stringify({ version: 1, requests: { [exact]: { step: "D-plan" } } }),
    );
    claudeCalls.length = 0;
    logs.length = 0;
    const r = await planMembers({
      family,
      book: BOOK,
      paths,
      deps: deps({ client: makeClient({ plan: [bad] }) }),
      redo: true,
    });
    expect(r.source).toBe("fallback");
    expect(claudeCalls).toHaveLength(1); // the first ask only; the re-ask is not sent
    expect(String(claudeCalls[0].messages.at(-1).content)).not.toMatch(/Problems with your earlier answer/);
    expect(logs.some((l) => /re-ask before/.test(l))).toBe(true);
  });

  it("(F25) a scene saved under an older page-scene prompt version is asked again; a matching one is reused", async () => {
    const d = deps();
    const run = () => writeScenes({ family, book: BOOK, plan: { 14: VALID_PLAN[14] }, descriptions, paths, deps: d });
    await run();
    expect(claudeCalls).toHaveLength(1);
    const file = join(paths.workDir, "scenes.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const current = saved.pages["14"].promptVersion;
    expect(typeof current).toBe("number");
    await run();
    expect(claudeCalls).toHaveLength(1); // same version: reused
    saved.pages["14"].promptVersion = current - 1;
    writeFileSync(file, JSON.stringify(saved));
    await run();
    expect(claudeCalls).toHaveLength(2); // older version: asked again
    expect(JSON.parse(readFileSync(file, "utf8")).pages["14"].promptVersion).toBe(current);
    await run();
    expect(claudeCalls).toHaveLength(2); // rewritten with the current version: reused again
  });

  it("the declined-scene error tells the family to change the page's members or their descriptions", async () => {
    const d = deps({ client: makeClient({ refuse: { scene: true } }) });
    const run = () => writeScenes({ family, book: BOOK, plan: { 14: VALID_PLAN[14] }, descriptions, paths, deps: d });
    await expect(run()).rejects.toThrow();
    const err = await run().catch((e: Error) => String(e.message));
    expect(err).toMatch(/members or their descriptions/);
    expect(err).not.toMatch(/redo/);
  });
});

// ---------------------------------------------------------------- the seven-branch lampstand check (menorah-share-progress)

// @ts-expect-error plain .mjs script, no type declarations
const lib = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;
const loadPrompt = (name: string) => lib.loadPrompt(name, LEGACY_HANUKKAH_PROFILE);

describe("the Temple lampstand check", () => {
  const LAMP_PAGE = {
    number: 17,
    title: "The Temple",
    text: "words 17",
    image: { prompt: "The golden lampstand glows with seven small flames.", cast: ["temple", "lampstand", "family"] },
    coloring: { prompt: "c17" },
  };
  const LBOOK = { ...BOOK, pages: [...BOOK.pages, LAMP_PAGE] };
  const lamp = (present: boolean, branches: number | null) => ({ present, branches });

  type Q = Record<number, any[]>;
  // A Claude fake that answers the picture check (lampstand per page, queue per page; always pass:true unless qcExtra says) and the coloring lampstand check.
  function lampClient(qcLamp: Q, check: any[] = [lamp(true, 7)], qcExtra: Record<number, any> = {}) {
    const next = (q: any[]) => (q.length > 1 ? q.shift() : q[0]);
    const qcQ: Q = Object.fromEntries(Object.entries(qcLamp).map(([k, v]) => [k, [...v]]));
    const chk = [...check];
    return {
      apiKey: KEY_C,
      messages: {
        create: async (req: any) => {
          claudeCalls.push(req);
          let payload: any;
          if (/count the branches of the Temple lampstand/i.test(String(req.system))) payload = next(chk);
          else {
            const head = JSON.parse(req.messages[0].content[0].text);
            const n = head.page.number;
            payload = {
              pass: true,
              peopleCount: 2,
              likeness: Object.fromEntries(head.members.map((m: any) => [m.id, 4])),
              problems: [],
              mouseSpot: null,
              ...(qcExtra[n] ?? {}),
              lampstand: qcQ[n] ? next(qcQ[n]) : lamp(false, null),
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
  const drawL = (d: any, nums: number[] = [14, 17], extra: Record<string, unknown> = {}) =>
    drawPages({
      family,
      book: LBOOK,
      scenes: scenesFor(Object.fromEntries(nums.map((n) => [n, ["ima", "ava"]]))),
      sheets: makeSheets(),
      descriptions,
      paths,
      deps: d,
      ...extra,
    });
  const checkCalls = () =>
    claudeCalls.filter((c) => /count the branches of the Temple lampstand/i.test(String(c.system)));
  const gSteps = () =>
    ledgerLines()
      .map((l) => l.step as string)
      .filter((s) => /G-check/.test(s));

  it("qcSchema requires the lampstand object with present and branches", () => {
    const s = qcSchema(["ima", "ava"]);
    expect(s.required).toContain("lampstand");
    expect(s.properties.lampstand.required).toEqual(["present", "branches"]);
  });

  const NO_LAMP = { ...LEGACY_HANUKKAH_PROFILE, lampstand: false };

  it("qcSchema of a book without the lampstand neither requires nor describes it", () => {
    const off = mod.qcSchema(["ima"], NO_LAMP);
    expect(off.required).toEqual(["pass", "peopleCount", "likeness", "problems", "mouseSpot"]);
    expect(off.properties).not.toHaveProperty("lampstand");
  });

  it("a book without the lampstand adds no lampstand problem on a page whose scene names one", async () => {
    expect(mod.qcSchema(["ima"], LEGACY_HANUKKAH_PROFILE).required).toContain("lampstand"); // precondition: the switch
    const d = deps({ client: lampClient({ 17: [lamp(true, 9)] }) });
    const out = await drawL(d, [17], { profile: NO_LAMP });
    expect(fetchCalls).toHaveLength(1);
    expect(out[17]).toMatchObject({ pass: true, attempts: 1 });
    expect(out[17].problems).toEqual([]);
  });

  it("a book without the lampstand makes no lampstand check of its coloring pages", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }) });
    const pages = await drawL(d, [17]);
    expect(pages[17].lampstand).toMatchObject({ present: true }); // precondition: the page would be checked
    claudeCalls.length = 0;
    const col = await drawColoring({ book: LBOOK, pages, paths, deps: d, profile: NO_LAMP });
    expect(col[17].file).toBeTruthy();
    expect(checkCalls()).toHaveLength(0);
    expect(gSteps()).toHaveLength(0);
  });

  it("a quality check that says pass with nine branches on a lampstand page redraws with the problem in the prompt, then needs a person", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 9)] }) });
    const out = await drawL(d);
    expect(out[14]).toMatchObject({ pass: true, needsHuman: false, attempts: 1 }); // no lampstand expected on a cave page
    expect(out[17]).toMatchObject({ pass: false, needsHuman: true, attempts: 3 });
    expect(out[17].problems.join(" ")).toMatch(/has 9 branches/);
    const redraws = imagePrompts().filter((p) => /SCENE 17/.test(p));
    expect(redraws.length).toBe(3);
    expect(redraws[0]).not.toMatch(/Fix these problems/);
    expect(redraws[1]).toMatch(/Fix these problems from the last try: .*exactly seven branches/);
    expect(redraws[2]).toMatch(/exactly seven branches/);
    expect(out[17].lampstand).toEqual({ present: true, branches: 9 });
  });

  it("a lampstand missing from a page that names it is redrawn once and then passes with seven", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(false, null), lamp(true, 7)] }) });
    const out = await drawL(d, [17]);
    expect(out[17]).toMatchObject({ pass: true, needsHuman: false, attempts: 2, problems: [] });
    expect(imagePrompts()[1]).toMatch(/seven-branched lampstand named in the scene is missing/);
  });

  it("a lampstand that cannot be counted fails only where the page names one", async () => {
    const d = deps({
      client: lampClient({
        17: [{ present: true, branches: null }, lamp(true, 7)],
        14: [{ present: true, branches: null }],
      }),
    });
    const out = await drawL(d);
    expect(out[14]).toMatchObject({ pass: true, attempts: 1 });
    expect(out[17]).toMatchObject({ pass: true, attempts: 2 });
    expect(imagePrompts().some((p) => /could not be counted/.test(p))).toBe(true);
  });

  it("a wrong lampstand that shows on a page that does not name one still fails the picture", async () => {
    const d = deps({ client: lampClient({ 14: [lamp(true, 5), lamp(true, 7)] }) });
    const out = await drawL(d, [14]);
    expect(out[14]).toMatchObject({ pass: true, attempts: 2 });
    expect(imagePrompts()[1]).toMatch(/has 5 branches/);
  });

  it("a mouse-only problem still passes with a correct lampstand: no redraw", async () => {
    const d = deps({
      client: lampClient({ 17: [lamp(true, 7)] }, [lamp(true, 7)], {
        17: { pass: false, problems: ["There is no hidden mouse."] },
      }),
    });
    const out = await drawL(d, [17]);
    expect(fetchCalls).toHaveLength(1);
    expect(out[17]).toMatchObject({ pass: true, needsHuman: false, attempts: 1, problems: [] });
  });

  it("a mouse-only problem does not hide a wrong lampstand: the page is redrawn for the lampstand alone", async () => {
    const d = deps({
      client: lampClient({ 17: [lamp(true, 9), lamp(true, 7)] }, [lamp(true, 7)], {
        17: { pass: false, problems: ["The mouse is missing"] },
      }),
    });
    const out = await drawL(d, [17]);
    expect(fetchCalls).toHaveLength(2);
    expect(imagePrompts()[1]).toMatch(/exactly seven branches/);
    expect(imagePrompts()[1]).not.toMatch(/mouse/i);
    expect(out[17]).toMatchObject({ pass: true, attempts: 2 });
  });

  it("coloring: a check that passes is counted once as G-check, recorded, and not asked again on a resumed run", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }) });
    const pages = await drawL(d, [14, 17]);
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    const col = await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(Object.keys(col).sort()).toEqual(["14", "17"]);
    expect(checkCalls()).toHaveLength(1); // only the lampstand page; the cave page names none
    expect(fetchCalls).toHaveLength(2);
    expect(gSteps()).toHaveLength(1);
    expect(col[17].needsHuman).toBeUndefined();
    const saved = JSON.parse(readFileSync(join(paths.workDir, "coloring.json"), "utf8"));
    expect(saved.pages["17"]).toMatchObject({ lampstandChecked: true });
    expect(saved.pages["17"].lampstandPending).toBeUndefined();
    expect(saved.pages["14"].lampstandChecked).toBeUndefined();
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it("coloring: a wrong count is redrawn once with the problem as the fix note; still wrong marks the page for a person, and a re-run does not check it again", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }, [lamp(true, 6)]) });
    const pages = await drawL(d, [17]);
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    const col = await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(checkCalls()).toHaveLength(2); // before and after the one redraw
    expect(fetchCalls).toHaveLength(2); // the first drawing and exactly one redraw
    expect(String(fetchCalls[1]!.form.get("prompt"))).toMatch(
      /Fix these problems from the last try: .*has 6 branches.*exactly seven branches/,
    );
    expect(col[17]).toMatchObject({ needsHuman: true });
    expect(col[17].problems[0]).toMatch(/6 branches/);
    const saved = JSON.parse(readFileSync(join(paths.workDir, "coloring.json"), "utf8"));
    expect(saved.pages["17"]).toMatchObject({ lampstandChecked: true, needsHuman: true });
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    const again = await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(again[17]).toMatchObject({ needsHuman: true });
    expect(again[17].problems[0]).toMatch(/6 branches/);
  });

  it("coloring: a wrong count that the one redraw fixes ends clean", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }, [lamp(true, 5), lamp(true, 7)]) });
    const pages = await drawL(d, [17]);
    const col = await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(col[17].needsHuman).toBeUndefined();
    expect(col[17].file).toBe("coloring-17.jpg");
    expect(existsSync(join(paths.coloringDir, "coloring-17.jpg"))).toBe(true);
  });

  it("coloring: kept pages from an older order (no lampstand fields) are never checked and never redrawn", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }, [lamp(true, 3)]) });
    const pages = await drawL(d, [14, 17]);
    await drawColoring({ book: LBOOK, pages, paths, deps: d });
    const file = join(paths.workDir, "coloring.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    for (const k of Object.keys(st.pages))
      st.pages[k] = { file: st.pages[k].file, format: st.pages[k].format, pictureSha: st.pages[k].pictureSha };
    writeFileSync(file, JSON.stringify(st));
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    const col = await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(claudeCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(col[17]).toEqual({ file: "coloring-17.jpg", format: expect.any(String) });
  });

  it("coloring: a record a stopped run left pending is checked on resume", async () => {
    const d = deps({ client: lampClient({ 17: [lamp(true, 7)] }, [lamp(true, 7)]) });
    const pages = await drawL(d, [17]);
    await drawColoring({ book: LBOOK, pages, paths, deps: d });
    const file = join(paths.workDir, "coloring.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    delete st.pages["17"].lampstandChecked;
    st.pages["17"].lampstandPending = true;
    writeFileSync(file, JSON.stringify(st));
    claudeCalls.length = 0;
    fetchCalls.length = 0;
    await drawColoring({ book: LBOOK, pages, paths, deps: d });
    expect(checkCalls()).toHaveLength(1);
    expect(fetchCalls).toHaveLength(0); // checked, not redrawn
    expect(JSON.parse(readFileSync(file, "utf8")).pages["17"]).toMatchObject({ lampstandChecked: true });
  });

  it("an existing order whose scenes were saved at page-scene version 6 is not re-asked and its pictures are not redrawn", async () => {
    expect(loadPrompt("page-scene").version).toBe(6); // precondition: the wording change did not bump the version
    const d = deps(); // the default fake answers scenes and checks; page 17 counts seven branches
    const run = () =>
      writeScenes({ family, book: LBOOK, plan: { 17: ["ima", "ava", "noah"] }, descriptions, paths, deps: d });
    await run();
    const file = join(paths.workDir, "scenes.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.pages["17"].promptVersion).toBe(6);
    const scenes = (await run()) as any;
    const sceneAsks = () => claudeCalls.filter((c) => /adapt one page/i.test(String(c.system))).length;
    const asked = sceneAsks();
    expect(asked).toBe(1);
    const pages = await drawPages({ family, book: LBOOK, scenes, sheets: makeSheets(), descriptions, paths, deps: d });
    const drawn = fetchCalls.length;
    await run();
    expect(sceneAsks()).toBe(asked);
    await drawPages({ family, book: LBOOK, scenes, sheets: makeSheets(), descriptions, paths, deps: d });
    expect(fetchCalls.length).toBe(drawn);
    expect(pages[17].file).toBeTruthy();
  });
});
