// run.current on the hosted run record: runStage hands the pipeline an onProgress that writes the item to the order's
// run record (throttled), clears it on every exit, and runViewOf serves it only while the run is really running.
// A fake `run` and fs stores stand in for the pipeline and the cloud; nothing touches the network.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { runViewOf } from "../src/core/order-view.js";
import type { OrderRecord, RunCurrent, Stores } from "../src/ports.js";
import { type ActivityDeps, runStage } from "../src/workflow/activities.js";
import { cleanTempRoots, enc, PNG, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const ID = "fam-aaaaaaaa";
const STARTED = "2026-12-01T12:00:00.000Z";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const item = (index: number, extra: Partial<RunCurrent> = {}): RunCurrent => ({
  step: "descriptions",
  index,
  total: 9,
  label: `Person ${index}`,
  itemStartedAt: "2026-12-01T12:05:00.000Z",
  avgItemMs: null,
  ...extra,
});
const RUNNING = {
  state: "running",
  status: null,
  until: "book",
  startedAt: STARTED,
  finishedAt: null,
  redoPages: null,
  capUsd: 5,
  spentUsd: 0,
  error: null,
  instanceId: "inst-1",
} as OrderRecord["run"];

/** A small stored base book (version 1.0.0, one picture in the pool); orders pin it with BASE. */
const BASE = { baseBookVersion: "1.0.0" };
async function seedBase(stores: Stores): Promise<void> {
  const book = { title: "Foundation", version: "1.0.0", pages: [{ number: 1, image: { file: "images/f.png" } }] };
  await stores.files.put("books", "hanukkah", "v/1.0.0/book.json", enc(JSON.stringify(book)), "application/json");
  await stores.files.put("books", "hanukkah", "pool/images/f.png", PNG, "image/png");
}
const writeWork = (dir: string, name: string, text: string) => {
  const f = path.join(dir, "orders-work", ID, name);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
};

type Run = (ctx: {
  dir: string;
  onProgress: (p: RunCurrent | null) => void;
  stores: Stores;
}) => Promise<{ exitCode: number; summary?: string }>;

async function setup(runImpl: Run, over: Partial<OrderRecord> = {}, progressSaveMs = 80) {
  const root = tempRoot();
  const base = createFsStores(path.join(root, "data"));
  const puts: OrderRecord[] = [];
  const stores: Stores = {
    ...base,
    orders: {
      ...base.orders,
      put: async (o: OrderRecord) => {
        puts.push(structuredClone(o));
        return base.orders.put(o);
      },
    },
  } as Stores;
  await seedBase(stores);
  await seedOrder(stores, { id: ID, run: RUNNING, ...BASE, ...over });
  puts.length = 0;
  const deps: ActivityDeps = {
    stores,
    env: { REQUESTS_PER_MINUTE: "6000", FAMILY_ORDER_CAP: "20" },
    poolCacheDir: path.join(root, "pool"),
    workspaceRoot: path.join(root, "ws"),
    persistEveryMs: 60_000,
    progressSaveMs,
    now: () => new Date("2026-12-01T13:00:00Z"),
    run: (async (_opts: unknown, d: { repoRoot: string; onProgress: (p: RunCurrent | null) => void }) =>
      runImpl({ dir: d.repoRoot, onProgress: d.onProgress, stores })) as unknown as ActivityDeps["run"],
  };
  const current = async () => (await stores.orders.get(ID))!.run.current ?? null;
  return { stores, deps, puts, current };
}
const stage = (deps: ActivityDeps, instanceId = "inst-1") =>
  runStage({ orderId: ID, req: { until: "book" }, instanceId }, deps);
const done = (dir: string) => writeWork(dir, "state.json", '{"status":"done"}');

describe("runStage: run.current on the record", () => {
  it("hands the pipeline an onProgress and writes the item while it runs", async () => {
    let seen: RunCurrent | null = null;
    const { deps, current } = await setup(async ({ dir, onProgress }) => {
      onProgress(item(1));
      await sleep(40);
      seen = await current();
      done(dir);
      return { exitCode: 0 };
    });
    await stage(deps);
    expect(seen).toEqual(item(1));
  });

  it("a burst is throttled: one leading write, one trailing write, and the newest object wins", async () => {
    let midway: RunCurrent | null = null;
    let afterBurst: RunCurrent | null = null;
    const { deps, puts, current } = await setup(
      async ({ dir, onProgress }) => {
        for (let i = 1; i <= 6; i++) onProgress(item(i)); // synchronous burst
        await sleep(30);
        midway = await current(); // inside the throttle window: still the first item
        await sleep(250);
        afterBurst = await current();
        done(dir);
        return { exitCode: 0 };
      },
      {},
      100,
    );
    await stage(deps);
    expect(midway).toEqual(item(1));
    expect(afterBurst).toEqual(item(6));
    const withItem = puts.filter((p) => p.run.current && p.run.state === "running");
    expect(withItem.map((p) => p.run.current!.index)).toEqual([1, 6]); // 2..5 were never written
  });

  it("a second burst after the window writes at once again", async () => {
    const written: number[] = [];
    const { deps, current } = await setup(
      async ({ dir, onProgress }) => {
        onProgress(item(1));
        await sleep(180);
        onProgress(item(2));
        await sleep(30);
        written.push((await current())!.index);
        done(dir);
        return { exitCode: 0 };
      },
      {},
      100,
    );
    await stage(deps);
    expect(written).toEqual([2]); // a leading write, not held until the next window
  });

  it("onProgress(null) clears run.current", async () => {
    const seen: Array<RunCurrent | null> = [];
    const { deps, current } = await setup(
      async ({ dir, onProgress }) => {
        onProgress(item(3));
        await sleep(40);
        seen.push(await current());
        onProgress(null);
        await sleep(250);
        seen.push(await current());
        done(dir);
        return { exitCode: 0 };
      },
      {},
      100,
    );
    await stage(deps);
    expect(seen).toEqual([item(3), null]);
  });

  it("another instance's record is not written", async () => {
    const { deps, stores, puts } = await setup(async ({ dir, onProgress, stores: s }) => {
      const o = (await s.orders.get(ID))!;
      o.run.instanceId = "inst-OTHER";
      await s.orders.put(o);
      puts.length = 0;
      onProgress(item(1));
      await sleep(300);
      done(dir);
      return { exitCode: 0 };
    });
    await stage(deps);
    expect(puts).toHaveLength(0);
    const rec = (await stores.orders.get(ID))!.run;
    expect(rec.current ?? null).toBeNull();
    expect(rec.instanceId).toBe("inst-OTHER");
    expect(rec.state).toBe("running"); // the other instance's record is left alone
  });

  it("a record that already left 'running' is not written either", async () => {
    const { deps, stores } = await setup(async ({ dir, onProgress, stores: s }) => {
      const o = (await s.orders.get(ID))!;
      o.run.state = "stopped";
      await s.orders.put(o);
      onProgress(item(1));
      await sleep(250);
      done(dir);
      return { exitCode: 0 };
    });
    await stage(deps);
    expect((await stores.orders.get(ID))!.run.current ?? null).toBeNull();
  });

  it("is null after a run that finished (done)", async () => {
    let mid: RunCurrent | null = null;
    const { deps, stores } = await setup(async ({ dir, onProgress, stores: s }) => {
      onProgress(item(2));
      await sleep(40);
      mid = (await s.orders.get(ID))!.run.current ?? null;
      done(dir);
      return { exitCode: 0 };
    });
    const r = await stage(deps);
    expect(r.ok).toBe(true);
    const rec = (await stores.orders.get(ID))!.run;
    expect(rec.state).toBe("done");
    expect(mid).toEqual(item(2)); // precondition: an item really was on the record during the run
    expect(rec.current).toBeNull();
  });

  it("is null after a run that failed (a returned failure)", async () => {
    let mid: RunCurrent | null = null;
    const { deps, stores } = await setup(async ({ dir, onProgress, stores: s }) => {
      onProgress(item(2));
      await sleep(40);
      mid = (await s.orders.get(ID))!.run.current ?? null;
      writeWork(dir, "state.json", '{"status":"validation failed"}');
      return { exitCode: 1, summary: "bad book" };
    });
    const r = await stage(deps);
    expect(r.ok).toBe(false);
    expect(mid).toEqual(item(2));
    const rec = (await stores.orders.get(ID))!.run;
    expect(rec.state).toBe("failed");
    expect(rec.current).toBeNull();
  });

  it("a trailing write still waiting when the run ends is dropped, not written after the end", async () => {
    const { deps, stores } = await setup(
      async ({ dir, onProgress }) => {
        onProgress(item(1));
        onProgress(item(2)); // would be written ~1 s later
        done(dir);
        return { exitCode: 0 };
      },
      {},
      1000,
    );
    await stage(deps);
    await sleep(1200);
    expect((await stores.orders.get(ID))!.run.current).toBeNull();
  });
});

describe("runStage: a failing attempt leaves no current item (it is retried after a backoff)", () => {
  const withItem = async (s: Stores) => {
    await sleep(40);
    expect((await s.orders.get(ID))!.run.current).toEqual(item(4)); // precondition: the item was on the record
  };

  it("save error", async () => {
    const { deps, stores, current } = await setup(async ({ dir, onProgress, stores: s }) => {
      onProgress(item(4));
      await withItem(s);
      writeWork(dir, "state.json", '{"status":"done"}');
      return { exitCode: 0 };
    });
    const put = stores.files.put.bind(stores.files);
    stores.files.put = async (area, id, p, b, t) => {
      if (p === "state.json") throw new Error("disk full");
      return put(area, id, p, b, t);
    };
    await expect(stage(deps)).rejects.toThrow("could not save its results: disk full");
    expect(await current()).toBeNull();
    expect((await stores.orders.get(ID))!.run.state).toBe("running");
  });

  it("pipeline throw", async () => {
    const { deps, stores, current } = await setup(async ({ onProgress, stores: s }) => {
      onProgress(item(4));
      await withItem(s);
      throw new Error("socket hang up");
    });
    await expect(stage(deps)).rejects.toThrow("stopped unexpectedly: socket hang up");
    expect(await current()).toBeNull();
    expect((await stores.orders.get(ID))!.run.state).toBe("running");
  });

  it("unknown non-zero exit", async () => {
    const { deps, stores, current } = await setup(async ({ onProgress, stores: s }) => {
      onProgress(item(4));
      await withItem(s);
      return { exitCode: 1, summary: "the model said no" };
    });
    await expect(stage(deps)).rejects.toThrow("the book stage failed: the model said no");
    expect(await current()).toBeNull();
    expect((await stores.orders.get(ID))!.run.state).toBe("running");
  });

  it("a failing clear write is swallowed: the original error is still the one thrown", async () => {
    let failClear = false;
    const { deps, stores } = await setup(async ({ onProgress, stores: s }) => {
      onProgress(item(4));
      await withItem(s);
      failClear = true;
      throw new Error("socket hang up");
    });
    const put = stores.orders.put.bind(stores.orders);
    stores.orders.put = async (o: OrderRecord) => {
      if (failClear && o.run.state === "running" && !o.run.current) throw new Error("table unavailable");
      return put(o);
    };
    await expect(stage(deps)).rejects.toThrow("the book stage stopped unexpectedly: socket hang up");
    expect((await stores.orders.get(ID))!.run.current).toEqual(item(4)); // the clear could not be written; the retry or the final record clears it
  });
});

describe("runViewOf: run.current", () => {
  const rec = (over: Partial<OrderRecord["run"]>) => ({ ...RUNNING, ...over }) as OrderRecord["run"];
  async function view(run: OrderRecord["run"], state?: unknown) {
    const stores = createFsStores(path.join(tempRoot(), "data"));
    const order = await seedOrder(stores, { id: ID, run });
    if (state !== undefined)
      await stores.files.put("work", ID, "state.json", enc(JSON.stringify(state)), "application/json");
    return runViewOf(stores, order);
  }

  it("a running record shows its current item (the six keys)", async () => {
    const v = await view(rec({ current: item(2, { avgItemMs: 5000 }) }));
    expect(v.state).toBe("running");
    expect(v.current).toEqual(item(2, { avgItemMs: 5000 }));
    expect(Object.keys(v.current!).sort()).toEqual(["avgItemMs", "index", "itemStartedAt", "label", "step", "total"]);
  });
  it("a running record without a current is null", async () => {
    expect((await view(rec({}))).current).toBeNull();
    expect((await view(rec({ current: null }))).current).toBeNull();
  });
  it("an item that started before the run started is stale and gives null", async () => {
    expect((await view(rec({ current: item(2, { itemStartedAt: "2026-12-01T11:59:59.000Z" }) }))).current).toBeNull();
  });
  it("an item starting exactly at the run's start is kept", async () => {
    expect((await view(rec({ current: item(2, { itemStartedAt: STARTED }) }))).current).toMatchObject({ index: 2 });
  });
  it("a record that is not running gives null, even if a current is stored", async () => {
    for (const state of ["idle", "done", "failed", "stopped"] as const) {
      const v = await view(rec({ state, current: item(2) }));
      expect(v.current, state).toBeNull();
    }
  });
  it("a malformed stored current gives null", async () => {
    expect((await view(rec({ current: { ...item(2), index: 99 } }))).current).toBeNull();
    expect((await view(rec({ current: { ...item(2), step: "" } }))).current).toBeNull();
  });
  it("a stored state.json marking the step done does NOT null it (a redo leaves old steps done)", async () => {
    const v = await view(rec({ current: item(2) }), {
      status: "running",
      steps: { photos: "done", descriptions: "done" },
    });
    expect(v.steps.descriptions).toBe("done"); // precondition
    expect(v.current).toEqual(item(2));
  });
});
