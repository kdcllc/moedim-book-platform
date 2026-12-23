// The local wizard API's run.current: read from orders-work/<id>/progress.json while a run is going. A stub runner
// stands in for the pipeline (no process, no network); the handler runs on a real http server on port 0.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { createApiHandler } = (await import("../../scripts/create-api/server.mjs")) as Record<string, any>;

const REPO = join(__dirname, "..", "..");
const PEOPLE = [{ id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "described" }];
const LINE =
  "Estimated cost from scratch: $3.47 (worst case with redraws $8.91); cap $7.5 (FAMILY_ORDER_CAP or --cap).";
const START = Date.parse("2026-03-01T10:00:00.000Z");

function call(port: number, method: string, path: string, json?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : Buffer.from(JSON.stringify(json));
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        agent: false,
        headers: {
          connection: "close",
          ...(body ? { "content-type": "application/json", "content-length": String(body.length) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          let j: any = null;
          try {
            j = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            /* none */
          }
          resolve({ status: res.statusCode ?? 0, json: j });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("local API: run.current", () => {
  let root: string, server: http.Server, port: number, id: string;
  let running = false;
  const work = () => join(root, "orders-work", id);
  const put = (name: string, value: unknown) => {
    mkdirSync(work(), { recursive: true });
    writeFileSync(join(work(), name), typeof value === "string" ? value : JSON.stringify(value));
  };
  const item = (extra: Record<string, unknown> = {}) => ({
    v: 1,
    step: "descriptions",
    index: 2,
    total: 4,
    label: "David",
    itemStartedAt: new Date(START + 5000).toISOString(),
    avgItemMs: 8000,
    ...extra,
  });
  const run = async () => (await call(port, "GET", `/api/orders/${id}`)).json.run;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "create-api-current-"));
    mkdirSync(join(root, "public", "book"), { recursive: true });
    cpSync(
      join(REPO, "tests", "fixtures", "books", "hanukkah", "book.json"),
      join(root, "public", "book", "book.json"),
    );
    const runner = {
      isRunning: () => running,
      logTail: () => [],
      estimate: async () => LINE,
      start: async () => {
        running = true;
      },
    };
    const handler = createApiHandler({ repoRoot: root, runner, env: {}, now: () => START });
    server = http.createServer((req, res) =>
      handler(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      }),
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    port = (server.address() as { port: number }).port;
    id = (await call(port, "POST", "/api/orders", { consent: true, adult: true })).json.orderId;
    await call(port, "PUT", `/api/orders/${id}/family`, { people: PEOPLE });
    expect((await call(port, "POST", `/api/orders/${id}/run`, { until: "descriptions", capUsd: 5 })).status).toBe(202);
  });
  afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    running = true;
    rmSync(join(work(), "progress.json"), { force: true });
    rmSync(join(work(), "state.json"), { force: true });
  });

  it("run.startedAt is the run's start (precondition for the stale rule)", async () => {
    expect((await run()).startedAt).toBe(new Date(START).toISOString());
  });

  it("returns the six-key current from progress.json while running", async () => {
    put("progress.json", item());
    const r = await run();
    expect(r.state).toBe("running");
    expect(r.current).toEqual({
      step: "descriptions",
      index: 2,
      total: 4,
      label: "David",
      itemStartedAt: new Date(START + 5000).toISOString(),
      avgItemMs: 8000,
    });
  });

  it("is null while running when there is no progress.json", async () => {
    const r = await run();
    expect(r.state).toBe("running");
    expect(r.current).toBeNull();
  });

  it("is null when idle, even with a valid file left behind", async () => {
    put("progress.json", item());
    running = false;
    const r = await run();
    expect(r.state).toBe("idle");
    expect(r.current).toBeNull();
  });

  it("is null for a stale file (item started before the run started)", async () => {
    put("progress.json", item({ itemStartedAt: new Date(START - 1000).toISOString() }));
    expect((await run()).current).toBeNull();
  });

  it("an item starting exactly at the run's start is kept", async () => {
    put("progress.json", item({ itemStartedAt: new Date(START).toISOString() }));
    expect((await run()).current).toMatchObject({ index: 2 });
  });

  it("is null for an invalid file (bad JSON, wrong version, index past total)", async () => {
    put("progress.json", "{not json");
    expect((await run()).current).toBeNull();
    put("progress.json", item({ v: 2 }));
    expect((await run()).current).toBeNull();
    put("progress.json", item({ index: 9, total: 4 }));
    expect((await run()).current).toBeNull();
  });

  it("a state.json marking the step done does NOT null it (a redo leaves old steps done)", async () => {
    put("state.json", { version: 1, status: "running", steps: { photos: "done", descriptions: "done" } });
    put("progress.json", item());
    const r = await run();
    expect(r.steps.descriptions).toBe("done"); // precondition: the stored state does say done
    expect(r.current).toMatchObject({ step: "descriptions", label: "David" });
  });
});
