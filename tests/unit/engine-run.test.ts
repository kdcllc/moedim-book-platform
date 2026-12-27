import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const run = (await import("../../scripts/engine/run.mjs")) as Loose;
// @ts-expect-error plain .mjs script, no type declarations
const utils = (await import("../../scripts/book-utils.mjs")) as Loose;
const { runBookStage } = run;
const { textHash } = utils;

// biome-ignore lint/suspicious/noExplicitAny: loosely shaped project fragments
type Loose = Record<string, any>;
const B64_KEY = "b64_json";
const STOP_KEY = "stop_reason";
const config = {
  claude: { apiKey: "claude-key-123456", resource: "r", deployment: "claude-test" },
  image: {
    apiKey: "image-key-123456",
    endpoint: "https://img.example.test",
    deployment: "d",
    apiVersion: "v",
    auth: "bearer",
  },
  rpm: 600,
};
// biome-ignore lint/style/useNamingConvention: wire format names
const USAGE = { input_tokens: 10, output_tokens: 10 };
const pacer = { wait: async () => {} };

let dir: string;
let replies: unknown[];
let prompts: string[];
let counter: number;
const client = {
  apiKey: "claude-key-123456",
  messages: {
    create: async (args: { messages: { content: unknown }[] }) => {
      prompts.push(JSON.stringify(args.messages[0]?.content));
      const r = replies.shift();
      if (r === undefined) throw new Error("no reply left");
      return {
        [STOP_KEY]: "end_turn",
        content: [{ type: "text", text: JSON.stringify(r) }],
        usage: USAGE,
      };
    },
  },
};
let imageReply: { status: number; body: string } | null = null;
const fetchImpl = async (_url: string, init: { body: string | FormData }) => {
  if (imageReply) {
    const r = imageReply;
    return { status: r.status, text: async () => r.body };
  }
  const body = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
  prompts.push(body);
  const buf = await sharp({ create: { width: 16, height: 24, channels: 3, background: { r: ++counter, g: 9, b: 90 } } })
    .png()
    .toBuffer();
  return { status: 200, text: async () => JSON.stringify({ data: [{ [B64_KEY]: buf.toString("base64") }] }) };
};
const deps = (extra: Loose = {}) => ({
  config,
  clients: { client, fetchImpl, pacer, sleep: async () => {} },
  ...extra,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "engine-run-"));
  replies = [];
  prompts = [];
  counter = 0;
  imageReply = null;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const brief = { topic: "Ruth", passages: "Ruth 1", ages: "4-8", pageCount: 2, keyMessage: "Love", notes: "" };
const SCENE = {
  alt: "A quiet field.",
  cast: ["ruth"],
  prompt:
    "A wide quiet barley field at dawn. Ruth walks along the edge of the field carrying a small basket, while workers in the distance gather the golden grain. Warm light falls across the hills and a few birds fly overhead in the clear sky.",
};
const member = (id: string, extra: Loose = {}) => ({
  id,
  description: `desc of ${id}`,
  main: true,
  sheet: null,
  sheetApproved: false,
  previousSheet: null,
  ...extra,
});
const page = (number: number, extra: Loose = {}) => ({
  number,
  title: `Page ${number}`,
  text: [`Words ${number}.`],
  references: [],
  source: "draft",
  approved: true,
  approvedHash: null,
  scene: null,
  image: null,
  coloring: null,
  ...extra,
});

describe("runBookStage", () => {
  it("makes the cover (page 0) from the title before setup, and puts it first", async () => {
    const project = {
      title: "Ruth",
      brief,
      style: { imageStyle: "x", coloringStyle: "y", promptRules: [] },
      cast: [member("ruth")],
      pages: [page(1)],
    };
    replies = [SCENE, SCENE];
    const seen: Loose[] = [];
    const r = await runBookStage(
      { project, dir, stage: "setup", capUsd: 100 },
      deps({ onChange: (c: Loose) => seen.push(c) }),
    );
    expect(r.status).toBe("done");
    const cover = seen[0]?.pages[0];
    expect(cover).toMatchObject({
      number: 0,
      title: "Ruth",
      text: [],
      approved: true,
      approvedHash: textHash({ text: [] }),
    });
    expect(r.changes.pages.map((p: Loose) => p.number)).toEqual([0, 0, 1]);
    expect(seen.slice(1).map((c) => c.pages[0].number)).toEqual([0, 1]);
  });

  it("outline and drafts report each finished item, and a spent cap stops with what is made", async () => {
    replies = [{ outline: [1, 2].map((n) => ({ title: `T${n}`, summary: `S${n}`, references: [] })) }];
    const out = await runBookStage(
      { project: { title: "Ruth", brief, pages: [], cast: [] }, dir, stage: "outline", capUsd: 100 },
      deps(),
    );
    expect(out.changes.outline).toHaveLength(2);
    replies = [
      { text: ["One."], references: [] },
      { text: ["Two."], references: [], questions: ["Q1?", "Q2?"] },
    ];
    const seen: number[] = [];
    const project = {
      title: "Ruth",
      brief,
      outline: out.changes.outline.map((o: Loose, i: number) => ({ ...o, number: i + 1 })),
      pages: [],
      cast: [],
    };
    const drafts = await runBookStage(
      { project, dir, stage: "drafts", capUsd: 100 },
      deps({ onChange: (c: Loose) => seen.push(c.pages[0].number) }),
    );
    expect(seen).toEqual([1, 2]);
    expect(drafts.changes.pages[1]).toMatchObject({ source: "draft", approved: false, questions: ["Q1?", "Q2?"] });
    const stopped = await runBookStage({ project: { ...project, pages: [] }, dir, stage: "drafts", capUsd: 0 }, deps());
    expect(stopped.status).toBe("stopped: spend cap");
    expect(stopped.changes).toEqual({});
  });

  it("reports what an image stage could not draw, with its stage, page or character and a plain reason", async () => {
    const risky = page(1, { scene: { prompt: "A soldier will kill.", alt: "a", cast: [], forText: "x" } });
    const project = {
      title: "T",
      style: { imageStyle: "s", coloringStyle: "c", promptRules: [] },
      pages: [page(0), risky],
      cast: [member("a", { description: "He will attack." })],
    };
    const pictures = await runBookStage({ project, dir, stage: "pictures", capUsd: 100 }, deps());
    expect(pictures.status).toBe("done");
    expect(pictures.refused).toEqual([
      { stage: "pictures", page: 1, reason: expect.stringMatching(/word the image service refuses \(kill\)/) },
    ]);
    const sheets = await runBookStage({ project, dir, stage: "sheets", capUsd: 100 }, deps());
    expect(sheets.refused).toEqual([
      { stage: "sheets", castId: "a", reason: expect.stringMatching(/word the image service refuses \(attack\)/) },
    ]);
    const outline = await runBookStage(
      { project: { ...project, pages: [] }, dir, stage: "outline", capUsd: 0 },
      deps(),
    );
    expect(outline.refused).toEqual([]);
  });

  it("never shows the provider's own text: each outcome has one fixed sentence, and the detail goes to the log", async () => {
    const project = {
      title: "T",
      style: { imageStyle: "s", coloringStyle: "c", promptRules: [] },
      pages: [page(0), page(1, { scene: { prompt: "A quiet path.", alt: "a", cast: [], forText: "x" } })],
      cast: [],
    };
    const reasonOf = async (status: number, body: string) => {
      imageReply = { status, body };
      const lines: string[] = [];
      const r = await runBookStage(
        { project, dir, stage: "pictures", capUsd: 100 },
        deps({ log: (l: string) => lines.push(l) }),
      );
      return { reason: r.refused[0]?.reason as string, lines: lines.join("\n") };
    };
    const secret = "Provider-Body-9f3 request id abc-123";
    const refused = await reasonOf(400, `{"error":{"code":"content_policy_violation","message":"${secret}"}}`);
    expect(refused.reason).toBe(
      "The picture service refused this picture. Change the description or add a note, then draw it again.",
    );
    const broken = await reasonOf(400, `bad request ${secret}`);
    expect(broken.reason).toBe("The picture service had an error. Try again later.");
    const down = await reasonOf(503, `unavailable ${secret}`);
    expect(down.reason).toBe("The picture service did not answer. Try again later.");
    for (const x of [refused, broken, down]) {
      expect(x.reason).not.toContain("Provider-Body");
      expect(x.lines).toContain("pictures page 1");
    }
    expect(broken.lines).toContain("Provider-Body-9f3");
  });

  it("the setup stage of hanukkah proposes and saves a family profile like any book", async () => {
    const profile = {
      setting: "Judea in the second century BC",
      clothing: "Wool tunics and cloaks.",
      heroes: ["judah"],
      notes: [],
      mouse: { name: "Judean mouse", look: "A tiny brown mouse with round ears." },
    };
    replies = [
      {
        imageStyle: "Soft watercolor storybook pictures with fine ink lines, warm earth colors and gentle light.",
        coloringStyle: "Clean black outlines on white, closed shapes, no shading, large areas a child can color.",
        promptRules: ["Show the Temple courts."],
        cast: [
          { id: "judah", description: "A tall man in a plain wool tunic with a dark beard.", main: true },
          { id: "family", description: "An ordinary family of that time walking together in wool robes.", main: false },
        ],
        family: profile,
        glossary: [],
      },
      SCENE,
      SCENE,
    ];
    replies[1] = { ...SCENE, cast: ["judah"] };
    replies[2] = { ...SCENE, cast: ["judah"] };
    const r = await runBookStage(
      {
        project: { id: "hanukkah", title: "H", brief, style: null, cast: [], pages: [page(1)] },
        dir,
        stage: "setup",
        capUsd: 100,
      },
      deps(),
    );
    expect(r.status).toBe("done");
    expect(r.changes.family).toEqual(profile);
    expect(r.changes.cast.map((c: Loose) => c.id)).toEqual(["judah", "family"]);
  });

  it("saves the family profile the setup stage proposes, with the cast members that carry it", async () => {
    const profile = {
      setting: "a valley by the sea",
      clothing: "Long robes.",
      heroes: ["ruth"],
      notes: [],
      mouse: { name: "valley mouse", look: "A tiny brown mouse with round ears." },
    };
    replies = [
      {
        imageStyle: "Soft watercolor storybook pictures with fine ink lines, warm earth colors and gentle light.",
        coloringStyle: "Clean black outlines on white, closed shapes, no shading, large areas a child can color.",
        promptRules: ["Show a valley by the sea."],
        cast: [
          { id: "ruth", description: "A young woman in a plain wool robe and a linen head covering.", main: true },
          { id: "family", description: "An ordinary family of that time walking together in wool robes.", main: false },
        ],
        family: profile,
        glossary: [],
      },
      SCENE,
      SCENE,
    ];
    const seen: Loose[] = [];
    const r = await runBookStage(
      {
        project: { title: "Ruth", brief, style: null, cast: [], pages: [page(1)] },
        dir,
        stage: "setup",
        capUsd: 100,
      },
      deps({ onChange: (c: Loose) => seen.push(c) }),
    );
    expect(r.status).toBe("done");
    expect(r.changes.family).toEqual(profile);
    expect(seen.find((c) => c.family)?.cast.map((c: Loose) => c.id)).toEqual(["ruth", "family"]);
  });

  it("a retried redo run passes only the sheets not redone yet in this run", async () => {
    const project = {
      title: "T",
      style: { imageStyle: "s", coloringStyle: "c", promptRules: [] },
      pages: [page(0)],
      cast: [member("a"), member("b")],
    };
    const args = { project, dir, stage: "sheets", cast: ["a", "b"], redo: true, capUsd: 100, runId: "r1" };
    let first = true;
    await expect(
      runBookStage(
        args,
        deps({
          onChange: () => {
            if (first) {
              first = false;
              throw new Error("crash");
            }
          },
        }),
      ),
    ).rejects.toThrow("crash");
    const sheetCalls = prompts.length;
    prompts = [];
    const a = (await sheetOf(dir, "a")) as string;
    const again = await runBookStage(
      { ...args, project: { ...project, cast: [member("a", { sheet: a }), member("b")] } },
      deps(),
    );
    expect(again.changes.cast.map((c: Loose) => c.id)).toEqual(["b"]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("desc of b");
    expect(sheetCalls).toBeGreaterThan(0);
    // another run (new runId) starts over
    prompts = [];
    await runBookStage({ ...args, runId: "r2", cast: ["b"] }, deps());
    expect(prompts).toHaveLength(1);
  });

  it("a redraw is a second change for the page and `previous` stays the picture from before the run", async () => {
    const old = "p01-oldoldol.jpg";
    const p1 = page(1, {
      scene: { prompt: "A scene.", alt: "a", cast: [], forText: "x" },
      image: { file: old, accepted: true, previous: null, forText: "x" },
    });
    const project = {
      title: "T",
      style: { imageStyle: "s", coloringStyle: "c", promptRules: [] },
      pages: [page(0), p1],
      cast: [],
    };
    replies = [
      { peopleCount: 3, writing: true, lampstand: { present: false, branches: null }, problems: ["There is writing."] },
      { peopleCount: 3, writing: false, lampstand: { present: false, branches: null }, problems: [] },
    ];
    const r = await runBookStage({ project, dir, stage: "pictures", pages: [1], redo: true, capUsd: 100 }, deps());
    const imgs = r.changes.pages.filter((p: Loose) => p.number === 1);
    expect(imgs.length).toBe(2);
    for (const c of imgs) expect(c.image.previous).toBe(old);
    expect(imgs[0].image.file).not.toBe(imgs[1].image.file);
  });

  it("the next paid call waits until the cost entry of the last one is stored", async () => {
    const project = {
      title: "T",
      style: { imageStyle: "s", coloringStyle: "c", promptRules: [] },
      pages: [page(0)],
      cast: [member("a"), member("b")],
    };
    const events: string[] = [];
    let n = 0;
    const slowFetch = async (url: string, init: { body: string | FormData }) => {
      events.push("call");
      return fetchImpl(url, init);
    };
    await runBookStage(
      { project, dir, stage: "sheets", capUsd: 100 },
      {
        config,
        clients: { client, fetchImpl: slowFetch, pacer },
        onCost: async () => {
          const k = ++n;
          events.push(`cost-start-${k}`);
          await new Promise((r) => setTimeout(r, 20));
          events.push(`cost-saved-${k}`);
        },
      },
    );
    expect(events).toEqual(["call", "cost-start-1", "cost-saved-1", "call", "cost-start-2", "cost-saved-2"]);
  });
});

async function sheetOf(root: string, id: string): Promise<string | undefined> {
  const { readdirSync } = await import("node:fs");
  return readdirSync(join(root, "draft", "sheets")).find((f) => f.startsWith(`${id}-`));
}
