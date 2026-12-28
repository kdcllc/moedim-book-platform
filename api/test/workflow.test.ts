// The workflow pieces with fakes: the orchestrator generator over a mocked Durable context, the client wrapper,
// the workspace bridge and cost sync on fs stores, and runStage/finishRun with a fake pipeline.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DurableClient, OrchestrationContext } from "durable-functions";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import type { OrderRecord, Stores } from "../src/ports.js";
import { type ActivityDeps, type FinishInput, finishRun, runStage } from "../src/workflow/activities.js";
import { createWorkflow } from "../src/workflow/client.js";
import { ledgerSpent, mapCallLine, syncCosts } from "../src/workflow/costs.js";
import { familyRun, kindMessage } from "../src/workflow/orchestrator.js";
import { hydrate, persist, workspaceDir } from "../src/workflow/workspace.js";
import { cleanTempRoots, dec, enc, PEOPLE, PNG, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

// ------------------------------------------------------------------ orchestrator

interface Call {
  kind: "retry" | "plain";
  name: string;
  input: any;
}

/** Drives the generator; `fail` names the activity whose yield throws. */
function drive(opts: { fail?: { name: string; error: unknown } } = {}) {
  const calls: Call[] = [];
  const at = new Date("2026-12-01T12:34:56.000Z");
  const context = {
    df: {
      getInput: () => ({ orderId: "fam-aaaaaaaa", req: { until: "book", capUsd: 5 } }),
      instanceId: "fam-aaaaaaaa-inst",
      currentUtcDateTime: at,
      callActivityWithRetry: (name: string, _retry: unknown, input: unknown) => ({ kind: "retry", name, input }),
      callActivity: (name: string, input: unknown) => ({ kind: "plain", name, input }),
    },
  } as unknown as OrchestrationContext;
  const gen = familyRun(context);
  let step = gen.next();
  let sent: unknown;
  let result: unknown;
  while (!step.done) {
    const task = step.value as unknown as Call;
    calls.push(task);
    if (opts.fail && task.name === opts.fail.name) {
      step = gen.throw(opts.fail.error);
    } else {
      sent = task.name === "runStage" ? { ok: true, status: "done", error: null } : undefined;
      step = gen.next(sent as never);
    }
  }
  result = step.value;
  return { calls, result };
}

describe("familyRun orchestrator", () => {
  it("success: runStage with the input and instanceId, then finishRun ok with the stage status and the orchestration's time", () => {
    const { calls, result } = drive();
    expect(calls.map((c) => c.name)).toEqual(["runStage", "finishRun"]);
    expect(calls[0]!.kind).toBe("retry");
    expect(calls[0]!.input).toEqual({
      orderId: "fam-aaaaaaaa",
      req: { until: "book", capUsd: 5 },
      instanceId: "fam-aaaaaaaa-inst",
    });
    expect(calls[1]!.input).toEqual({
      orderId: "fam-aaaaaaaa",
      ok: true,
      status: "done",
      error: null,
      at: "2026-12-01T12:34:56.000Z",
      instanceId: "fam-aaaaaaaa-inst",
    });
    expect(result).toEqual({ ok: true, status: "done" });
  });

  it("failure: finishRun with ok false, one line of error and no stack; the orchestration still returns", () => {
    const e = new Error("the book stage failed: boom\n    at stage (/srv/app/x.js:1:1)");
    const { calls, result } = drive({ fail: { name: "runStage", error: e } });
    expect(calls.map((c) => c.name)).toEqual(["runStage", "finishRun"]);
    const fin = calls[1]!.input as FinishInput;
    expect(fin.ok).toBe(false);
    expect(fin.status).toBeNull();
    expect(fin.error).toBe("the book stage failed: boom");
    expect(JSON.stringify(fin)).not.toContain("/srv/app");
    expect(result).toEqual({ ok: false, status: null });
  });

  it("kindMessage keeps the first non-empty line, bounds it at 300 characters and has a default", () => {
    expect(kindMessage(new Error("\n\n  first line  \nsecond"))).toBe("first line");
    expect(kindMessage("x".repeat(500))).toHaveLength(300);
    expect(kindMessage(undefined)).toBe("the run failed");
    expect(kindMessage(new Error(""))).toBe("the run failed");
  });
});

// ------------------------------------------------------------------ client

function fakeClient(over: Partial<Record<"startNew" | "getStatus", (...a: any[]) => any>> = {}) {
  const calls: any[] = [];
  const client = {
    startNew: async (...a: any[]) => {
      calls.push(a);
      return over.startNew ? over.startNew(...a) : a[1].instanceId;
    },
    getStatus: over.getStatus ?? (async () => undefined),
  } as unknown as DurableClient;
  return { client, calls };
}

describe("createWorkflow", () => {
  it("start launches familyRun with an instance id built from the order id and a compact timestamp", async () => {
    const { client, calls } = fakeClient();
    const r = await createWorkflow(client).start("fam-aaaaaaaa", { until: "sheets", capUsd: 3 });
    expect(r.instanceId).toMatch(/^fam-aaaaaaaa-\d{8}T\d{9}$/);
    expect(calls[0][0]).toBe("familyRun");
    expect(calls[0][1]).toEqual({
      instanceId: r.instanceId,
      input: { orderId: "fam-aaaaaaaa", req: { until: "sheets", capUsd: 3 } },
    });
  });

  it("maps runtime statuses: running-like, Completed, failed-like, and anything else is unknown, and a transient error keeps it running", async () => {
    const map = async (runtimeStatus: string | undefined, throws = false) => {
      const { client } = fakeClient({
        getStatus: async () => {
          if (throws) throw new Error("no host");
          return runtimeStatus === undefined ? undefined : { runtimeStatus };
        },
      });
      return createWorkflow(client).status("i");
    };
    for (const s of ["Running", "Pending", "ContinuedAsNew"]) expect(await map(s), s).toBe("running");
    expect(await map("Completed")).toBe("done");
    for (const s of ["Failed", "Terminated", "Canceled"]) expect(await map(s), s).toBe("failed");
    expect(await map("Suspended")).toBe("unknown");
    expect(await map(undefined)).toBe("unknown");
    expect(await map("Running", true)).toBe("running"); // transient getStatus error
  });
});

// ------------------------------------------------------------------ cost mapping and sync

describe("mapCallLine", () => {
  it("maps claude and image calls, keeps ok and refused, folds every other outcome into error, copies no text", () => {
    expect(
      mapCallLine("fam-aaaaaaaa", {
        at: "t",
        kind: "claude",
        model: "m",
        inputTokens: 10,
        outputTokens: 2,
        latencyMs: 40,
        outcome: "ok",
        costUsd: 0.25,
        error: "SECRET PROMPT",
      }),
    ).toEqual({
      orderId: "fam-aaaaaaaa",
      at: "t",
      kind: "claude",
      model: "m",
      latencyMs: 40,
      outcome: "ok",
      usd: 0.25,
      inputTokens: 10,
      outputTokens: 2,
    });
    expect(
      mapCallLine("fam-aaaaaaaa", {
        at: "t",
        kind: "image-edit",
        model: null,
        latencyMs: "x",
        outcome: "invalid",
        costUsd: 0.5,
      }),
    ).toEqual({
      orderId: "fam-aaaaaaaa",
      at: "t",
      kind: "image",
      model: null,
      latencyMs: null,
      outcome: "error",
      usd: 0.5,
      images: 1,
    });
    expect(
      mapCallLine("fam-aaaaaaaa", { kind: "image-generate", images: 2, outcome: "refused", costUsd: 1 }),
    ).toMatchObject({ kind: "image", images: 2, outcome: "refused" });
  });

  it("returns null for lines that are not a call", () => {
    for (const v of [null, 5, "x", {}, { kind: "other" }]) expect(mapCallLine("fam-aaaaaaaa", v)).toBeNull();
  });
});

describe("syncCosts / ledgerSpent", () => {
  const setup = () => {
    const root = tempRoot();
    const dir = path.join(root, "ws");
    mkdirSync(path.join(dir, "orders-work", "fam-aaaaaaaa"), { recursive: true });
    return {
      stores: createFsStores(path.join(root, "data")),
      dir,
      calls: path.join(dir, "orders-work", "fam-aaaaaaaa", "calls.jsonl"),
    };
  };
  const line = (n: number) =>
    JSON.stringify({
      at: `2026-12-01T12:00:0${n}Z`,
      kind: "claude",
      model: "m",
      inputTokens: n,
      outputTokens: 1,
      latencyMs: 1,
      outcome: "ok",
      costUsd: 0.1 * n,
    });

  it("copies new complete lines once and skips already-copied entries on the next sync", async () => {
    const { stores, dir, calls } = setup();
    writeFileSync(calls, [line(1), line(2)].join("\n") + "\n");
    expect(await syncCosts(stores, "fam-aaaaaaaa", dir)).toBe(2);
    expect(await syncCosts(stores, "fam-aaaaaaaa", dir)).toBe(0);
    writeFileSync(calls, [line(1), line(2), line(3)].join("\n") + "\n" + line(4).slice(0, 20)); // the last line is still being written
    expect(await syncCosts(stores, "fam-aaaaaaaa", dir)).toBe(1);
    const all = await stores.costs.listByOrder("fam-aaaaaaaa");
    expect(all.map((e) => e.inputTokens)).toEqual([1, 2, 3]);
    expect(JSON.parse(dec((await stores.files.get("work", "fam-aaaaaaaa", "cost-sync.json"))!.bytes))).toEqual({
      lines: 3,
    });
  });

  it("an unreadable line is skipped and not retried; a missing file adds nothing", async () => {
    const { stores, dir, calls } = setup();
    expect(await syncCosts(stores, "fam-aaaaaaaa", path.join(dir, "nowhere"))).toBe(0);
    writeFileSync(calls, [line(1), "{broken", "", line(2)].join("\n") + "\n");
    expect(await syncCosts(stores, "fam-aaaaaaaa", dir)).toBe(2);
    expect(await syncCosts(stores, "fam-aaaaaaaa", dir)).toBe(0);
  });

  it("ledgerSpent reads spentUsd and is 0 when missing or invalid", async () => {
    const { dir } = setup();
    expect(await ledgerSpent(dir, "fam-aaaaaaaa")).toBe(0);
    const f = path.join(dir, "orders-work", "fam-aaaaaaaa", "ledger.json");
    writeFileSync(f, JSON.stringify({ spentUsd: 2.5 }));
    expect(await ledgerSpent(dir, "fam-aaaaaaaa")).toBe(2.5);
    writeFileSync(f, "not json");
    expect(await ledgerSpent(dir, "fam-aaaaaaaa")).toBe(0);
  });
});

// ------------------------------------------------------------------ workspace

/** A small stored base book (version 1.0.0, one picture in the pool); orders pin it with BASE. */
const BASE = { baseBookVersion: "1.0.0" };
async function seedBase(stores: Stores): Promise<void> {
  const book = { title: "Foundation", version: "1.0.0", pages: [{ number: 1, image: { file: "images/f.png" } }] };
  await stores.files.put("books", "hanukkah", "v/1.0.0/book.json", enc(JSON.stringify(book)), "application/json");
  await stores.files.put("books", "hanukkah", "pool/images/f.png", PNG, "image/png");
}

describe("workspace hydrate / persist", () => {
  it("hydrate rebuilds the layout the pipeline reads and records what it wrote", async () => {
    const stores = createFsStores(tempRoot());
    await seedBase(stores);
    const order = await seedOrder(stores, {
      id: "fam-aaaaaaaa",
      family: { people: PEOPLE, titleLine: "The Tests" },
      ...BASE,
    });
    await stores.files.put("photos", order.id, "ima/1.png", PNG, "image/png");
    await stores.files.put("work", order.id, "state.json", enc('{"status":"x"}'), "application/json");
    await stores.files.put("orders", order.id, "images/p3.jpg", PNG, "image/jpeg");
    await stores.files.put("pdf", order.id, "book.pdf", enc("%PDF"), "application/pdf");
    const dir = path.join(tempRoot(), "ws");
    const manifest = await hydrate(stores, order, dir, { cacheDir: path.join(tempRoot(), "pool") });
    const fam = JSON.parse(readFileSync(path.join(dir, "family-test", order.id, "family.json"), "utf8"));
    expect(fam).toEqual({ consent: true, people: PEOPLE, titleLine: "The Tests", baseBook: "hanukkah" });
    expect(existsSync(path.join(dir, "family-test", order.id, "photos", "ima", "1.png"))).toBe(true);
    expect(readFileSync(path.join(dir, "orders-work", order.id, "state.json"), "utf8")).toBe('{"status":"x"}');
    expect(existsSync(path.join(dir, "public", "orders", order.id, "images", "p3.jpg"))).toBe(true);
    expect(existsSync(path.join(dir, "orders-work", order.id, "book.pdf"))).toBe(false); // not brought back
    expect(JSON.parse(readFileSync(path.join(dir, "public", "book", "book.json"), "utf8")).title).toBe("Foundation");
    expect(existsSync(path.join(dir, "public", "images", "f.png"))).toBe(true); // the stored base book's picture
    expect([...manifest.keys()].sort()).toEqual([
      `orders-work/${order.id}/state.json`,
      `public/orders/${order.id}/images/p3.jpg`,
    ]);
  });

  it("hydrate empties a leftover folder and refuses an order without a saved family", async () => {
    const stores = createFsStores(tempRoot());
    await seedBase(stores);
    const order = await seedOrder(stores, { id: "fam-aaaaaaaa", ...BASE });
    const dir = path.join(tempRoot(), "ws");
    const cacheDir = path.join(tempRoot(), "pool");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "stale.txt"), "old");
    await hydrate(stores, order, dir, { cacheDir });
    expect(existsSync(path.join(dir, "stale.txt"))).toBe(false);
    await expect(hydrate(stores, { ...order, family: null }, dir, { cacheDir })).rejects.toThrow("family is not saved");
  });

  it("persist uploads only new or changed files, with content types; never photos, family.json or the foundation", async () => {
    const stores = createFsStores(tempRoot());
    await seedBase(stores);
    const order = await seedOrder(stores, { id: "fam-aaaaaaaa", ...BASE });
    await stores.files.put("work", order.id, "state.json", enc('{"a":1}'), "application/json");
    const dir = path.join(tempRoot(), "ws");
    const manifest = await hydrate(stores, order, dir, { cacheDir: path.join(tempRoot(), "pool") });
    expect(await persist(stores, order.id, dir, manifest)).toBe(0); // nothing changed
    const work = path.join(dir, "orders-work", order.id);
    writeFileSync(path.join(work, "state.json"), '{"a":22}');
    mkdirSync(path.join(work, "images"), { recursive: true });
    writeFileSync(path.join(work, "images", "p3.png"), PNG);
    writeFileSync(path.join(work, "calls.jsonl"), "{}\n");
    writeFileSync(path.join(work, "book.pdf"), "%PDF-new");
    writeFileSync(path.join(work, "scratch.tmp"), "skip me");
    mkdirSync(path.join(dir, "public", "orders", order.id, "images"), { recursive: true });
    writeFileSync(path.join(dir, "public", "orders", order.id, "images", "p3.jpg"), PNG);
    expect(await persist(stores, order.id, dir, manifest)).toBe(5);
    expect(dec((await stores.files.get("work", order.id, "state.json"))!.bytes)).toBe('{"a":22}');
    expect((await stores.files.get("work", order.id, "calls.jsonl"))!.file.contentType).toBe("application/x-ndjson");
    expect((await stores.files.get("work", order.id, "images/p3.png"))!.file.contentType).toBe("image/png");
    expect(await stores.files.get("work", order.id, "book.pdf")).toBeNull(); // the pdf has its own area
    expect(dec((await stores.files.get("pdf", order.id, "book.pdf"))!.bytes)).toBe("%PDF-new");
    expect(await stores.files.get("work", order.id, "scratch.tmp")).toBeNull();
    expect((await stores.files.get("orders", order.id, "images/p3.jpg"))!.file.contentType).toBe("image/jpeg");
    expect(await stores.files.list("photos", order.id)).toEqual([]);
    expect((await stores.files.list("work", order.id)).some((f) => /family\.json|public\//.test(f.path))).toBe(false);
    // a second persist sends nothing; a rewrite with a new mtime sends just that file
    expect(await persist(stores, order.id, dir, manifest)).toBe(0);
    const f = path.join(work, "images", "p3.png");
    utimesSync(f, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect(await persist(stores, order.id, dir, manifest)).toBe(1);
  });
});

// ------------------------------------------------------------------ activities with a fake pipeline

const CALL_LINE = JSON.stringify({
  at: "2026-12-01T12:00:00Z",
  kind: "claude",
  model: "m",
  inputTokens: 5,
  outputTokens: 1,
  latencyMs: 3,
  outcome: "ok",
  costUsd: 0.4,
});

type Fake = NonNullable<ActivityDeps["run"]>;
async function stageSetup(
  runImpl: (
    dir: string,
    orderId: string,
  ) => Promise<{ exitCode: number; summary?: string }> | { exitCode: number; summary?: string },
  over: Partial<OrderRecord> = {},
) {
  const root = tempRoot();
  const stores = createFsStores(path.join(root, "data"));
  await seedBase(stores);
  const wsRoot = path.join(root, "ws");
  const now = "2026-12-01T12:00:00.000Z";
  const order = await seedOrder(stores, {
    id: "fam-aaaaaaaa",
    ...BASE,
    run: {
      state: "running",
      status: null,
      until: "book",
      startedAt: now,
      finishedAt: null,
      redoPages: null,
      capUsd: 5,
      spentUsd: 0,
      error: null,
      instanceId: "inst-1",
    },
    ...over,
  });
  const seen: Array<{ opts: any; deps: any }> = [];
  const run = (async (opts: any, deps: any) => {
    seen.push({ opts, deps });
    return runImpl(deps.repoRoot, opts.orderId);
  }) as unknown as Fake;
  const deps: ActivityDeps = {
    stores,
    run,
    env: { REQUESTS_PER_MINUTE: "6000", FAMILY_ORDER_CAP: "20" },
    workspaceRoot: wsRoot,
    poolCacheDir: path.join(root, "pool"),
    persistEveryMs: 60_000,
    now: () => new Date("2026-12-01T13:00:00Z"),
  };
  return { stores, deps, wsRoot, seen, order };
}
const writeWork = (dir: string, id: string, name: string, text: string) => {
  const f = path.join(dir, "orders-work", id, name);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
};

describe("runStage", () => {
  it("runs the pipeline on a hydrated workspace, saves results and costs, closes the record and removes the temp dir", async () => {
    const { stores, deps, wsRoot, seen } = await stageSetup((dir, id) => {
      writeWork(dir, id, "state.json", JSON.stringify({ status: "done" }));
      writeWork(dir, id, "calls.jsonl", CALL_LINE + "\n");
      writeWork(dir, id, "ledger.json", JSON.stringify({ spentUsd: 0.4 }));
      writeWork(dir, id, "book.json", "{}");
      return { exitCode: 0, summary: "ok" };
    });
    const r = await runStage(
      { orderId: "fam-aaaaaaaa", req: { until: "book", capUsd: 5, redo: { pages: [3, 4] } }, instanceId: "inst-1" },
      deps,
    );
    expect(r).toEqual({ ok: true, status: "done", error: null });
    expect(seen[0]!.opts).toMatchObject({ orderId: "fam-aaaaaaaa", cap: 5, stopAfter: undefined, redo: "pages=3,4" });
    expect(seen[0]!.opts.folder).toBe(path.join(wsRoot, "fam-aaaaaaaa", "family-test", "fam-aaaaaaaa"));
    expect(await stores.files.get("work", "fam-aaaaaaaa", "state.json")).not.toBeNull();
    expect((await stores.costs.listByOrder("fam-aaaaaaaa")).map((e) => e.usd)).toEqual([0.4]);
    const o = (await stores.orders.get("fam-aaaaaaaa"))!;
    expect(o.run).toMatchObject({
      state: "done",
      status: "done",
      error: null,
      spentUsd: 0.4,
      finishedAt: "2026-12-01T13:00:00.000Z",
    });
    expect(existsSync(workspaceDir("fam-aaaaaaaa", wsRoot))).toBe(false);
  });

  it("heals a running record whose start-time instanceId write gave up, so it is not left without an instance", async () => {
    const { stores, deps } = await stageSetup(
      (dir, id) => {
        writeWork(dir, id, "state.json", JSON.stringify({ status: "done" }));
        return { exitCode: 0, summary: "ok" };
      },
      {
        run: {
          state: "running",
          status: null,
          until: "book",
          startedAt: "2026-12-01T12:00:00.000Z",
          finishedAt: null,
          redoPages: null,
          capUsd: 5,
          spentUsd: 0,
          error: null,
          instanceId: null,
        },
      },
    );
    let seenInstance: string | null | undefined;
    const inner = deps.run!;
    deps.run = (async (o: any, d: any) => {
      seenInstance = (await stores.orders.get("fam-aaaaaaaa"))!.run.instanceId;
      return inner(o, d);
    }) as typeof deps.run;
    await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-9" }, deps);
    expect(seenInstance).toBe("inst-9"); // stored before the pipeline ran
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({ state: "done", instanceId: "inst-9" });
  });

  it("a record that is not running, or is another instance's, is superseded: no pipeline call, no write", async () => {
    for (const [over, inst] of [
      [
        {
          run: {
            state: "stopped",
            status: "stopped after sheets",
            until: "book",
            startedAt: null,
            finishedAt: "2026-12-01T12:30:00.000Z",
            redoPages: null,
            capUsd: 5,
            spentUsd: 0,
            error: null,
            instanceId: "inst-1",
          },
        },
        "inst-1",
      ],
      [{}, "inst-other"],
    ] as const) {
      const { stores, deps, seen } = await stageSetup(() => ({ exitCode: 0 }), over as Partial<OrderRecord>);
      const before = JSON.stringify((await stores.orders.get("fam-aaaaaaaa"))!.run);
      const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: inst }, deps);
      expect(r).toEqual({ ok: false, status: "superseded", error: null });
      expect(seen).toHaveLength(0);
      expect(JSON.stringify((await stores.orders.get("fam-aaaaaaaa"))!.run)).toBe(before);
    }
  });

  it("a superseded runStage result does not make finishRun overwrite a record that is already done", async () => {
    const { stores, deps } = await stageSetup(() => ({ exitCode: 0 }), {
      run: {
        state: "done",
        status: "done",
        until: "book",
        startedAt: "2026-12-01T12:00:00.000Z",
        finishedAt: "2026-12-01T12:30:00.000Z",
        redoPages: null,
        capUsd: 5,
        spentUsd: 0.4,
        error: null,
        instanceId: "inst-1",
      },
    });
    const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps);
    expect(r.status).toBe("superseded");
    await finishRun(
      {
        orderId: "fam-aaaaaaaa",
        ok: r.ok,
        status: r.status,
        error: r.error,
        at: "2026-12-01T14:00:00.000Z",
        instanceId: "inst-1",
      },
      deps,
    );
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({
      state: "done",
      status: "done",
      error: null,
      finishedAt: "2026-12-01T12:30:00.000Z",
    });
  });

  it("maps until to --stop-after", async () => {
    for (const [until, stopAfter] of [
      ["descriptions", "descriptions"],
      ["sheets", "sheets"],
      ["book", undefined],
    ] as const) {
      const { deps, seen } = await stageSetup((dir, id) => {
        writeWork(dir, id, "state.json", '{"status":"done"}');
        return { exitCode: 0 };
      });
      await runStage({ orderId: "fam-aaaaaaaa", req: { until }, instanceId: "inst-1" }, deps);
      expect(seen[0]!.opts.stopAfter, until).toBe(stopAfter);
      expect(seen[0]!.opts.redo).toBeUndefined();
    }
  });

  it("a pause is returned, not thrown: state stopped, no error text", async () => {
    const { stores, deps } = await stageSetup((dir, id) => {
      writeWork(dir, id, "state.json", '{"status":"stopped after sheets"}');
      return { exitCode: 3, summary: "paused in /tmp/ws" };
    });
    const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "sheets" }, instanceId: "inst-1" }, deps);
    expect(r).toEqual({ ok: false, status: "stopped after sheets", error: null });
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({
      state: "stopped",
      status: "stopped after sheets",
      error: null,
    });
  });

  it("the spend cap is returned with a plain message and a stopped record", async () => {
    const { stores, deps } = await stageSetup((dir, id) => {
      writeWork(dir, id, "state.json", '{"status":"stopped: spend cap"}');
      return { exitCode: 3 };
    });
    const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps);
    expect(r).toEqual({
      ok: false,
      status: "stopped: spend cap",
      error: "The spending limit for this book was reached.",
    });
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({
      state: "stopped",
      error: "The spending limit for this book was reached.",
    });
  });

  it("a failed validation or PDF is returned as failed, not thrown", async () => {
    for (const status of ["validation failed", "pdf failed"]) {
      const { stores, deps } = await stageSetup((dir, id) => {
        writeWork(dir, id, "state.json", JSON.stringify({ status }));
        return { exitCode: 1, summary: "line one\nline two" };
      });
      const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps);
      expect(r).toEqual({ ok: false, status, error: "line one" });
      expect((await stores.orders.get("fam-aaaaaaaa"))!.run.state).toBe("failed");
    }
  });

  it("an unknown failure throws (so Durable retries), still saves costs and removes the temp dir", async () => {
    const { stores, deps, wsRoot } = await stageSetup((dir, id) => {
      writeWork(dir, id, "calls.jsonl", CALL_LINE + "\n");
      return { exitCode: 1, summary: "the model said no" };
    });
    await expect(
      runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps),
    ).rejects.toThrow("the book stage failed: the model said no");
    expect(await stores.costs.listByOrder("fam-aaaaaaaa")).toHaveLength(1); // paid calls are never lost
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run.state).toBe("running"); // not closed: the retry continues
    expect(existsSync(workspaceDir("fam-aaaaaaaa", wsRoot))).toBe(false);
  });

  it("a pipeline that throws is rethrown with the stage name and the temp dir is removed", async () => {
    const { deps, wsRoot } = await stageSetup(() => {
      throw new Error("socket hang up\n    at stack");
    });
    await expect(
      runStage({ orderId: "fam-aaaaaaaa", req: { until: "sheets" }, instanceId: "inst-1" }, deps),
    ).rejects.toThrow("the characters stage stopped unexpectedly: socket hang up");
    expect(existsSync(workspaceDir("fam-aaaaaaaa", wsRoot))).toBe(false);
  });

  it("temp dir removed even when saving fails", async () => {
    const { stores, deps, wsRoot } = await stageSetup((dir, id) => {
      writeWork(dir, id, "state.json", '{"status":"done"}');
      return { exitCode: 0 };
    });
    const put = stores.files.put.bind(stores.files);
    stores.files.put = async (area, id, p, b, t) => {
      if (p === "state.json") throw new Error("disk full");
      return put(area, id, p, b, t);
    };
    await expect(
      runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps),
    ).rejects.toThrow("could not save its results: disk full");
    expect(existsSync(workspaceDir("fam-aaaaaaaa", wsRoot))).toBe(false);
  });

  it("an unknown order or one without a family returns a failure without running the pipeline", async () => {
    const a = await stageSetup(() => ({ exitCode: 0 }));
    expect(await runStage({ orderId: "fam-bbbbbbbb", req: { until: "book" } }, a.deps)).toEqual({
      ok: false,
      status: "failed",
      error: "The order was not found.",
    });
    const b = await stageSetup(() => ({ exitCode: 0 }), { family: null });
    const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, b.deps);
    expect(r).toEqual({ ok: false, status: "failed", error: "The family is not saved yet." });
    expect(b.seen).toHaveLength(0);
    expect((await b.stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({
      state: "failed",
      error: "The family is not saved yet.",
    });
  });

  it("leaves a record of another instance alone", async () => {
    const { stores, deps } = await stageSetup((dir, id) => {
      writeWork(dir, id, "state.json", '{"status":"done"}');
      return { exitCode: 0 };
    });
    const r = await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-OTHER" }, deps);
    expect(r.status).toBe("superseded");
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run.state).toBe("running");
  });

  it("saves periodically while the pipeline runs", async () => {
    const { stores, deps } = await stageSetup(async (dir, id) => {
      writeWork(dir, id, "partial.json", "{}");
      writeWork(dir, id, "calls.jsonl", CALL_LINE + "\n");
      await new Promise((r) => setTimeout(r, 400));
      const mid = (await stores.files.list("work", id)).map((f) => f.path);
      expect(mid).toContain("partial.json");
      expect(await stores.costs.listByOrder(id)).toHaveLength(1);
      writeWork(dir, id, "state.json", '{"status":"done"}');
      return { exitCode: 0 };
    });
    deps.persistEveryMs = 50;
    expect((await runStage({ orderId: "fam-aaaaaaaa", req: { until: "book" }, instanceId: "inst-1" }, deps)).ok).toBe(
      true,
    );
    expect(await stores.costs.listByOrder("fam-aaaaaaaa")).toHaveLength(1); // not repeated by the final sync
  });
});

describe("finishRun", () => {
  it("failure: the record becomes failed with the one-line error, the cost sum and the given time", async () => {
    const { stores, deps } = await stageSetup(() => ({ exitCode: 0 }));
    await stores.costs.add({
      orderId: "fam-aaaaaaaa",
      at: "t",
      kind: "claude",
      model: null,
      latencyMs: null,
      outcome: "ok",
      usd: 0.75,
    });
    const input: FinishInput = {
      orderId: "fam-aaaaaaaa",
      ok: false,
      status: null,
      error: "the book stage failed: x",
      at: "2026-12-01T14:00:00.000Z",
      instanceId: "inst-1",
    };
    await finishRun(input, deps);
    expect((await stores.orders.get("fam-aaaaaaaa"))!.run).toMatchObject({
      state: "failed",
      error: "the book stage failed: x",
      spentUsd: 0.75,
      finishedAt: "2026-12-01T14:00:00.000Z",
      status: null,
    });
  });

  it("repeating it changes nothing (keeps the first finish time) and a record of another instance is skipped", async () => {
    const { stores, deps } = await stageSetup(() => ({ exitCode: 0 }));
    const input: FinishInput = {
      orderId: "fam-aaaaaaaa",
      ok: true,
      status: "done",
      error: null,
      at: "2026-12-01T14:00:00.000Z",
      instanceId: "inst-1",
    };
    await finishRun(input, deps);
    await finishRun({ ...input, at: "2026-12-01T15:00:00.000Z" }, deps);
    const run = (await stores.orders.get("fam-aaaaaaaa"))!.run;
    expect(run).toMatchObject({ state: "done", finishedAt: "2026-12-01T14:00:00.000Z" });
    const other = await stageSetup(() => ({ exitCode: 0 }));
    await finishRun({ ...input, instanceId: "inst-OTHER" }, other.deps);
    expect((await other.stores.orders.get("fam-aaaaaaaa"))!.run.state).toBe("running");
    await expect(finishRun({ ...input, orderId: "fam-bbbbbbbb" }, other.deps)).resolves.toBeUndefined(); // gone order: nothing to do
  });
});
