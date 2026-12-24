// The questions stage of a book project (book-engine.md rules 12 and 13): run checks, estimate, merge and page words.
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import type { ProjectContext } from "../src/core/book-project-run.js";
import { handleAdminProjects } from "../src/core/book-projects.js";
import { createCatalog } from "../src/core/catalog.js";
import { HttpError } from "../src/core/http.js";
import { textHash } from "../src/pipeline.js";
import type { BookPageDraft, BookProjectRecord, BookRunRequest, CoreRequest, Workflow } from "../src/ports.js";
import { type BookActivityDeps, runBookStageActivity } from "../src/workflow/book-activities.js";
import { bookRecord, cleanTempRoots, dec, enc, tempRoot } from "./helpers.js";

afterEach(cleanTempRoots);

const AT = "2026-12-01T12:00:00.000Z";
// biome-ignore lint/style/useNamingConvention: environment variable names
const ENV = { ANTHROPIC_FOUNDRY_API_KEY: "k" };

function page(n: number, over: Partial<BookPageDraft> = {}): BookPageDraft {
  const p: BookPageDraft = {
    number: n,
    title: `Page ${n}`,
    text: [`Words of page ${n}.`],
    references: [],
    source: "admin",
    approved: true,
    approvedHash: null,
    scene: null,
    image: null,
    coloring: null,
    ...over,
  };
  p.approvedHash = textHash(p);
  return p;
}
/** A page with a current scene, picture and coloring page. */
function drawn(n: number, over: Partial<BookPageDraft> = {}): BookPageDraft {
  const p = page(n, over);
  const forText = textHash(p);
  p.scene = { prompt: "p", alt: "a", cast: [], forText };
  p.image = { file: `p0${n}-aa.jpg`, accepted: true, previous: null, forText };
  p.coloring = { file: `p0${n}-aa.png`, previous: null, forImage: p.image.file };
  return p;
}

async function setup(pages: BookPageDraft[], over: Partial<BookProjectRecord> = {}) {
  const root = tempRoot();
  const stores = createFsStores(root);
  await stores.books.create(bookRecord("purim", { pages, ...over }));
  const started: BookRunRequest[] = [];
  const workflow: Workflow = {
    start: async () => ({ instanceId: "x" }),
    startBook: async (_id, req) => {
      started.push(req);
      return { instanceId: "inst-1" };
    },
    status: async () => "running",
  };
  const iso = () => AT;
  const ctx: ProjectContext = {
    stores,
    env: {},
    iso,
    userHash: (u) => `h-${u}`,
    jsonBody: (r: CoreRequest) => JSON.parse(dec(r.body)),
    settingsNow: async () => ({ userCapUsd: 20, orderCapUsd: 20, admins: [], source: "defaults", updatedAt: null }),
    catalog: createCatalog({ stores, iso, reportError: () => undefined }),
    workflow,
  };
  async function call(method: string, rest: string, json?: unknown, query: Record<string, string> = {}) {
    const req: CoreRequest = {
      method,
      path: `/api/admin/projects/${rest}`,
      query,
      headers: json === undefined ? {} : { "content-type": "application/json" },
      body: json === undefined ? null : enc(JSON.stringify(json)),
      remoteHost: "10.0.0.1",
    };
    try {
      const r = await handleAdminProjects(ctx, req, rest);
      return { status: r.status, json: JSON.parse(String(r.body)) };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      throw e;
    }
  }
  const run = (body: object) => call("POST", "purim/run", { stage: "questions", ...body });
  const book = async () => (await stores.books.get("purim")) as BookProjectRecord;
  return { stores, root, call, run, book, started };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Runs the activity of the started run with an engine that gives each change. */
function activity(
  t: Setup,
  changes: Array<{ number: number; questions: string[] }>,
  extra: { refused?: Array<{ stage: "questions"; page: number; reason: string }>; during?: () => Promise<void> } = {},
) {
  const run: NonNullable<BookActivityDeps["run"]> = async (_args, deps) => {
    await extra.during?.();
    for (const item of changes) await deps?.onChange?.({ pages: [item] });
    return { status: "done", changes: {}, spentUsd: 0, refused: extra.refused };
  };
  return runBookStageActivity(
    { bookId: "purim", req: { stage: "questions" }, instanceId: "inst-1" },
    { stores: t.stores, run, env: ENV, workspaceRoot: path.join(t.root, "ws"), now: () => new Date(AT) },
  );
}

describe("starting a questions run", () => {
  it("starts for the worded pages without questions, with no lock needed", async () => {
    const t = await setup([page(0), page(1, { approved: false }), page(2)]);
    expect((await t.run({ note: "gentle" })).status).toBe(202);
    expect(t.started).toEqual([{ stage: "questions", redo: false, note: "gentle" }]);
    expect((await t.run({})).status).toBe(409); // a run is already going
  });

  it("answers 400 for the cover or a page that is not in the book, and 409 with no worded page", async () => {
    const t = await setup([page(0), page(1)]);
    expect((await t.run({ pages: [0] })).status).toBe(400);
    expect((await t.run({ pages: [9] })).status).toBe(400);
    const none = await setup([page(0), page(1, { text: [] })]);
    const r = await none.run({});
    expect(r).toEqual({ status: 409, json: { error: "no story page has words yet" } });
    expect(none.started).toEqual([]);
  });

  it("answers 400 for the cover even when no page has words", async () => {
    const t = await setup([page(0), page(1, { text: [] })]);
    expect((await t.run({ pages: [0] })).status).toBe(400);
  });

  it("answers 409 when every page already has questions, unless named with redo", async () => {
    const t = await setup([page(0), page(1, { questions: ["Why?"] })]);
    expect(await t.run({})).toEqual({ status: 409, json: { error: "every page already has questions" } });
    expect(await t.run({ pages: [] })).toEqual({ status: 409, json: { error: "every page already has questions" } });
    expect((await t.run({ pages: [1] })).status).toBe(409);
    expect((await t.run({ pages: [1], redo: true })).status).toBe(202);
  });

  it("is refused when the book's cap is spent", async () => {
    const t = await setup([page(1)], { capUsd: 0 });
    const r = await t.run({});
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/spending limit/);
  });

  it("estimates the targets of the engine's rule", async () => {
    const t = await setup([page(0), page(1), page(2, { questions: ["Why?"] }), page(3, { text: [] }), page(4)]);
    const est = async (q: Record<string, string>) =>
      (await t.call("GET", "purim/estimate", undefined, { stage: "questions", ...q })).json;
    const all = await est({});
    expect(all.items).toBe(2);
    expect(all.usd).toBeGreaterThan(0);
    expect((await est({ pages: "2,3" })).items).toBe(0);
    expect((await est({ pages: "2,3", redo: "true" })).items).toBe(1);
  });
});

describe("merging a questions run", () => {
  it("replaces the questions, resets the approval and keeps the scene and picture current", async () => {
    const t = await setup([page(0), drawn(1, { questions: ["Old?"] }), drawn(2)]);
    expect((await t.run({ pages: [1], redo: true })).status).toBe(202);
    const refused = [{ stage: "questions" as const, page: 2, reason: "No questions." }];
    expect(await activity(t, [{ number: 1, questions: ["New?"] }], { refused })).toMatchObject({ ok: true });
    const view = (await t.call("GET", "purim")).json;
    const p = view.pages[1];
    expect(p.questions).toEqual(["New?"]);
    expect(p.approved).toBe(false);
    expect(p.image.stale).toBe(false);
    expect(p.coloring.stale).toBe(false);
    expect(p.scene.forText).toBe(p.textHash);
    expect(view.pages[2].approved).toBe(true);
    expect(view.run.refused).toEqual(refused);
  });

  it("leaves a stale picture stale", async () => {
    const stale = drawn(1);
    if (stale.image) stale.image.forText = "00000000";
    const t = await setup([stale]);
    await t.run({});
    await activity(t, [{ number: 1, questions: ["New?"] }]);
    expect((await t.book()).pages[0].image?.forText).toBe("00000000");
  });

  it("leaves a page the admin changed during the run alone", async () => {
    const t = await setup([page(1)]);
    await t.run({});
    const during = async () => {
      await t.call("PUT", "purim/pages/1", { title: "Page 1", text: ["Words of page 1."], questions: ["Mine?"] });
    };
    await activity(t, [{ number: 1, questions: ["New?"] }], { during });
    expect((await t.book()).pages[0].questions).toEqual(["Mine?"]);
  });
});

describe("page words", () => {
  const put = (t: Setup, text: string, questions: string[]) =>
    t.call("PUT", "purim/pages/1", { title: "Page 1", text: [text], questions });

  it("keeps the picture current when only the questions change", async () => {
    const t = await setup([drawn(1)]);
    const r = await put(t, "Words of page 1.", ["Why?"]);
    expect(r.json.pages[0]).toMatchObject({ approved: false, image: { stale: false } });
    expect(r.json.pages[0].scene.forText).toBe(r.json.pages[0].textHash);
  });

  it("makes the picture stale when the text changes too", async () => {
    const t = await setup([drawn(1)]);
    const r = await put(t, "Other words.", ["Why?"]);
    expect(r.json.pages[0]).toMatchObject({ approved: false, image: { stale: true } });
  });
});
