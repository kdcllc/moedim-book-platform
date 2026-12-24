// The book run on fakes: the activity over fs stores with a fake stage function, the merge, costs, cap and retries.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { OrchestrationContext } from "durable-functions";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { textHash } from "../src/pipeline.js";
import { type BookProjectRecord, type BookRunRequest, ConflictError, type Stores } from "../src/ports.js";
import { type BookActivityDeps, finishBookRun, runBookStageActivity } from "../src/workflow/book-activities.js";
import { bookRun } from "../src/workflow/book-orchestrator.js";
import { createWorkflow } from "../src/workflow/client.js";
import { bookRecord, cleanTempRoots, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

type Run = NonNullable<BookActivityDeps["run"]>;
type Args = Parameters<Run>[0];
type Deps = NonNullable<Parameters<Run>[1]>;
// biome-ignore lint/style/useNamingConvention: environment variable names
const ENV = { ANTHROPIC_FOUNDRY_API_KEY: "k", AZURE_IMAGE_API_KEY: "k", AZURE_IMAGE_ENDPOINT: "https://x.test" };
const AT = "2026-12-01T12:00:00.000Z";

async function setup(over: Partial<BookProjectRecord> = {}, instance = "inst-1") {
  const root = tempRoot();
  const stores = createFsStores(root);
  const run = bookRecord("purim", { ...over });
  run.run = { ...run.run, state: "running", instanceId: instance, startedAt: AT };
  await stores.books.create(run);
  return { stores, root, ws: path.join(root, "ws") };
}
const deps = (stores: Stores, ws: string, run: Run): BookActivityDeps => ({
  stores,
  run,
  env: ENV,
  workspaceRoot: ws,
  now: () => new Date(AT),
});
const input = (req: Partial<BookRunRequest> = {}) => ({
  bookId: "purim",
  req: { stage: "pictures", ...req } as BookRunRequest,
  instanceId: "inst-1",
});
const page = (n: number, extra: Record<string, unknown> = {}) =>
  ({
    number: n,
    title: `P${n}`,
    text: [`Words ${n}`],
    references: [],
    source: "draft",
    approved: true,
    approvedHash: null,
    scene: { prompt: "p", alt: "a", cast: [], forText: "x" },
    image: null,
    coloring: null,
    ...extra,
  }) as BookProjectRecord["pages"][number];
/** One paid call: a ledger line in the run's folder, announced like the engine does. */
function pay(args: Args, d: Deps, usd: number, outcome = "ok"): Promise<void> | void {
  const file = path.join(args.dir, "draft", "calls.jsonl");
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ kind: "claude", outcome, costUsd: usd, model: "m" })}\n`);
  return d.onCost?.();
}
describe("bookRun activity", () => {
  it("sends the engine's log lines, with the book and stage, to the run log", async () => {
    const { stores, ws } = await setup({ pages: [page(0)] });
    const lines: string[] = [];
    const run: Run = async (_args, d) => {
      d.log?.("pictures page 0: error: HTTP 404 from the image service");
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    await runBookStageActivity(input(), { ...deps(stores, ws, run), log: (l) => lines.push(l) });
    expect(lines).toEqual(["book purim pictures: pictures page 0: error: HTTP 404 from the image service"]);
  });

  it("runs each stage to done and merges its changes into the record", async () => {
    const { stores, ws } = await setup({
      pages: [page(0), page(1)],
      cast: [{ id: "a", description: "d", main: true, sheet: null, sheetApproved: false, previousSheet: null }],
    });
    const changes: Record<string, Record<string, unknown>> = {
      outline: { outline: [{ number: 1, title: "T", summary: "S", references: [] }] },
      drafts: {
        pages: [
          { number: 2, title: "P2", text: ["w"], references: [], source: "draft", approved: false, approvedHash: null },
        ],
      },
      setup: {
        style: { imageStyle: "i", coloringStyle: "c", promptRules: [] },
        glossary: [{ term: "t", definition: "d" }],
      },
      sheets: { cast: [{ id: "a", sheet: "a-12345678.png", sheetApproved: false, previousSheet: null }] },
      pictures: {
        pages: [
          {
            number: 1,
            image: { file: "p01-12345678.jpg", accepted: false, previous: null, forText: textHash(page(1)) },
          },
        ],
      },
      coloring: {
        pages: [{ number: 1, coloring: { file: "p01-12345678.png", previous: null, forImage: "p01-12345678.jpg" } }],
      },
    };
    for (const stage of Object.keys(changes)) {
      const run: Run = async (args, d) => {
        pay(args, d, 0.01);
        await d.onChange?.(changes[stage]);
        return { status: "done", changes: changes[stage], spentUsd: 0.01 };
      };
      await stores.books
        .get("purim")
        .then((b) =>
          stores.books.put({ ...(b as BookProjectRecord), run: { ...(b as BookProjectRecord).run, state: "running" } }),
        );
      const r = await runBookStageActivity(input({ stage: stage as BookRunRequest["stage"] }), deps(stores, ws, run));
      expect(r).toMatchObject({ ok: true, status: "done" });
    }
    const b = (await stores.books.get("purim")) as BookProjectRecord;
    expect(b.outline).toHaveLength(1);
    expect(b.pages.map((p) => p.number)).toEqual([0, 1, 2]);
    expect(b.style?.imageStyle).toBe("i");
    expect(b.cast[0]?.sheet).toBe("a-12345678.png");
    expect(b.pages[1]?.image?.file).toBe("p01-12345678.jpg");
    expect(b.pages[1]?.coloring?.forImage).toBe("p01-12345678.jpg");
    expect(b.run).toMatchObject({ state: "done", status: "done" });
    expect(await stores.costs.listByOrder("book-purim")).toHaveLength(6); // each call once, under book-<id>
  });

  it("saves what the stage could not make in the run, and the next run starts with none", async () => {
    const { stores, ws } = await setup({ pages: [page(0), page(1)] });
    const refused = [
      {
        stage: "pictures" as const,
        page: 1,
        reason: "Its description holds a word the image service refuses (kill). Reword it and draw it again.",
      },
    ];
    const r = await runBookStageActivity(
      input(),
      deps(stores, ws, async () => ({ status: "done", changes: {}, spentUsd: 0, refused })),
    );
    expect(r).toMatchObject({ ok: true, status: "done", refused });
    await finishBookRun(
      { bookId: "purim", ...r, instanceId: "inst-1" },
      deps(stores, ws, async () => ({ status: "done", changes: {}, spentUsd: 0 })),
    );
    expect(((await stores.books.get("purim")) as BookProjectRecord).run).toMatchObject({ state: "done", refused });
    // a run that makes everything leaves none behind
    const cur = (await stores.books.get("purim")) as BookProjectRecord;
    await stores.books.put({ ...cur, run: { ...cur.run, state: "running", refused: [] } });
    const ok = await runBookStageActivity(
      input(),
      deps(stores, ws, async () => ({ status: "done", changes: {}, spentUsd: 0 })),
    );
    expect(ok.refused).toBeUndefined();
    await finishBookRun(
      { bookId: "purim", ...ok, instanceId: "inst-1" },
      deps(stores, ws, async () => ({ status: "done", changes: {}, spentUsd: 0 })),
    );
    expect(((await stores.books.get("purim")) as BookProjectRecord).run.refused).toEqual([]);
  });

  it("stops at the cap without calling the engine; the cap is the book cap less the lifetime total", async () => {
    const { stores, ws } = await setup({ capUsd: 1 });
    await stores.costs.add({
      orderId: "book-purim",
      at: AT,
      kind: "claude",
      model: null,
      latencyMs: null,
      outcome: "ok",
      usd: 1,
    });
    let called = 0;
    const r = await runBookStageActivity(
      input(),
      deps(stores, ws, async () => {
        called++;
        return { status: "done", changes: {}, spentUsd: 0 };
      }),
    );
    expect(r).toMatchObject({ ok: false, status: "stopped: spend cap" });
    expect(called).toBe(0);
    expect(((await stores.books.get("purim")) as BookProjectRecord).run.state).toBe("stopped");
  });

  it("a second run's cap counts the first run's spending", async () => {
    const { stores, ws } = await setup({ capUsd: 5 });
    const caps: Array<number | undefined> = [];
    const run: Run = async (args, d) => {
      caps.push(args.capUsd);
      pay(args, d, 2);
      return { status: "done", changes: {}, spentUsd: 2 };
    };
    await runBookStageActivity(input(), deps(stores, ws, run));
    const b = (await stores.books.get("purim")) as BookProjectRecord;
    await stores.books.put({ ...b, run: { ...b.run, state: "running" } });
    await runBookStageActivity(input(), deps(stores, ws, run));
    expect(caps).toEqual([5, 3]);
  });

  it("a crash after two items has already stored their files, costs and record changes, and the retry pays only for the third", async () => {
    const { stores, ws } = await setup({ pages: [page(0), page(1), page(2), page(3)] });
    let paid = 0;
    const seen: { files: boolean[]; costs: number; saved: number[] } = { files: [], costs: 0, saved: [] };
    const run: Run = async (args, d) => {
      for (const p of args.project.pages as BookProjectRecord["pages"]) {
        if (p.image) continue; // finished before: no call, no cost
        paid++;
        const name = `p0${p.number}-aaaaaaaa.jpg`;
        mkdirSync(path.join(args.dir, "draft", "images"), { recursive: true });
        writeFileSync(path.join(args.dir, "draft", "images", name), "x");
        await pay(args, d, 0.5);
        await d.onChange?.({
          pages: [{ number: p.number, image: { file: name, accepted: false, previous: null, forText: textHash(p) } }],
        });
        if (paid === 2) {
          // the crash point: before throwing, look at storage (the final save has not run yet)
          for (const n of [0, 1]) {
            seen.files.push((await stores.files.get("books", "purim", `draft/images/p0${n}-aaaaaaaa.jpg`)) !== null);
          }
          seen.costs = (await stores.costs.listByOrder("book-purim")).length;
          const b = (await stores.books.get("purim")) as BookProjectRecord;
          seen.saved = b.pages.filter((q) => q.image).map((q) => q.number);
          throw new Error("the process died");
        }
      }
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    // page 0 is the cover and is drawn too: items 1 and 2 are pages 0 and 1
    await expect(runBookStageActivity(input(), deps(stores, ws, run))).rejects.toThrow(/stopped unexpectedly/);
    expect(seen).toEqual({ files: [true, true], costs: 2, saved: [0, 1] });
    const r = await runBookStageActivity(input(), deps(stores, ws, run));
    expect(r.ok).toBe(true);
    expect(paid).toBe(4); // the retry paid for the two pages left only
    expect(await stores.costs.listByOrder("book-purim")).toHaveLength(4);
  });

  it("a failed stage is retried, a failed call is logged, and a retry never pays twice", async () => {
    const { stores, ws } = await setup();
    const run: Run = async (args, d) => {
      pay(args, d, 0.25, "error");
      return { status: "failed", changes: {}, spentUsd: 0.25 };
    };
    await expect(runBookStageActivity(input(), deps(stores, ws, run))).rejects.toThrow(/failed/);
    const entries = await stores.costs.listByOrder("book-purim");
    expect(entries).toMatchObject([{ outcome: "error", usd: 0.25 }]);
    expect(((await stores.books.get("purim")) as BookProjectRecord).run.state).toBe("running"); // not closed: Durable retries
  });

  it("does nothing for a superseded instance", async () => {
    const { stores, ws } = await setup({}, "other-inst");
    let called = 0;
    const r = await runBookStageActivity(
      input(),
      deps(stores, ws, async () => {
        called++;
        return { status: "done", changes: {}, spentUsd: 0 };
      }),
    );
    expect(r.status).toBe("superseded");
    expect(called).toBe(0);
    await finishBookRun(
      { bookId: "purim", ok: true, status: "superseded", error: null, instanceId: "inst-1" },
      deps(stores, ws, async () => ({ status: "done", changes: {}, spentUsd: 0 })),
    );
    expect(((await stores.books.get("purim")) as BookProjectRecord).run.state).toBe("running");
  });

  it("keeps an admin's edit made during the run and marks the new picture stale", async () => {
    const { stores, ws } = await setup({ pages: [page(0), page(1)] });
    const oldHash = textHash(page(1));
    const run: Run = async (_args, d) => {
      const b = (await stores.books.get("purim")) as BookProjectRecord;
      const p = b.pages[1];
      if (p) p.text = ["Words the admin typed"];
      await stores.books.put(b);
      await d.onChange?.({
        pages: [{ number: 1, image: { file: "p01-12345678.jpg", accepted: false, previous: null, forText: oldHash } }],
      });
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    await runBookStageActivity(input(), deps(stores, ws, run));
    const p = ((await stores.books.get("purim")) as BookProjectRecord).pages[1];
    expect(p?.text).toEqual(["Words the admin typed"]);
    expect(p?.image?.file).toBe("p01-12345678.jpg");
    expect(p?.image?.forText).not.toBe(textHash(p as never)); // stale
  });

  it("retries the merge on a stale etag and keeps both the run's change and the admin's edit", async () => {
    const { stores, ws } = await setup({ pages: [page(0), page(1)] });
    let thrown = 0;
    const flaky: Stores = {
      ...stores,
      books: {
        ...stores.books,
        get: (id) => stores.books.get(id),
        put: async (b) => {
          if (b.pages[1]?.image && thrown === 0) {
            thrown++;
            // the admin saves first, so the record the run read is stale
            const fresh = (await stores.books.get("purim")) as BookProjectRecord;
            const p = fresh.pages[0];
            if (p) p.title = "Admin title";
            await stores.books.put(fresh);
            throw new ConflictError();
          }
          return stores.books.put(b);
        },
      },
    };
    const run: Run = async (_a, d) => {
      await d.onChange?.({
        pages: [
          {
            number: 1,
            image: { file: "p01-12345678.jpg", accepted: false, previous: null, forText: textHash(page(1)) },
          },
        ],
      });
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    await runBookStageActivity(input(), deps(flaky, ws, run));
    const b = (await stores.books.get("purim")) as BookProjectRecord;
    expect(thrown).toBe(1);
    expect(b.pages[0]?.title).toBe("Admin title");
    expect(b.pages[1]?.image?.file).toBe("p01-12345678.jpg");
  });

  it("does not bring back a page the admin deleted during the run (a drafted page, the cover)", async () => {
    const { stores, ws } = await setup({ pages: [page(0), page(1), page(2)] });
    const run: Run = async (_a, d) => {
      const b = (await stores.books.get("purim")) as BookProjectRecord;
      b.pages = b.pages.filter((p) => p.number === 2);
      await stores.books.put(b);
      const text = {
        title: "T",
        text: ["w"],
        references: [],
        source: "draft" as const,
        approved: false,
        approvedHash: null,
      };
      await d.onChange?.({ pages: [{ number: 1, ...text }] });
      await d.onChange?.({ pages: [{ number: 0, ...text }] });
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    await runBookStageActivity(input(), deps(stores, ws, run));
    expect(((await stores.books.get("purim")) as BookProjectRecord).pages.map((p) => p.number)).toEqual([2]);
  });

  it("does not overwrite the words of a cover the admin added during the run", async () => {
    const { stores, ws } = await setup({ pages: [page(1)] });
    const run: Run = async (_a, d) => {
      const b = (await stores.books.get("purim")) as BookProjectRecord;
      b.pages.unshift(page(0, { text: ["Admin cover words"] }));
      await stores.books.put(b);
      await d.onChange?.({
        pages: [
          {
            number: 0,
            title: "Book",
            text: [],
            references: [],
            source: "draft",
            approved: true,
            approvedHash: textHash({ text: [] }),
          },
        ],
      });
      return { status: "done", changes: {}, spentUsd: 0 };
    };
    await runBookStageActivity(input(), deps(stores, ws, run));
    expect(((await stores.books.get("purim")) as BookProjectRecord).pages[0]?.text).toEqual(["Admin cover words"]);
  });

  it("returns a missing key without calling the engine, and finishBookRun always writes the final record", async () => {
    const { stores, ws } = await setup();
    let called = 0;
    const d = {
      ...deps(stores, ws, async () => {
        called++;
        return { status: "done", changes: {}, spentUsd: 0 };
      }),
      env: {},
    };
    const r = await runBookStageActivity(input({ stage: "outline" }), d);
    expect(r.status).toMatch(/^stopped/);
    expect(called).toBe(0);
    const { stores: s2, ws: w2 } = await setup();
    await finishBookRun(
      { bookId: "purim", ok: false, status: null, error: "boom", at: AT, instanceId: "inst-1" },
      deps(s2, w2, async () => ({ status: "done", changes: {}, spentUsd: 0 })),
    );
    expect(((await s2.books.get("purim")) as BookProjectRecord).run).toMatchObject({
      state: "failed",
      error: "boom",
      finishedAt: AT,
    });
  });
});

describe("bookRun orchestration and client", () => {
  it("retries the stage activity and always finishes", () => {
    const calls: Array<{ kind: string; name: string; input: unknown }> = [];
    const context = {
      df: {
        getInput: () => ({ bookId: "purim", req: { stage: "outline" } }),
        instanceId: "book-purim-1",
        currentUtcDateTime: new Date(AT),
        callActivityWithRetry: (name: string, _r: unknown, input: unknown) => ({ kind: "retry", name, input }),
        callActivity: (name: string, input: unknown) => ({ kind: "plain", name, input }),
      },
    } as unknown as OrchestrationContext;
    const gen = bookRun(context);
    let step = gen.next();
    calls.push(step.value as never);
    step = gen.throw(new Error("boom"));
    calls.push(step.value as never);
    expect(calls.map((c) => c.name)).toEqual(["runBookStage", "finishBookRun"]);
    expect(calls[1]?.input).toMatchObject({ bookId: "purim", ok: false, error: "boom", instanceId: "book-purim-1" });
  });

  it("hands what the stage could not make on to the closing step", () => {
    const refused = [{ stage: "pictures", page: 2, reason: "No." }];
    const context = {
      df: {
        getInput: () => ({ bookId: "purim", req: { stage: "pictures" } }),
        instanceId: "book-purim-1",
        currentUtcDateTime: new Date(AT),
        callActivityWithRetry: (name: string, _r: unknown, input: unknown) => ({ kind: "retry", name, input }),
        callActivity: (name: string, input: unknown) => ({ kind: "plain", name, input }),
      },
    } as unknown as OrchestrationContext;
    const gen = bookRun(context);
    gen.next();
    const finish = gen.next({ ok: true, status: "done", error: null, refused }).value as unknown as { input: unknown };
    expect(finish.input).toMatchObject({ bookId: "purim", ok: true, status: "done", refused });
  });

  it("startBook starts the bookRun orchestration", async () => {
    let started: { name: string; opts: { instanceId: string; input: unknown } } | null = null;
    const w = createWorkflow({
      startNew: async (name: string, opts: never) => {
        started = { name, opts };
        return (opts as { instanceId: string }).instanceId;
      },
    } as never);
    const r = await w.startBook("purim", { stage: "outline" });
    expect(started).toMatchObject({ name: "bookRun" });
    expect(r.instanceId).toMatch(/^book-purim-/);
  });
});
