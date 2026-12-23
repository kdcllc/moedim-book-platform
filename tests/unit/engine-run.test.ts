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
const fetchImpl = async (_url: string, init: { body: string | FormData }) => {
  const body = typeof init.body === "string" ? JSON.parse(init.body).prompt : String(init.body.get("prompt"));
  prompts.push(body);
  const buf = await sharp({ create: { width: 16, height: 24, channels: 3, background: { r: ++counter, g: 9, b: 90 } } })
    .png()
    .toBuffer();
  return { status: 200, text: async () => JSON.stringify({ data: [{ [B64_KEY]: buf.toString("base64") }] }) };
};
const deps = (extra: Loose = {}) => ({ config, clients: { client, fetchImpl, pacer }, ...extra });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "engine-run-"));
  replies = [];
  prompts = [];
  counter = 0;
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
