import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/engine/pictures.mjs")) as Loose;
// @ts-expect-error plain .mjs script, no type declarations
const setupMod = (await import("../../scripts/engine/setup.mjs")) as Loose;
// @ts-expect-error plain .mjs script, no type declarations
const lib = (await import("../../scripts/family/lib.mjs")) as Loose;
// @ts-expect-error plain .mjs script, no type declarations
const utils = (await import("../../scripts/book-utils.mjs")) as Loose;
const { drawSheets, drawPictures, drawColoring } = mod;
const { createLedger } = lib;
const { textHash } = utils;
const RISKY = utils.RISKY_WORDS as RegExp[];

// biome-ignore lint/suspicious/noExplicitAny: test objects are loosely shaped project fragments
type Loose = Record<string, any>;
const B64_KEY = "b64_json"; // wire names of the image and Messages APIs
const STOP_KEY = "stop_reason";
const REFUSED = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const config = {
  claude: { apiKey: "claude-key-123456", resource: "r", deployment: "claude-test" },
  image: {
    apiKey: "image-key-123456",
    endpoint: "https://img.example.test",
    deployment: "img-dep",
    apiVersion: "2024-02-01",
    auth: "bearer",
  },
  rpm: 600,
};

type FetchCall = { op: string; prompt: string; refs: number; url: string; model: string | null };
let dir: string;
let fetchCalls: FetchCall[];
let claudeCalls: { text: string }[];
let waits: number;
let counter: number;
let imageHook: (call: FetchCall) => { status: number; body: unknown } | null;
let checkAnswers: Record<string, unknown>[];
let bigImages: boolean;

async function png(n: number): Promise<Buffer> {
  if (bigImages)
    return sharp({
      create: {
        width: 1024,
        height: 1536,
        channels: 3,
        background: { r: 120, g: 120, b: 120 },
        noise: { type: "gaussian", mean: 128, sigma: 70 },
      },
    })
      .png()
      .toBuffer();
  return sharp({ create: { width: 16, height: 24, channels: 3, background: { r: n % 250, g: (n * 7) % 250, b: 90 } } })
    .png()
    .toBuffer();
}

const fetchImpl = async (url: string, init: { body: string | FormData }) => {
  const op = url.includes("/edits") ? "edits" : "generations";
  let prompt: string;
  let refs = 0;
  let model: string | null = null;
  if (typeof init.body === "string") prompt = JSON.parse(init.body).prompt;
  else {
    prompt = String(init.body.get("prompt"));
    refs = init.body.getAll("image").length + init.body.getAll("image[]").length;
    model = init.body.get("model") === null ? null : String(init.body.get("model"));
  }
  const call = { op, prompt, refs, url, model };
  fetchCalls.push(call);
  const over = imageHook(call);
  const status = over?.status ?? 200;
  const body = over ? over.body : { data: [{ [B64_KEY]: (await png(++counter)).toString("base64") }] };
  return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
};

const GOOD = { peopleCount: 9, writing: false, lampstand: { present: false, branches: null }, problems: [] };
const client = {
  apiKey: "claude-key-123456",
  messages: {
    create: async (args: { messages: { content: { type: string; text?: string }[] }[] }) => {
      claudeCalls.push({ text: String(args.messages[0]?.content[0]?.text) });
      const answer = checkAnswers.shift() ?? GOOD;
      return { [STOP_KEY]: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: {} };
    },
  },
};

const pacer = {
  wait: async () => {
    waits++;
  },
};

function deps(capUsd = 100, extra: Record<string, unknown> = {}) {
  const items: unknown[] = [];
  return {
    config,
    client,
    fetchImpl,
    pacer,
    ledger: createLedger({ dir: join(dir, "draft"), capUsd }),
    onItem: (c: unknown) => items.push(c),
    items,
    ...extra,
  };
}

const page = (number: number, extra: Record<string, unknown> = {}) => {
  const p: Loose = {
    number,
    title: `Page ${number}`,
    text: [`Words of page ${number}.`],
    scene: { prompt: `A quiet scene ${number}.`, alt: "alt", cast: [], forText: "x" },
    image: null,
    coloring: null,
    ...extra,
  };
  return p;
};
const project = (pages: Loose[], cast: Loose[] = []) => ({
  style: { imageStyle: "WATERCOLOR-X", coloringStyle: "LINE-Y", promptRules: ["RULE-Z"] },
  cast,
  pages,
});
const member = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  description: `desc of ${id}`,
  main: true,
  sheet: null,
  sheetApproved: false,
  previousSheet: null,
  ...extra,
});

/** Merge a result's changes into a copy of the project, as the activity does. */
function merge(p: Loose, changes: Record<string, Loose[]>) {
  const next = structuredClone(p);
  for (const c of changes.cast ?? [])
    Object.assign(
      next.cast.find((m: Loose) => m.id === c.id),
      c,
    );
  for (const c of changes.pages ?? []) {
    const { number, ...rest } = c;
    Object.assign(
      next.pages.find((q: Loose) => q.number === number),
      rest,
    );
  }
  return next;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "engine-pictures-"));
  fetchCalls = [];
  claudeCalls = [];
  waits = 0;
  counter = 0;
  imageHook = () => null;
  checkAnswers = [];
  bigImages = false;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("drawSheets", () => {
  it("draws only the missing sheets, names them by content hash, and never leaves a temp file", async () => {
    const sheet = (await drawSheets({ project: project([], [member("a")]), dir }, deps())).changes.cast[0];
    expect(fetchCalls).toHaveLength(1);
    expect(sheet.sheet).toMatch(/^a-[0-9a-f]{8}\.png$/);
    const p = project([], [member("a", { sheet: sheet.sheet }), member("b")]);
    fetchCalls = [];
    const res = await drawSheets({ project: p, dir }, deps());
    expect(fetchCalls).toHaveLength(1); // b only: a's sheet is on disk
    expect(res.changes.cast.map((c: Loose) => c.id)).toEqual(["b"]);
    expect(res.changes.cast[0]).toMatchObject({ sheetApproved: false, previousSheet: null });
    expect(readdirSync(join(dir, "draft", "sheets")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("redo of a named member keeps the replaced sheet as previousSheet; redo without names draws nothing", async () => {
    const first = (await drawSheets({ project: project([], [member("a")]), dir }, deps())).changes.cast[0];
    const p = project([], [member("a", { sheet: first.sheet, sheetApproved: true })]);
    fetchCalls = [];
    const none = await drawSheets({ project: p, dir, redo: true }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(none.changes).toEqual({});
    const res = await drawSheets({ project: p, dir, cast: ["a"], redo: true, note: "make her taller" }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.prompt).toContain("NOTE: make her taller");
    expect(res.changes.cast[0].previousSheet).toBe(first.sheet);
    expect(res.changes.cast[0].sheet).not.toBe(first.sheet);
    expect(res.changes.cast[0].sheetApproved).toBe(false);
  });

  it("reports a refused member and goes on with the others", async () => {
    imageHook = (c) => (c.prompt.includes("desc of a") ? { status: 400, body: REFUSED } : null);
    const res = await drawSheets({ project: project([], [member("a"), member("b")]), dir }, deps());
    expect(res.refused).toMatchObject([{ castId: "a", outcome: "refused" }]);
    expect(res.changes.cast.map((c: Loose) => c.id)).toEqual(["b"]);
  });
});

describe("drawPictures", () => {
  it("draws missing pictures only, writes master and reader copy, and a second run makes zero calls", async () => {
    const p0 = project([page(0), page(1)]);
    const d = deps();
    const res = await drawPictures({ project: p0, dir }, d);
    expect(res.status).toBe("done");
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls.every((c) => c.op === "generations")).toBe(true); // no cast: plain generation
    expect(fetchCalls[0]?.prompt).toContain("STYLE: WATERCOLOR-X");
    expect(fetchCalls[0]?.prompt).toContain("RULE-Z");
    const img = res.changes.pages[0].image;
    expect(img.file).toMatch(/^p00-[0-9a-f]{8}\.jpg$/);
    expect(img.accepted).toBe(false);
    expect(img.forText).toBe(textHash(p0.pages[0]));
    expect(existsSync(join(dir, "draft", "art", "images", img.file.replace(".jpg", ".png")))).toBe(true);
    expect(existsSync(join(dir, "draft", "images", img.file))).toBe(true);
    expect(d.items).toHaveLength(2); // each item reported as soon as it is saved

    // second run over the finished folder
    const done = merge(p0, res.changes);
    const sheets = await drawSheets({ project: done, dir }, deps());
    const again = await drawPictures({ project: done, dir }, deps());
    const col = await drawColoring({ project: done, dir }, deps());
    expect(fetchCalls).toHaveLength(2);
    expect(claudeCalls).toHaveLength(2); // the two checks of the first run only
    expect([sheets.changes, again.changes, col.changes]).toEqual([{}, {}, {}]);
  });

  it("redraws a stale picture (words changed) and records the old file as previous", async () => {
    const p0 = project([page(1)]);
    const first = await drawPictures({ project: p0, dir }, deps());
    const done = merge(p0, first.changes);
    done.pages[0].text = ["New words."];
    fetchCalls = [];
    const res = await drawPictures({ project: done, dir }, deps());
    expect(fetchCalls).toHaveLength(1);
    const img = res.changes.pages[0].image;
    expect(img.previous).toBe(first.changes.pages[0].image.file);
    expect(img.file).not.toBe(img.previous);
    expect(img.forText).toBe(textHash(done.pages[0]));
  });

  it("redo of a named page draws it again with previous; an unnamed redo draws nothing; the note follows the prompt", async () => {
    const p0 = project([page(1), page(2)]);
    const first = await drawPictures({ project: p0, dir }, deps());
    const done = merge(p0, first.changes);
    done.pages[0].image.accepted = true;
    fetchCalls = [];
    expect((await drawPictures({ project: done, dir, redo: true }, deps())).changes).toEqual({});
    const res = await drawPictures({ project: done, dir, pages: [1], redo: true, note: "more light" }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.prompt.endsWith("NOTE: more light")).toBe(true);
    expect(res.changes.pages).toHaveLength(1);
    expect(res.changes.pages[0].image).toMatchObject({
      previous: first.changes.pages[0].image.file,
      accepted: false,
    });
  });

  it("refuses a risky scene before any call, but a note is added only after that check", async () => {
    const bad = project([page(1, { scene: { prompt: "A soldier will kill.", alt: "", cast: [], forText: "x" } })]);
    const res = await drawPictures({ project: bad, dir }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(res.refused).toMatchObject([{ page: 1, outcome: "refused" }]);
    const ok = await drawPictures({ project: project([page(1)]), dir, note: "warm colors" }, deps());
    expect(ok.refused).toEqual([]);
    expect(fetchCalls[0]?.prompt).toContain("NOTE: warm colors");
  });

  it("leaves a whole rule that holds a risky word out of the picture prompt, and keeps the others", async () => {
    const rules = [
      "Keep it gentle for children. Never show anyone hurt.",
      "Never show blood or killing. Also weapons pointed at people.",
      "Show mud-brick houses.",
    ];
    const p = project([page(1)]);
    p.style.promptRules = rules;
    const res = await drawPictures({ project: p, dir }, deps());
    expect(res.refused).toEqual([]);
    expect(res.changes.pages).toHaveLength(1);
    const prompt = fetchCalls[0]?.prompt ?? "";
    expect(prompt).toContain("Keep it gentle for children. Never show anyone hurt.");
    expect(prompt).toContain("Show mud-brick houses.");
    // not one sentence of the risky rule: "Also weapons pointed at people." depends on the one before it
    expect(prompt).not.toMatch(/blood|killing|weapons pointed/i);
    // the scene writer still gets the whole rule: the stored rules are unchanged
    expect(p.style.promptRules).toEqual(rules);
  });

  it("the engine's own safety rules keep their gentle rules in the prompt, and the words rule is its own rule", async () => {
    expect(setupMod.SAFETY_RULES.filter((r: string) => /\bkill/i.test(r))).toEqual([
      "Never use the words kill, blood, dead, attack, stab or torture.",
    ]);
    const p = project([page(1)]);
    p.style.promptRules = setupMod.SAFETY_RULES;
    const res = await drawPictures({ project: p, dir }, deps());
    expect(res.refused).toEqual([]);
    expect(fetchCalls[0]?.prompt).toContain("Keep it gentle for children.");
    expect(fetchCalls[0]?.prompt).toContain("Never show God");
  });

  it("keeps the Hanukkah rules in the prompt except their own words sentence, and no risky word reaches the model", async () => {
    const fixture = JSON.parse(readFileSync("tests/fixtures/books/hanukkah/book.json", "utf8"));
    const p = project([page(1)]);
    p.style.promptRules = fixture.promptRules;
    const res = await drawPictures({ project: p, dir }, deps());
    expect(res.refused).toEqual([]);
    const prompt = fetchCalls[0]?.prompt ?? "";
    expect(prompt).toContain("Never show anyone hurt");
    expect(prompt).not.toContain("Never use the words");
    expect(RISKY.some((w: RegExp) => w.test(prompt))).toBe(false);
  });

  it("imageRules drops only the rules with a risky word", () => {
    expect(mod.imageRules(["Be kind.", "Do not stab anyone! Stay calm.", "Never attack.", " Plain rule. "])).toEqual([
      "Be kind.",
      "Plain rule.",
    ]);
    expect(mod.imageRules(undefined)).toEqual([]);
  });

  it("still refuses a risky scene, style or cast description, as the rules are the only part that is trimmed", async () => {
    const p = project([page(1)], [member("a", { description: "a dead tree" })]);
    if (p.pages[0]?.scene) p.pages[0].scene.cast = ["a"];
    const res = await drawPictures({ project: p, dir }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(res.refused).toMatchObject([{ page: 1, outcome: "refused" }]);
    const styled = project([page(1)]);
    styled.style.imageStyle = "A style of blood red";
    expect((await drawPictures({ project: styled, dir }, deps())).refused).toMatchObject([{ page: 1 }]);
    const sheets = project([], [member("b", { description: "He will kill." })]);
    expect((await drawSheets({ project: sheets, dir }, deps())).refused).toMatchObject([{ castId: "b" }]);
  });

  it("uses only the approved sheets of the page's cast as reference images", async () => {
    const sheets = await drawSheets({ project: project([], [member("a"), member("b"), member("c")]), dir }, deps());
    const byId = Object.fromEntries(sheets.changes.cast.map((c: Loose) => [c.id, c.sheet]));
    const cast = [
      member("a", { sheet: byId.a, sheetApproved: true }),
      member("b", { sheet: byId.b, sheetApproved: false }),
      member("c", { sheet: byId.c, sheetApproved: true }),
    ];
    const p = project(
      [
        page(1, { scene: { prompt: "Two friends.", alt: "", cast: ["a", "b"], forText: "x" } }),
        page(2, { scene: { prompt: "Nobody here.", alt: "", cast: [], forText: "x" } }),
      ],
      cast,
    );
    fetchCalls = [];
    await drawPictures({ project: p, dir }, deps());
    expect(fetchCalls[0]).toMatchObject({ op: "edits", refs: 1 }); // a only: b is not approved, c is not on the page
    expect(fetchCalls[0]?.prompt).toContain("a: desc of a");
    expect(fetchCalls[1]).toMatchObject({ op: "generations", refs: 0 });
    // Edits go to the v1 route with the deployment named in the form; generations stay on the deployments route.
    expect(fetchCalls[0]).toMatchObject({ url: "https://img.example.test/openai/v1/images/edits", model: "img-dep" });
    expect(fetchCalls[1]?.url).toContain("/openai/deployments/img-dep/images/generations");
  });

  it("goes on after one refused page and reports it by number", async () => {
    imageHook = (c) => (c.prompt.includes("scene 2.") ? { status: 400, body: REFUSED } : null);
    const res = await drawPictures({ project: project([page(1), page(2), page(3)]), dir }, deps());
    expect(res.status).toBe("done");
    expect(res.refused).toMatchObject([{ page: 2, outcome: "refused" }]);
    expect(res.changes.pages.map((c: Loose) => c.number)).toEqual([1, 3]);
  });

  it("stops at the spend cap, keeping the pictures made before it", async () => {
    const d = deps(0.1); // one picture (0.063) fits; its check (estimated about 0.08) does not
    const res = await drawPictures({ project: project([page(1), page(2), page(3)]), dir }, d);
    expect(res.status).toBe("stopped: spend cap");
    expect(res.changes.pages.map((c: Loose) => c.number)).toEqual([1]);
    expect(res.warnings[0].page).toBe(1);
    expect(fetchCalls).toHaveLength(1); // no call after the cap
    expect(existsSync(join(dir, "draft", "images", res.changes.pages[0].image.file))).toBe(true);
    expect(res.spentUsd).toBeGreaterThan(0.06);
  });

  it("stops before the first call when the cap is already spent", async () => {
    const d = deps(0.01);
    const res = await drawPictures({ project: project([page(1)]), dir }, d);
    expect(res.status).toBe("stopped: spend cap");
    expect(fetchCalls).toHaveLength(0);
    expect(res.changes).toEqual({});
  });

  it("redraws once after a failed check and keeps the second picture", async () => {
    checkAnswers = [{ ...GOOD, writing: true }]; // first check fails, second passes
    const res = await drawPictures({ project: project([page(1)]), dir }, deps());
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1]?.prompt).toContain("FIX:");
    expect(fetchCalls[1]?.prompt).toContain("writing");
    expect(claudeCalls).toHaveLength(2);
    expect(res.warnings).toEqual([]);
    expect(res.changes.pages).toHaveLength(2); // the first picture, then the kept redraw
  });

  it("keeps the picture with a warning when the redraw also fails the check", async () => {
    checkAnswers = [
      { ...GOOD, peopleCount: 1 },
      { ...GOOD, peopleCount: 1 },
    ];
    const p = project([page(1, { scene: { prompt: "Friends.", alt: "", cast: ["a", "b"], forText: "x" } })]);
    p.cast = [member("a"), member("b")];
    const res = await drawPictures({ project: p, dir }, deps());
    expect(fetchCalls).toHaveLength(2); // one redraw only
    expect(claudeCalls).toHaveLength(2);
    expect(res.changes.pages).toHaveLength(2); // the first picture, then the kept redraw
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0].message).toMatch(/1 people; the scene names 2/);
  });

  it("applies the lampstand rule only where the scene names a lampstand", async () => {
    const six = { present: true, branches: 6 };
    checkAnswers = [{ ...GOOD, lampstand: six }];
    const opted = { checks: { lampstand: true } };
    const plain = await drawPictures({ project: { ...project([page(1)]), ...opted }, dir }, deps());
    expect(fetchCalls).toHaveLength(1); // a lampstand in a scene that names none is no problem
    expect(plain.warnings).toEqual([]);
    fetchCalls = [];
    checkAnswers = [
      { ...GOOD, lampstand: six },
      { ...GOOD, lampstand: { present: true, branches: 7 } },
    ];
    const lamp = project([
      page(2, { scene: { prompt: "The Temple lampstand burns.", alt: "", cast: [], forText: "x" } }),
    ]);
    const res = await drawPictures({ project: { ...lamp, ...opted }, dir }, deps());
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1]?.prompt).toContain("6 branches");
    expect(res.warnings).toEqual([]);
  });

  it.each([
    ["no checks", {}],
    ["checks.lampstand false", { checks: { lampstand: false } }],
  ])("ignores the lampstand answer for a book with %s", async (_name, optOut) => {
    checkAnswers = [{ ...GOOD, lampstand: { present: true, branches: 6 } }];
    const lamp = project([
      page(2, { scene: { prompt: "The Temple lampstand burns.", alt: "", cast: [], forText: "x" } }),
    ]);
    const res = await drawPictures({ project: { ...lamp, ...optOut }, dir }, deps());
    expect(claudeCalls).toHaveLength(1);
    expect(fetchCalls).toHaveLength(1);
    expect(res.warnings).toEqual([]);
  });

  it("saves the first picture before its check, so a throwing check or redraw loses nothing", async () => {
    const p0 = project([page(1)]);
    const broken = deps(100, {
      client: {
        apiKey: "claude-key-123456",
        messages: {
          create: async () => {
            throw new Error("check exploded");
          },
        },
      },
    });
    const res = await drawPictures({ project: p0, dir }, broken);
    expect(res.changes.pages).toHaveLength(1);
    expect(res.warnings[0]?.message).toMatch(/check could not run/);
    expect(broken.items).toHaveLength(1);
    // a redraw that throws: the second change cannot be stored, the first already was
    const first = res.changes.pages[0];
    const saved: unknown[] = [];
    checkAnswers = [{ ...GOOD, writing: true }];
    await expect(
      drawPictures(
        { project: project([page(2)]), dir },
        deps(100, {
          onItem: (c: unknown) => {
            saved.push(c);
            if (saved.length === 2) throw new Error("store failed");
          },
        }),
      ),
    ).rejects.toThrow("store failed");
    expect(saved).toHaveLength(2);
    // rerun after the first picture was merged: no new image call
    fetchCalls = [];
    const rerun = await drawPictures({ project: merge(p0, { pages: [first] }), dir }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(rerun.changes).toEqual({});
  });

  it("keeps the real previous after a redo whose first try failed the check", async () => {
    const p0 = project([page(1)]);
    const first = await drawPictures({ project: p0, dir }, deps());
    const old = first.changes.pages[0].image.file;
    const done = merge(p0, first.changes);
    checkAnswers = [{ ...GOOD, writing: true }];
    const res = await drawPictures({ project: done, dir, pages: [1], redo: true }, deps());
    expect(res.changes.pages).toHaveLength(2);
    for (const c of res.changes.pages) expect(c.image.previous).toBe(old);
    expect(res.changes.pages[0].image.file).not.toBe(res.changes.pages[1].image.file);
  });

  it("an unnamed redo draws only the missing and stale pages", async () => {
    const p0 = project([page(1), page(2), page(3)]);
    const first = await drawPictures({ project: p0, dir, pages: [1, 2] }, deps());
    const done = merge(p0, first.changes);
    done.pages[1].text = ["Changed words."]; // page 2 is stale; page 3 has no picture; page 1 is fresh
    fetchCalls = [];
    const res = await drawPictures({ project: done, dir, redo: true }, deps());
    expect(res.changes.pages.map((c: Loose) => c.number)).toEqual([2, 3]);
    expect(fetchCalls).toHaveLength(2);
  });

  it("makes no image call for a risky note", async () => {
    const res = await drawPictures({ project: project([page(1)]), dir, note: "show the blood" }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(res.refused).toMatchObject([{ page: 1, outcome: "refused" }]);
    const sheet = await drawSheets({ project: project([], [member("a")]), dir, note: "show the blood" }, deps());
    expect(fetchCalls).toHaveLength(0);
    expect(sheet.refused).toMatchObject([{ castId: "a", outcome: "refused" }]);
  });

  it("turns the model's other free-form problems into warnings, never a redraw", async () => {
    checkAnswers = [{ ...GOOD, problems: ["the sky is the wrong color"] }];
    const res = await drawPictures({ project: project([page(1)]), dir }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(res.changes.pages).toHaveLength(1);
    expect(res.warnings).toEqual([{ page: 1, message: "the sky is the wrong color" }]);
  });

  it("writes a reader copy of 400 KB or less for a large master", async () => {
    bigImages = true;
    const res = await drawPictures({ project: project([page(1)]), dir }, deps());
    const file = res.changes.pages[0].image.file;
    const master = join(dir, "draft", "art", "images", file.replace(".jpg", ".png"));
    const copy = join(dir, "draft", "images", file);
    expect(statSync(master).size).toBeGreaterThan(409600);
    expect(statSync(copy).size).toBeLessThanOrEqual(409600);
    expect(statSync(copy).size).toBeGreaterThan(0);
  }, 60000);

  it("waits on the pacer before every image call and every check", async () => {
    await drawPictures({ project: project([page(1), page(2)]), dir }, deps());
    expect(waits).toBe(fetchCalls.length + claudeCalls.length);
    expect(waits).toBe(4);
  });
});

describe("drawColoring", () => {
  async function withPictures() {
    const p0 = project([page(0), page(1), page(2)]);
    const made = await drawPictures({ project: p0, dir }, deps());
    const done = merge(p0, made.changes);
    fetchCalls = [];
    claudeCalls = [];
    return done;
  }

  it("uses the accepted picture as the only reference, skips the cover and unaccepted pictures", async () => {
    const p = await withPictures();
    p.pages[0].image.accepted = true; // the cover: no coloring page
    p.pages[1].image.accepted = true;
    const res = await drawColoring({ project: p, dir }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toMatchObject({
      op: "edits",
      refs: 1,
      url: "https://img.example.test/openai/v1/images/edits",
    });
    expect(fetchCalls[0]?.prompt).toContain("STYLE: LINE-Y");
    expect(res.skipped).toEqual([{ page: 2, reason: "the picture is not accepted" }]);
    const col = res.changes.pages[0];
    expect(col.number).toBe(1);
    expect(col.coloring.file).toMatch(/^p01-[0-9a-f]{8}\.png$/);
    expect(col.coloring.forImage).toBe(p.pages[1].image.file);
    expect(existsSync(join(dir, "draft", "art", "coloring", col.coloring.file))).toBe(true);
    expect(existsSync(join(dir, "draft", "coloring", col.coloring.file))).toBe(true);
  });

  it("redraws a coloring page whose picture changed, and redo keeps the old one as previous", async () => {
    const p = await withPictures();
    p.pages[1].image.accepted = true;
    const first = await drawColoring({ project: p, dir }, deps());
    const done = merge(p, first.changes);
    fetchCalls = [];
    expect((await drawColoring({ project: done, dir }, deps())).changes).toEqual({});
    const redo = await drawColoring({ project: done, dir, pages: [1], redo: true }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(redo.changes.pages[0].coloring.previous).toBe(first.changes.pages[0].coloring.file);
    done.pages[1].coloring.forImage = "older.jpg"; // the picture changed since
    fetchCalls = [];
    const stale = await drawColoring({ project: done, dir }, deps());
    expect(fetchCalls).toHaveLength(1);
    expect(stale.changes.pages[0].coloring.forImage).toBe(done.pages[1].image.file);
  });

  it("reports a refused coloring page and goes on", async () => {
    const p = await withPictures();
    p.pages[1].image.accepted = true;
    p.pages[2].image.accepted = true;
    let n = 0;
    imageHook = () => (++n === 1 ? { status: 400, body: REFUSED } : null);
    const res = await drawColoring({ project: p, dir }, deps());
    expect(res.refused).toMatchObject([{ page: 1, outcome: "refused" }]);
    expect(res.changes.pages.map((c: Loose) => c.number)).toEqual([2]);
  });
});

describe("folder safety", () => {
  it("leaves no temporary file in any picture folder after a run", async () => {
    mkdirSync(join(dir, "draft"), { recursive: true });
    await drawPictures({ project: project([page(1)]), dir }, deps());
    const all = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [e.name]));
    expect(all(join(dir, "draft")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(readFileSync(join(dir, "draft", "reader-copies.json"), "utf8")).toContain("files");
  });
});
