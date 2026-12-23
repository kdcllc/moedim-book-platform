import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const pagesMod = (await import("../../scripts/family/pages.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { renderPrompt } = (await import("../../scripts/family/profile.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { createLedger, SpendCapError } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;
const { runPages, checkScene, checkCoverage, pageKind, planMode } = pagesMod;
// @ts-expect-error plain .mjs script, no type declarations
const { RISKY_WORDS } = (await import("../../scripts/book-utils.mjs")) as { RISKY_WORDS: RegExp[] };

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_C = "claude-key-123456";
const KEY_I = "image-key-123456";
const FIXTURE_MARK = "FIXTURE-PHOTO-MARKER";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const okImage = () => res(200, { data: [{ b64_json: PNG_B64 }] });
const refusedBody = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const IDS = ["ima", "abba", "child1", "child2"];

const BOOK = {
  title: "Test Book",
  imageStyle: "WATERCOLOR-STYLE-X",
  coloringStyle: "OUTLINE-STYLE",
  promptRules: ["rule one", "rule two"],
  cast: {
    family: "GENERIC FAMILY TEXT",
    judea: "JUDEA CAST TEXT",
    judah: "JUDAH CAST TEXT",
    brothers: "BROTHERS CAST TEXT",
    modern: "GENERIC MODERN TEXT",
  },
  pages: [
    {
      number: 4,
      title: "Stories We Love",
      text: "words 4",
      image: { prompt: "SCENE FOUR original", cast: ["family", "judea"] },
    },
    {
      number: 14,
      title: "Safe in the Caves",
      text: "words 14",
      image: { prompt: "SCENE FOURTEEN original", cast: ["judea", "judah", "brothers", "family"] },
    },
    {
      number: 19,
      title: "A Great Miracle",
      text: "words 19",
      image: { prompt: "SCENE NINETEEN original", cast: ["modern"] },
    },
  ],
};

const SCENES: Record<number, any> = {
  4: {
    members: ["ima", "child1"],
    prompt: "Miriam and Ava sit close on a rug telling old stories by lamplight.",
    alt: "A mother and daughter tell stories.",
  },
  14: {
    members: ["abba", "child1", "child2"],
    prompt: "David, Ava and Noah hide quietly in a cave beside Judah and his brothers.",
    alt: "A family hides in a cave.",
  },
  19: {
    members: ["child2", "child1"],
    prompt: "Noah and Ava light the candles with great joy in their cozy kitchen.",
    alt: "Two children light candles.",
  },
};

let dir: string;
let logs: string[];
const config = (extra: Record<string, unknown> = {}) => ({
  claude: { apiKey: KEY_C, resource: "r", deployment: "claude-test-fast" },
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
  ...extra,
});

function writeInputs(probes: Record<string, unknown> = {}) {
  mkdirSync(join(dir, "fixtures"), { recursive: true });
  mkdirSync(join(dir, "results"), { recursive: true });
  const members = IDS.map((id, i) => ({
    id,
    name: ["Miriam", "David", "Ava", "Noah"][i],
    role: ["Ima/Mom", "Abba/Dad", "child", "child"][i],
    ageGroup: i < 2 ? "adult" : "child",
    kind: i < 2 ? "photo" : "illustrated",
    look: `look of ${id}`,
    photos: [`${id}.png`],
  }));
  writeFileSync(join(dir, "fixtures", "family.json"), JSON.stringify({ version: 1, members }));
  for (const id of IDS)
    writeFileSync(
      join(dir, "fixtures", `${id}.png`),
      Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`${FIXTURE_MARK}-${id}`)]),
    );
  writeFileSync(
    join(dir, "results", "probes.json"),
    JSON.stringify({
      version: 1,
      appearance: Object.fromEntries(
        IDS.map((id) => [id, { description: `DESCRIBED-${id} dark hair and a kind smile` }]),
      ),
      edits: { endpointStyle: "deployments", inputFidelity: "unknown", probes: {} },
      referenceModeAllowed: false,
      illustratedReferencesAllowed: false,
      multiReferenceAllowed: false,
      ...probes,
    }),
  );
}

const text = (value: unknown) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify(value) }],
  usage: { input_tokens: 100, output_tokens: 50 },
});

interface ClaudeCtx {
  kind: "scene" | "qc" | "consistency";
  body: any;
  page?: number;
  n: number;
  schema: any;
}
type ClaudeHook = (c: ClaudeCtx) => any;
function makeClient(hook?: ClaudeHook) {
  const seen: any[] = [];
  const counts: Record<string, number> = {};
  const create = vi.fn(async (body: any) => {
    const schema = body.output_config.format.schema;
    const kind: ClaudeCtx["kind"] =
      "prompt" in schema.properties ? "scene" : "pass" in schema.properties ? "qc" : "consistency";
    const content = body.messages[0].content;
    let page: number | undefined;
    if (kind === "scene") page = JSON.parse(String(content).split("\n\nProblems")[0] as string).page.number;
    if (kind === "qc") page = JSON.parse(content[0].text).page.number;
    const key = `${kind}-${page ?? 0}`;
    counts[key] = (counts[key] ?? 0) + 1;
    const ctx = { kind, body, page, n: counts[key], schema };
    seen.push(ctx);
    const custom = hook?.(ctx);
    if (custom !== undefined) return custom;
    if (kind === "scene") return text(SCENES[page as number]);
    if (kind === "qc") {
      const ids = schema.properties.likeness.required as string[];
      return text({
        pass: true,
        peopleCount: ids.length,
        likeness: Object.fromEntries(ids.map((id) => [id, 4])),
        problems: [],
        mouseSpot: "under the table on the left",
      });
    }
    const ids = schema.properties.perMember.required as string[];
    return text({ perMember: Object.fromEntries(ids.map((id) => [id, 4])), notes: "consistent" });
  });
  return { client: { apiKey: KEY_C, messages: { create } }, seen };
}

interface Req {
  url: string;
  kind: "generate" | "edit";
  prompt: string;
  images: Buffer[];
  form?: FormData;
  body?: any;
  n: number;
}
type ImgHandler = (r: Req) => any;
function makeFetch(handler: ImgHandler = () => okImage()) {
  const reqs: any[] = [];
  const fetchImpl = vi.fn(async (url: string, init: any) => {
    let r: Req;
    if (url.includes("/images/edits")) {
      const form = init.body as FormData;
      const files = [...form.getAll("image"), ...form.getAll("image[]")] as File[];
      const images = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
      r = { url, kind: "edit", prompt: String(form.get("prompt")), images, form, n: reqs.length + 1 };
    } else {
      const body = JSON.parse(init.body);
      r = { url, kind: "generate", prompt: body.prompt, images: [], body, n: reqs.length + 1 };
    }
    reqs.push(r);
    return handler(r);
  });
  return { fetchImpl, reqs };
}

function deps(over: Record<string, unknown> = {}) {
  return {
    config: config(),
    book: structuredClone(BOOK),
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    ...over,
  };
}
const pagesJson = () => JSON.parse(readFileSync(join(dir, "results", "pages.json"), "utf8"));
const callLines = () =>
  readFileSync(join(dir, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const listing = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String).sort() : []);
const scenePromptOf = (n: number) => `SCENE: ${SCENES[n].prompt}`;

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network is not allowed in unit tests");
  });
  dir = mkdtempSync(join(tmpdir(), "family-pages-"));
  logs = [];
  writeInputs();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pure helpers", () => {
  const members = [
    { id: "ima", name: "Miriam", ageGroup: "adult" },
    { id: "abba", name: "David", ageGroup: "adult" },
    { id: "child1", name: "Ava", ageGroup: "child" },
    { id: "child2", name: "Noah", ageGroup: "child" },
  ];
  const hist = BOOK.pages[0];
  const modern = BOOK.pages[2];

  it("pageKind: modern only when the cast has modern", () => {
    expect(pageKind(hist)).toBe("historical");
    expect(pageKind(modern)).toBe("modern");
    expect(pageKind({})).toBe("historical");
  });
  it("checkScene accepts a clean answer", () => {
    expect(checkScene(hist, members, SCENES[4])).toEqual([]);
    expect(checkScene(modern, members, SCENES[19])).toEqual([]);
  });
  it("checkScene rejects unknown ids, 0 or 9 members, duplicates", () => {
    expect(checkScene(hist, members, { members: ["ghost"], prompt: "Ava smiles." })[0]).toContain(
      '"ghost" is not a member id',
    );
    expect(checkScene(hist, members, { members: [], prompt: "Ava smiles." })[0]).toContain("between 1 and 8");
    expect(
      checkScene(hist, members, {
        members: ["ima", "abba", "child1", "child2", "ima", "a", "b", "c", "d"],
        prompt: "x",
      }).join(),
    ).toContain("between 1 and 8");
    expect(checkScene(hist, members, { members: ["ima", "ima"], prompt: "Miriam smiles." }).join()).toContain(
      "listed twice",
    );
  });
  it("checkScene hero check: a member taking a hero's role is rejected, a bystander mention is not", () => {
    for (const bad of [
      "Miriam dressed as Judah leads the family.",
      "Ava is Judah in the cave.",
      "David playing Mattathias holds a lamp.",
      "Noah in place of the priest lights the lamp.",
    ]) {
      const ids = ["ima", "child1", "abba", "child2"];
      expect(checkScene(hist, members, { members: ids, prompt: bad }).join(), bad).toContain(
        "never take a hero's place",
      );
    }
    expect(checkScene(hist, members, SCENES[14])).toEqual([]);
  });
  it("checkScene page 19 rejects BC, 165, Temple, Judea, Greek soldier (case-insensitive); historical pages reject modern, today, hanukkiyah", () => {
    for (const bad of [
      "Ava lights candles near the Temple.",
      "Ava in 165 BC.",
      "Ava in Judea.",
      "A greek soldier waits.",
      "Ava stands, bc era.",
    ]) {
      expect(checkScene(modern, members, { members: ["child1"], prompt: bad }).join(), bad).toContain("modern page");
    }
    for (const bad of ["Ava in a modern kitchen.", "Ava lights the Hanukkiyah.", "Ava smiles today."]) {
      expect(checkScene(hist, members, { members: ["child1"], prompt: bad }).join(), bad).toContain("historical page");
    }
  });
  it("checkScene rejects risky words", () => {
    expect(checkScene(hist, members, { members: ["child1"], prompt: "Ava sees blood." }).join()).toContain(
      "risky words",
    );
  });
  it("checkCoverage: every member appears and children appear most", () => {
    expect(
      checkCoverage(members, { 4: ["ima", "child1"], 14: ["abba", "child1", "child2"], 19: ["child2", "child1"] }),
    ).toEqual([]);
    expect(checkCoverage(members, { 4: ["ima", "child1"], 14: ["child1", "child2"] })[0]).toContain("David");
    expect(
      checkCoverage(members, {
        4: ["ima", "abba", "child1", "child2"],
        14: ["ima", "child1"],
        19: ["ima", "child2"],
      }).join(),
    ).toContain("children must appear most");
  });
  it("planMode: worst case exceeds expected, reference sheets cost more, scene calls only when asked", () => {
    const base = { members, pageCount: 3, model: "claude-test-fast", quality: "high", retryQuality: "medium" };
    const d = planMode({ ...base, mode: "described", withScenes: true });
    const r = planMode({ ...base, mode: "reference", withScenes: false });
    expect(d.worst).toBeGreaterThan(d.expected);
    expect(r.lines.some((l: string) => l.includes("fixture images"))).toBe(true);
    expect(d.lines.some((l: string) => l.includes("page prompt call"))).toBe(true);
    expect(r.lines.some((l: string) => l.includes("page prompt call"))).toBe(false);
    expect(planMode({ ...base, mode: "described", withScenes: false }).expected).toBeLessThan(d.expected);
  });
});

describe("prompts v3: Greek soldier dress", () => {
  const read = (n: string) => {
    const raw = readFileSync(join(process.cwd(), "prompts", "family", `${n}.md`), "utf8");
    const nl = raw.indexOf("\n");
    return `${raw.slice(0, nl + 1)}\n${renderPrompt(raw.slice(nl + 1).replace(/^\n+/, ""))}`;
  };
  it("page-scene names the Greek dress and forbids the Roman look", () => {
    const t = read("page-scene");
    expect(t).toMatch(/^version: 6\n/);
    for (const w of [
      "bronze Greek helmets",
      "no transverse or tall red crests",
      "white linen corselets over short tunics",
      "round bronze shields",
      "long upright spears",
      "segmented plate armour",
      "rectangular curved shields",
      "Roman legion standards",
    ])
      expect(t, w).toContain(w);
  });
  it("quality-check flags Roman-looking soldiers", () => {
    const t = read("quality-check");
    expect(t).toMatch(/^version: 7\n/);
    for (const w of [
      "look Roman",
      "segmented plate armour",
      "rectangular curved shields",
      "red transverse crests",
      "are a problem",
    ])
      expect(t, w).toContain(w);
  });
});

describe("prompts v4: all children, seven lamps / nine lights, covered statues", () => {
  const read = (n: string) => {
    const raw = readFileSync(join(process.cwd(), "prompts", "family", `${n}.md`), "utf8");
    const nl = raw.indexOf("\n");
    return `${raw.slice(0, nl + 1)}\n${renderPrompt(raw.slice(nl + 1).replace(/^\n+/, ""))}`;
  };
  it("page-scene requires every child, seven lamps, nine hanukkiyah lights and covered statues", () => {
    const t = read("page-scene");
    for (const w of [
      "every child of the family appears in the picture, together, on every page",
      "at most the chosen members plus the book's heroes",
      "exactly seven lamps on seven branches",
      "nine lights: eight in a row plus a raised shamash",
      "fully covered",
      "never bare",
    ])
      expect(t, w).toContain(w);
    expect(t).not.toContain("never more than 4");
  });
  it("quality-check flags a missing child, a wrong light count and a bare statue", () => {
    const t = read("quality-check");
    for (const w of [
      "child of the family who is missing is a problem",
      "exactly seven lamps",
      "exactly nine lights (eight in a row plus a raised shamash)",
      "statue that is not fully covered",
    ])
      expect(t, w).toContain(w);
    expect(t).toContain("a hanukkiyah on a historical or Temple page is a problem");
  });
  it("coloring keeps every person, covered statues, seven lamps and nine hanukkiyah lights", () => {
    const t = read("coloring");
    expect(t).toMatch(/^version: 5\n/);
    for (const w of [
      "every child of the family",
      "does not apply on family pages",
      "fully covered",
      "exactly seven lamps",
      "nine lights: eight in a row plus a raised shamash",
    ])
      expect(t, w).toContain(w);
  });
});

describe("prompts v6/v7/v5: the hidden mouse", () => {
  const read = (n: string) => {
    const raw = readFileSync(join(process.cwd(), "prompts", "family", `${n}.md`), "utf8");
    const nl = raw.indexOf("\n");
    return `${raw.slice(0, nl + 1)}\n${renderPrompt(raw.slice(nl + 1).replace(/^\n+/, ""))}`;
  };
  it("page-scene v6 hides one small, partly hidden Maccabee mouse at the given spot, never on a face, with a fallback", () => {
    const t = read("page-scene");
    expect(t).toMatch(
      /^version: 6\n\nYou adapt one page of a Hanukkah picture book so that a real family appears in its picture\./,
    );
    for (const w of [
      "Hide exactly one little Maccabee mouse",
      "the cover included, on historical and modern pages alike",
      "the same small, friendly cartoon mouse on every page",
      "simple Judean tunic",
      "tiny round shield",
      "small sword or spear held calmly at rest",
      "held calmly at rest, pointing down; it is always friendly",
      "about a fingertip",
      "about half the width of a thumb",
      "never the focus",
      "Never put the mouse on or over anyone's face or person",
      "Put it exactly where the request's mouseHidingSpot says",
      "its region and its object as given",
      "It is partly hidden: it peeks out",
      "head, ears and tiny round shield showing",
      "about half of it behind the object",
      "If the given object does not belong in this scene (for example an outdoor or battle scene), use a similar small object that does (a rock, a bush, a basket), still in the given region",
      "names no family member and says where it is",
      "Only one mouse",
    ])
      expect(t, w).toContain(w);
    // the fallback for requests without a spot (Phase 0)
    expect(t).toContain(
      "When the request has no mouseHidingSpot, pick a spot yourself: any edge or corner of the picture, not always the same one and never the centre",
    );
    expect(t).not.toContain("clay jar in the lower right corner");
    expect(t).not.toContain("thumb's width");
  });
  it("quality-check v7 reports mouseSpot, null without exactly one mouse, says the mouse is small and partly hidden, and never fails a picture for the mouse", () => {
    const t = read("quality-check");
    expect(t).toMatch(/^version: 7\n/);
    for (const w of [
      "little Maccabee mouse",
      "does not count in peopleCount",
      "mouseSpot",
      "When there is no mouse, or more than one, mouseSpot is null",
      "The mouse is never a problem",
      "does not change pass and is never listed in problems",
      "never listed in problems, except a mouse on or over someone's face, which is a problem.",
      "small (about a fingertip) and partly hidden",
      "look carefully along the edges and corners and behind objects",
    ])
      expect(t, w).toContain(w);
    expect(t).not.toContain("clay jar on the right");
  });
  it("coloring v5 keeps the Maccabee mouse in the same spot and size, partly hidden", () => {
    const t = read("coloring");
    expect(t).toMatch(/^version: 5\n/);
    expect(t).toContain("The little hidden Maccabee mouse of the picture");
    expect(t).toContain(
      "stays in the coloring page, in exactly the same spot and the same size, partly hidden just as in the picture, drawn as a simple outline too",
    );
  });
  it("the prompts use no risky words", () => {
    for (const n of ["page-scene", "quality-check", "coloring"])
      for (const r of RISKY_WORDS) expect(r.test(read(n)), `${n} ${r}`).toBe(false);
  });
});

describe("runPages: DESCRIBED mode (default, referenceModeAllowed false)", () => {
  it("never sends a fixture image to the image model; pages.json has the documented shape and REFERENCE is skipped with a reason", async () => {
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const book = structuredClone(BOOK);
    const r = await runPages({ deps: deps({ client, fetchImpl, book }) });
    expect(r.exitCode).toBe(0);
    expect(book).toEqual(BOOK); // the book passed in is not mutated
    expect(reqs).toHaveLength(7); // 4 sheets + 3 pages
    expect(reqs.every((q) => q.kind === "generate")).toBe(true);
    const wire = JSON.stringify(reqs.map((q) => q.body));
    expect(wire).not.toContain(FIXTURE_MARK);
    expect(wire).not.toContain(Buffer.from(`${FIXTURE_MARK}-ima`).toString("base64"));
    for (const id of IDS) expect(wire).toContain(`DESCRIBED-${id} dark hair`); // appearance text goes in, photos do not

    const p = pagesJson();
    expect(p).toEqual(JSON.parse(JSON.stringify(r.results)));
    expect(p.version).toBe(1);
    expect(p.promptVersions).toEqual({ "character-sheet": 1, "page-scene": 6, "quality-check": 7, consistency: 1 });
    expect(p.modes.reference).toEqual({ skipped: "referenceModeAllowed=false" });
    const d = p.modes.described;
    expect(Object.keys(d.sheets)).toEqual(IDS);
    expect(d.sheets.ima).toMatchObject({
      ok: true,
      file: "images/described/sheet-ima.png",
      via: "generate",
      outcome: "ok",
    });
    expect(Object.keys(d.pages)).toEqual(["4", "14", "19"]);
    expect(d.pages["4"]).toMatchObject({
      members: ["ima", "child1"],
      prompt: SCENES[4].prompt,
      alt: SCENES[4].alt,
      via: "generate",
      final: "images/described/p04.png",
      needsHuman: false,
    });
    expect(d.pages["4"].attempts).toHaveLength(1);
    expect(d.pages["4"].attempts[0]).toMatchObject({
      quality: "high",
      outcome: "ok",
      qc: { pass: true, peopleCount: 2, likeness: { ima: 4, child1: 4 }, problems: [] },
    });
    expect(d.consistency).toEqual({ perMember: { ima: 4, abba: 4, child1: 4, child2: 4 }, notes: "consistent" });
    expect(d.totals).toMatchObject({ images: 7, claudeCalls: 7, refusals: 0 });
    expect(d.totals.costUsd).toBeGreaterThan(0);
    for (const f of ["sheet-ima", "sheet-child2", "p04", "p14", "p19"])
      expect(existsSync(join(dir, "images", "described", `${f}.png`))).toBe(true);
    expect(logs.join("\n")).not.toContain("Skipping REFERENCE mode"); // not asked for: recorded in pages.json, not announced
  });

  it("the page prompt is buildScenePrompt with the family override and Step D scene (generic family text replaced)", async () => {
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    await runPages({ deps: deps({ client, fetchImpl }) });
    const p4 = reqs.find((q) => q.prompt.includes(scenePromptOf(4)))!;
    expect(p4.prompt.startsWith("STYLE: WATERCOLOR-STYLE-X\n\n")).toBe(true);
    expect(p4.prompt).toContain("THE FAMILY IN THIS PICTURE");
    expect(p4.prompt).toContain("Miriam, Ima/Mom (adult): DESCRIBED-ima");
    expect(p4.prompt).toContain("Ava, child (child): DESCRIBED-child1");
    expect(p4.prompt).toContain("JUDEA CAST TEXT");
    expect(p4.prompt).not.toContain("GENERIC FAMILY TEXT");
    expect(p4.prompt).not.toContain("SCENE FOUR original");
    expect(p4.body.size).toBe("1024x1536");
    expect(p4.body.quality).toBe("high");
    const p19 = reqs.find((q) => q.prompt.includes(scenePromptOf(19)))!;
    expect(p19.prompt).not.toContain("GENERIC MODERN TEXT");
    expect(p19.prompt).toContain("Noah, child");
    // sheets use the retry (preview) quality and the description only
    const sheets = reqs.filter((q) => q.prompt.includes("Draw the person only from the written description"));
    expect(sheets).toHaveLength(4);
    expect(sheets.every((q) => q.body.quality === "medium")).toBe(true);
  });

  it("Step D, F and consistency requests carry the right schemas: members listed as required properties, the stored likeness is not empty", async () => {
    const { client, seen } = makeClient();
    const { fetchImpl } = makeFetch();
    await runPages({ deps: deps({ client, fetchImpl }) });
    const qc4 = seen.find((s) => s.kind === "qc" && s.page === 4)!;
    expect(qc4.schema.properties.likeness.required).toEqual(["ima", "child1"]);
    expect(Object.keys(qc4.schema.properties.likeness.properties)).toEqual(["ima", "child1"]);
    expect(qc4.schema.properties.likeness.additionalProperties).toBe(false);
    const cons = seen.find((s) => s.kind === "consistency")!;
    expect([...cons.schema.properties.perMember.required].sort()).toEqual([...IDS].sort()); // the members used on the pages
    expect(Object.keys(cons.schema.properties.perMember.properties).sort()).toEqual([...IDS].sort());
    const scene = seen.find((s) => s.kind === "scene")!;
    expect(scene.body.system).toContain("- rule one");
    expect(scene.schema.properties.members.items).toEqual({ type: "string" });
    expect(scene.schema.required).toEqual(["members", "prompt", "alt"]);
    expect(Object.keys(pagesJson().modes.described.pages["14"].attempts[0].qc.likeness)).toEqual([
      "abba",
      "child1",
      "child2",
    ]);
  });

  it("logs every call in calls.jsonl with script pages and the documented steps; the keys never appear anywhere", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch();
    await runPages({ deps: deps({ client, fetchImpl }) });
    const lines = callLines();
    expect(new Set(lines.map((l) => l.script))).toEqual(new Set(["pages"]));
    expect(new Set(lines.map((l) => l.step))).toEqual(new Set(["sheet", "scene", "page", "qc", "consistency"]));
    const all = [
      readFileSync(join(dir, "calls.jsonl"), "utf8"),
      readFileSync(join(dir, "results", "pages.json"), "utf8"),
      logs.join("\n"),
    ].join("\n");
    expect(all).not.toContain(KEY_C);
    expect(all).not.toContain(KEY_I);
  });

  it("QC fail twice then pass: 3 attempts, the last 2 at retryQuality, problems fed back into the retry prompt", async () => {
    const { client } = makeClient((c) =>
      c.kind === "qc" && c.page === 4 && c.n <= 2
        ? text({
            pass: false,
            peopleCount: 1,
            likeness: { ima: 2, child1: 3 },
            problems: [`too few people attempt ${c.n}`],
            mouseSpot: null,
          })
        : undefined,
    );
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const page = r.results.modes.described.pages["4"];
    expect(page.attempts.map((a: any) => [a.quality, a.outcome, a.qc.pass])).toEqual([
      ["high", "ok", false],
      ["medium", "ok", false],
      ["medium", "ok", true],
    ]);
    expect(page.needsHuman).toBe(false);
    expect(page.final).toBe("images/described/p04.png");
    const p4reqs = reqs.filter((q) => q.prompt.includes(SCENES[4].prompt));
    expect(p4reqs).toHaveLength(3);
    expect(p4reqs[0].prompt).not.toContain("Fix these problems");
    expect(p4reqs[1].prompt).toContain("Fix these problems from the last try: too few people attempt 1");
    expect(p4reqs[2].prompt).toContain("too few people attempt 2");
    expect(p4reqs.map((q) => q.body.quality)).toEqual(["high", "medium", "medium"]);
  });

  it("Phase 0: a QC that fails only for the mouse passes on attempt 1; a mouse on a face is still a problem", async () => {
    const { client } = makeClient((c) => {
      if (c.kind !== "qc") return undefined;
      if (c.page === 4)
        return text({
          pass: false,
          peopleCount: 2,
          likeness: { ima: 4, child1: 4 },
          problems: ["There is no hidden mouse."],
          mouseSpot: null,
        });
      if (c.page === 14 && c.n === 1)
        return text({
          pass: false,
          peopleCount: 3,
          likeness: { abba: 4, child1: 4, child2: 4 },
          problems: ["The mouse sits on Noah's face."],
          mouseSpot: null,
        });
      return undefined;
    });
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const pages = r.results.modes.described.pages;
    expect(pages["4"].attempts).toHaveLength(1);
    expect(pages["4"].attempts[0].qc).toMatchObject({ pass: true, problems: [], mouseSpot: null });
    expect(pages["4"].needsHuman).toBe(false);
    expect(pages["14"].attempts.map((a: any) => a.qc.pass)).toEqual([false, true]);
    expect(pages["14"].attempts[0].qc.problems).toEqual(["The mouse sits on Noah's face."]);
  });

  it("QC failing every time flags the page needsHuman after 3 attempts", async () => {
    const { client } = makeClient((c) =>
      c.kind === "qc" && c.page === 14
        ? text({
            pass: false,
            peopleCount: 1,
            likeness: { abba: 1, child1: 1, child2: 1 },
            problems: ["wrong"],
            mouseSpot: null,
          })
        : undefined,
    );
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const page = r.results.modes.described.pages["14"];
    expect(page.attempts).toHaveLength(3);
    expect(page.needsHuman).toBe(true);
    expect(reqs.filter((q) => q.prompt.includes(SCENES[14].prompt))).toHaveLength(3);
  });

  it("a refused page attempt is sent once, not retried, and flagged needsHuman; the other pages continue", async () => {
    const { client, seen } = makeClient();
    const { fetchImpl, reqs } = makeFetch((q) =>
      q.prompt.includes(scenePromptOf(4)) ? res(400, refusedBody) : okImage(),
    );
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(reqs.filter((q) => q.prompt.includes(scenePromptOf(4)))).toHaveLength(1);
    const d = r.results.modes.described;
    expect(d.pages["4"]).toMatchObject({ needsHuman: true, final: null });
    expect(d.pages["4"].attempts).toHaveLength(1);
    expect(d.pages["4"].attempts[0]).toMatchObject({ outcome: "refused", qc: null });
    expect(d.pages["4"].attempts[0].error).toContain("content_policy_violation");
    expect(seen.some((s) => s.kind === "qc" && s.page === 4)).toBe(false);
    expect(d.pages["14"].needsHuman).toBe(false);
    expect(d.pages["19"].final).toBe("images/described/p19.png");
    expect(d.totals.refusals).toBe(1);
  });

  it("B13: when every page needs a human the exit code is 1 and the last line says so", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch(() => res(400, refusedBody));
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(Object.values(r.results.modes.described.pages).every((p: any) => p.needsHuman)).toBe(true);
    expect(r.exitCode).toBe(1);
    expect(logs[logs.length - 1]).toContain("needs a person");
  });

  it("B7 mapping: a page image that gets 503 on every attempt is recorded as outcome error, never failed", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch(() => res(503, "busy"));
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const attempts = Object.values(pagesJson().modes.described.pages).flatMap((p: any) => p.attempts);
    expect(attempts.length).toBeGreaterThan(0);
    for (const a of attempts) expect(a.outcome).toBe("error");
    expect(JSON.stringify(pagesJson())).not.toContain('"failed"');
    expect(
      Object.values(r.results.modes.described.pages)
        .flatMap((p: any) => p.attempts)
        .every((a: any) => a.outcome === "error"),
    ).toBe(true);
  });

  it("B13: one good page keeps the exit code 0", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch((q) => (q.prompt.includes(scenePromptOf(4)) ? res(400, refusedBody) : okImage()));
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(r.exitCode).toBe(0);
  });

  it("B14: the CLI error path prints no key (child process, temp cwd, fake keys, dead endpoints)", () => {
    const KEY = "kQz-9f3x7b"; // short, so V8 quotes the whole text in its JSON parse error
    const tmp = mkdtempSync(join(tmpdir(), "family-pages-cli-"));
    mkdirSync(join(tmp, "fixtures"), { recursive: true });
    mkdirSync(join(tmp, "results"), { recursive: true });
    writeFileSync(join(tmp, "fixtures", "family.json"), KEY); // invalid JSON whose parse error quotes the text
    writeFileSync(join(tmp, "results", "probes.json"), "{}");
    const env = {
      PATH: process.env.PATH ?? "",
      FAMILY_TEST_DIR: tmp,
      AZURE_IMAGE_API_KEY: KEY,
      ANTHROPIC_FOUNDRY_API_KEY: KEY,
      AZURE_IMAGE_ENDPOINT: "http://127.0.0.1:9",
      ANTHROPIC_FOUNDRY_BASE_URL: "http://127.0.0.1:9",
    };
    const r = spawnSync(process.execPath, [join(process.cwd(), "scripts", "family", "pages.mjs")], {
      cwd: tmp,
      env,
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("[redacted]");
    expect(r.stdout + r.stderr).not.toContain(KEY);
  });

  it("a QC refusal is recorded as qc-refused and the page is flagged", async () => {
    const { client } = makeClient((c) =>
      c.kind === "qc" && c.page === 19
        ? { stop_reason: "refusal", content: [], usage: { input_tokens: 1, output_tokens: 1 } }
        : undefined,
    );
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const page = r.results.modes.described.pages["19"];
    expect(page.attempts).toHaveLength(1);
    expect(page.attempts[0].outcome).toBe("qc-refused");
    expect(page.needsHuman).toBe(true);
  });
});

describe("runPages: Step D validation", () => {
  it("a member id that does not exist, twice: re-asks once, then marks the page failed (and the others continue)", async () => {
    const { client, seen } = makeClient((c) =>
      c.kind === "scene" && c.page === 4 ? text({ members: ["ghost"], prompt: "Ghost smiles.", alt: "a" }) : undefined,
    );
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(seen.filter((s) => s.kind === "scene" && s.page === 4)).toHaveLength(2);
    const reask = seen.filter((s) => s.kind === "scene" && s.page === 4)[1].body.messages[0].content;
    expect(String(reask)).toContain('"ghost" is not a member id');
    const page = r.results.modes.described.pages["4"];
    expect(page).toMatchObject({ members: [], needsHuman: true, final: null, via: null });
    expect(page.failed).toContain("ghost");
    expect(reqs.some((q) => q.prompt.includes("SCENE FOUR"))).toBe(false);
    expect(r.results.modes.described.pages["14"].final).toBe("images/described/p14.png");
  });

  it("5 members: re-asks, then marks the page failed", async () => {
    const { client } = makeClient((c) =>
      c.kind === "scene" && c.page === 14
        ? text({ members: ["ima", "abba", "child1", "child2", "ima"], prompt: "Everyone waits.", alt: "a" })
        : undefined,
    );
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const page = r.results.modes.described.pages["14"];
    expect(page.needsHuman).toBe(true);
    expect(page.failed).toMatch(/step D/);
  });

  it("hero check: 'Miriam dressed as Judah' is rejected and re-asked; the accepted second answer is used", async () => {
    const { client, seen } = makeClient((c) =>
      c.kind === "scene" && c.page === 4 && c.n === 1
        ? text({ members: ["ima", "child1"], prompt: "Miriam dressed as Judah leads the family.", alt: "a" })
        : undefined,
    );
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(seen.filter((s) => s.kind === "scene" && s.page === 4)).toHaveLength(2);
    expect(String(seen.filter((s) => s.kind === "scene" && s.page === 4)[1].body.messages[0].content)).toContain(
      "never take a hero's place",
    );
    expect(r.results.modes.described.pages["4"].prompt).toBe(SCENES[4].prompt);
    expect(r.results.modes.described.pages["4"].needsHuman).toBe(false);
  });

  it("page 19 prompt containing Temple is rejected and re-asked", async () => {
    const { client, seen } = makeClient((c) =>
      c.kind === "scene" && c.page === 19 && c.n === 1
        ? text({ members: ["child2", "child1"], prompt: "Noah and Ava stand near the Temple steps.", alt: "a" })
        : undefined,
    );
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(seen.filter((s) => s.kind === "scene" && s.page === 19)).toHaveLength(2);
    expect(String(seen.filter((s) => s.kind === "scene" && s.page === 19)[1].body.messages[0].content)).toContain(
      'remove "Temple"',
    );
    expect(r.results.modes.described.pages["19"].prompt).toBe(SCENES[19].prompt);
  });

  it("a coverage gap (a member on no page) triggers a re-ask across pages; unresolved gaps become a warning", async () => {
    const stubborn = { 4: ["child1"], 14: ["child1", "child2"], 19: ["child1"] } as Record<number, string[]>;
    const { client, seen } = makeClient((c) =>
      c.kind === "scene"
        ? text({ members: stubborn[c.page as number], prompt: `Ava ${c.page} smiles softly.`, alt: "a" })
        : undefined,
    );
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(seen.filter((s) => s.kind === "scene").length).toBe(6); // 3 pages + 3 coverage re-asks
    expect(r.results.warnings[0]).toContain("member choice after one re-ask");
    expect(r.results.warnings[0]).toContain("Miriam");
  });
});

describe("runPages: image edits with approved sheets", () => {
  const edit = {
    edits: { endpointStyle: "v1", inputFidelity: "supported", probes: {} },
    illustratedReferencesAllowed: true,
    multiReferenceAllowed: true,
  };

  it("illustratedReferencesAllowed and multiReferenceAllowed: pages use imageEdit with the members' generated sheets (never fixtures), v1 endpoint, input_fidelity", async () => {
    writeInputs(edit);
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    const edits: any[] = reqs.filter((q) => q.kind === "edit");
    expect(edits).toHaveLength(3);
    expect(reqs.filter((q) => q.kind === "generate")).toHaveLength(4); // the 4 DESCRIBED sheets stay text-only
    for (const q of edits) {
      expect(q.url).toBe("https://img.example.test/openai/v1/images/edits");
      expect(q.form!.get("input_fidelity")).toBe("high");
      expect(q.form!.get("model")).toBe("img-dep");
      expect(q.form!.get("size")).toBe("1024x1536");
      for (const img of q.images) {
        expect(img.equals(Buffer.from(PNG_B64, "base64"))).toBe(true);
        expect(img.toString("latin1")).not.toContain(FIXTURE_MARK);
      }
    }
    expect(edits[0].images).toHaveLength(2); // page 4: ima + child1
    expect(edits[0].form!.getAll("image[]")).toHaveLength(2);
    expect(edits[0].prompt).toContain("REFERENCE IMAGES: the attached character sheets show Miriam, Ava");
    expect(edits[1].images).toHaveLength(3);
    const d = r.results.modes.described;
    expect(Object.values(d.pages).map((p: any) => p.via)).toEqual(["edit", "edit", "edit"]);
    expect(Object.values(d.sheets).map((s: any) => s.via)).toEqual(["generate", "generate", "generate", "generate"]);
  });

  it("without multiReferenceAllowed, a page with several members falls back to imageGenerate with descriptions only", async () => {
    writeInputs({ ...edit, multiReferenceAllowed: false });
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(reqs.every((q) => q.kind === "generate")).toBe(true);
    expect(Object.values(r.results.modes.described.pages).map((p: any) => p.via)).toEqual([
      "generate",
      "generate",
      "generate",
    ]);
  });

  it("without illustratedReferencesAllowed, no edit is sent even when the endpoint is known", async () => {
    writeInputs({ ...edit, illustratedReferencesAllowed: false });
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    await runPages({ deps: deps({ client, fetchImpl }) });
    expect(reqs.some((q) => q.kind === "edit")).toBe(false);
  });
});

describe("runPages: REFERENCE mode", () => {
  it("runs only when probes.json allows it: sheets via imageEdit with the fixture photo, and only there do fixture bytes reach the image model", async () => {
    writeInputs({ referenceModeAllowed: true });
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl }) });
    expect(Object.keys(r.results.modes)).toEqual(["described", "reference"]);
    expect(r.results.modes.reference.skipped).toBeUndefined();
    const ref = r.results.modes.reference;
    expect(Object.values(ref.sheets).map((s: any) => s.via)).toEqual(["edit", "edit", "edit", "edit"]);
    expect(ref.sheets.ima.file).toBe("images/reference/sheet-ima.png");
    const withFixture = reqs.filter((q) => q.images.some((i: Buffer) => i.toString("latin1").includes(FIXTURE_MARK)));
    expect(withFixture).toHaveLength(4);
    expect(
      withFixture.every(
        (q) => q.kind === "edit" && q.prompt.includes("The attached reference image shows the person to draw"),
      ),
    ).toBe(true);
    // scene prompts are made once and shared by the modes
    expect(r.results.modes.described.totals.claudeCalls).toBe(7);
    expect(ref.totals.claudeCalls).toBe(4); // 3 qc + 1 consistency
    // pages in reference mode still use text only (no edits allowed for pages)
    expect(Object.values(ref.pages).map((p: any) => p.via)).toEqual(["generate", "generate", "generate"]);
  });

  it("asking for reference when it is not allowed prints why and skips it, never forcing it", async () => {
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ modes: ["described", "reference"], deps: deps({ client, fetchImpl }) });
    expect(r.exitCode).toBe(0);
    expect(r.results.modes.reference).toEqual({ skipped: "referenceModeAllowed=false" });
    expect(logs.join("\n")).toMatch(/Skipping REFERENCE mode: probes.json says referenceModeAllowed is false/);
    expect(reqs.some((q) => q.kind === "edit")).toBe(false);
    expect(existsSync(join(dir, "images", "reference"))).toBe(false);
  });

  it("asking only for reference when it is not allowed runs nothing, exits 1 and calls nothing", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch();
    const r = await runPages({ modes: ["reference"], deps: deps({ client, fetchImpl }) });
    expect(r).toEqual({ exitCode: 1, results: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.messages.create).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "results", "pages.json"))).toBe(false);
  });
});

describe("runPages: dry run, missing input, spend cap", () => {
  it("--dry-run prints the plan and estimate, calls nothing, writes nothing", async () => {
    const before = listing(dir);
    const { client } = makeClient();
    const { fetchImpl } = makeFetch();
    const r = await runPages({ dryRun: true, deps: deps({ client, fetchImpl }) });
    expect(r).toEqual({ exitCode: 0, results: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.messages.create).not.toHaveBeenCalled();
    expect(listing(dir)).toEqual(before);
    expect(logs.join("\n")).toContain("DESCRIBED mode:");
    expect(logs.join("\n")).toMatch(/Estimated total \$\d/);
  });

  it("without family.json or probes.json it exits 1 naming the command to run", async () => {
    const empty = mkdtempSync(join(tmpdir(), "family-pages-empty-"));
    expect((await runPages({ deps: deps({ config: config({ outDir: empty }) }) })).exitCode).toBe(1);
    expect(logs.join("\n")).toContain("npm run family:fixtures");
    mkdirSync(join(empty, "fixtures"), { recursive: true });
    writeFileSync(join(empty, "fixtures", "family.json"), JSON.stringify({ members: [] }));
    logs = [];
    expect((await runPages({ deps: deps({ config: config({ outDir: empty }) }) })).exitCode).toBe(1);
    expect(logs.join("\n")).toContain("npm run family:probe");
    expect(listing(empty)).toEqual(["fixtures", "fixtures/family.json"]);
  });

  it("a page the book does not have exits 2 without calling anything", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch();
    const r = await runPages({ pages: [4, 99], deps: deps({ client, fetchImpl }) });
    expect(r.exitCode).toBe(2);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("an estimate that does not fit under the remaining cap stops before any call", async () => {
    const { client } = makeClient();
    const { fetchImpl } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl, config: config({ spendCapUsd: 0.05 }) }) });
    expect(r).toEqual({ exitCode: 1, results: null });
    expect(logs.join("\n")).toContain("does not fit under the remaining cap");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.messages.create).not.toHaveBeenCalled();
  });

  it("SpendCapError mid run stops with a clear message and still writes the partial pages.json", async () => {
    let n = 0;
    const real = createLedger({ dir, capUsd: 100 });
    const ledger = {
      spent: () => real.spent(),
      reserve: (e: number) => {
        if (++n > 5) throw new SpendCapError("spend cap reached (test)");
        real.reserve(e);
      },
      record: (e: any) => real.record(e),
    };
    const { client } = makeClient();
    const { fetchImpl, reqs } = makeFetch();
    const r = await runPages({ deps: deps({ client, fetchImpl, ledger }) });
    expect(r.exitCode).toBe(1);
    expect(reqs).toHaveLength(4); // the four sheets, then the cap
    expect(logs.join("\n")).toContain("Stopped: spend cap reached (test). Partial results are written.");
    const p = pagesJson();
    expect(p.stopped).toBe("spend cap reached (test)");
    expect(Object.keys(p.modes.described.sheets)).toEqual(IDS);
    expect(p.modes.described.totals.images).toBe(4);
    expect(p.modes.reference).toEqual({ skipped: "referenceModeAllowed=false" });
  });

  it("with keys but no Foundry resource or image endpoint (and no injected clients) it exits 1 naming the missing setting", async () => {
    const noRes = config({ claude: { apiKey: KEY_C, deployment: "c", resource: "" } });
    const r1 = await runPages({
      deps: deps({
        config: noRes,
        client: undefined,
        fetchImpl: async () => {
          throw new Error("no fetch");
        },
      }),
    });
    expect(r1).toEqual({ exitCode: 1, results: null });
    expect(logs.join("\n")).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
    logs.length = 0;
    const noEp = config({ image: { apiKey: KEY_I, endpoint: "", deployment: "d", apiVersion: "v" } });
    const r2 = await runPages({ deps: deps({ config: noEp, client: { messages: {} } }) });
    expect(r2).toEqual({ exitCode: 1, results: null });
    expect(logs.join("\n")).toContain("AZURE_IMAGE_ENDPOINT");
  });

  it("without keys and without injected clients it exits 1 and calls nothing", async () => {
    const noKeys = config({
      claude: { deployment: "c" },
      image: { endpoint: "https://x", deployment: "d", apiVersion: "v" },
    });
    const r = await runPages({ deps: deps({ config: noKeys }) });
    expect(r).toEqual({ exitCode: 1, results: null });
    expect(logs.join("\n")).toContain("No Claude key");
  });
});
