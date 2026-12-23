// One whole order through runStage (descriptions, sheets, book) on fs stores against the local Foundry mock
// (api/mock-foundry/server.mjs, in this process on 127.0.0.1, port chosen by the OS). Generated PNG photos, invented
// names, illustrated-only children. The PDF step needs Playwright Chromium: without it this file is skipped.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs mock server, no type declarations
import * as mock from "../mock-foundry/server.mjs";
import { createFsStores } from "../src/adapters/fs.js";
import { runFamilyBook } from "../src/pipeline.js";
import type { Stores } from "../src/ports.js";
import { type ActivityDeps, finishRun, runStage } from "../src/workflow/activities.js";
import { syncCosts } from "../src/workflow/costs.js";
import { cleanTempRoots, dec, foundation, REPO, seedOrder, tempRoot } from "./helpers.js";

const { createMockServer, makePng } = mock as {
  createMockServer: (o?: { log?: (l: string) => void }) => import("node:http").Server;
  makePng: (w: number, h: number, seed?: number) => Buffer;
};

let chromiumPath = "";
try {
  chromiumPath = chromium.executablePath();
} catch {
  /* not installed */
}
const hasChromium = chromiumPath !== "" && existsSync(chromiumPath);
if (!hasChromium)
  console.warn(
    "workflow-e2e: SKIPPED because Playwright Chromium is not installed (run: npx playwright install chromium); the PDF step needs it",
  );

const ID = "fam-e2e00001";

/**
 * Stores the test copy of Hanukkah (tests/fixtures/books/hanukkah) as a stored base (version, pool pictures, masters,
 * record), as a publish would. The masters and the record are built here: each master is the picture itself.
 */
async function seedHanukkahBase(stores: Stores): Promise<string> {
  const version: string = foundation.version;
  const fx = path.join(REPO, "tests", "fixtures", "books", "hanukkah");
  const put = async (rel: string, bytes: Uint8Array, type: string) =>
    stores.files.put("books", "hanukkah", rel, bytes, type);
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  await put(`v/${version}/book.json`, readFileSync(path.join(fx, "book.json")), "application/json");
  const record: { version: number; files: Record<string, unknown> } = { version: 1, files: {} };
  const type = (f: string) => (f.endsWith(".png") ? "image/png" : "image/jpeg");
  for (const page of foundation.pages as Array<{ image?: { file: string }; coloring?: { file: string } }>) {
    for (const rel of [page.image?.file, page.coloring?.file]) {
      if (!rel) continue;
      const bytes = readFileSync(path.join(fx, ...rel.split("/")));
      await put(`pool/${rel}`, bytes, type(rel));
      const group = rel.slice(0, rel.indexOf("/"));
      const master = rel.slice(rel.indexOf("/") + 1);
      await put(`pool/art/${group}/${master}`, bytes, type(master));
      record.files[rel] = { master, masterSha: sha(bytes), readerSha: sha(bytes), bytes: bytes.length };
    }
  }
  await put("pool/reader-copies.json", Buffer.from(JSON.stringify(record, null, 2)), "application/json");
  return version;
}
const SETTINGS = (port: number): Record<string, string> => ({
  ANTHROPIC_FOUNDRY_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_FOUNDRY_API_KEY: "mock-key",
  AZURE_IMAGE_ENDPOINT: `http://127.0.0.1:${port}`,
  AZURE_IMAGE_API_KEY: "mock-key",
  AZURE_AUTH: "api-key",
  REQUESTS_PER_MINUTE: "6000",
  FAMILY_ORDER_CAP: "20",
});

describe.skipIf(!hasChromium)("a whole order through runStage on the Foundry mock", () => {
  let server: import("node:http").Server;
  let stores: Stores;
  let deps: ActivityDeps;
  let wsRoot: string;
  const saved: Record<string, string | undefined> = {};
  const putsWhilePipelineRuns: string[] = [];
  let pipelineRunning = false;

  const readCalls = async (): Promise<Array<Record<string, any>>> => {
    const f = await stores.files.get("work", ID, "calls.jsonl");
    return f
      ? dec(f.bytes)
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l))
      : [];
  };
  const stepA = async () => (await readCalls()).filter((c) => c.step === "A").length;

  beforeAll(async () => {
    server = createMockServer({ log: () => undefined });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const settings = SETTINGS(port);
    for (const [k, v] of Object.entries(settings)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }

    const root = tempRoot("fbe2e-");
    wsRoot = path.join(root, "ws");
    const base = createFsStores(path.join(root, "data"));
    stores = {
      ...base,
      files: {
        ...base.files,
        put: async (area, id, p, bytes, type) => {
          if (pipelineRunning && area !== "photos") putsWhilePipelineRuns.push(`${area}/${p}`);
          return base.files.put(area, id, p, bytes, type);
        },
      },
    };
    const now = "2026-12-01T12:00:00.000Z";
    const baseBookVersion = await seedHanukkahBase(stores);
    await seedOrder(stores, {
      id: ID,
      baseBookVersion,
      family: {
        titleLine: "The Test Family",
        people: [
          { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult", mode: "reference" },
          { id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "described" },
          { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
        ],
      },
      run: {
        state: "running",
        status: null,
        until: null,
        startedAt: now,
        finishedAt: null,
        redoPages: null,
        capUsd: 20,
        spentUsd: 0,
        error: null,
        instanceId: "inst-1",
      },
    });
    let seed = 1;
    for (const p of ["ima", "abba", "ava"])
      await stores.files.put("photos", ID, `${p}/1.png`, makePng(256, 256, seed++), "image/png");
    deps = {
      stores,
      env: settings,
      workspaceRoot: wsRoot,
      persistEveryMs: 150,
      // the real pipeline, with a flag so that saves made while it runs can be told from the final one
      run: (async (...a: Parameters<typeof runFamilyBook>) => {
        pipelineRunning = true;
        try {
          return await runFamilyBook(...a);
        } finally {
          pipelineRunning = false;
        }
      }) as typeof runFamilyBook,
    };
  }, 30_000);

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise<void>((r) => server.close(() => r()));
    cleanTempRoots();
  });

  /** What the API does before every workflow.start: the record is running again for this instance. */
  const startRun = async (until: string): Promise<void> => {
    const o = (await stores.orders.get(ID))!;
    o.run = {
      ...o.run,
      state: "running",
      status: null,
      until,
      startedAt: "2026-12-01T12:00:00.000Z",
      finishedAt: null,
      error: null,
      instanceId: "inst-1",
    };
    await stores.orders.put(o);
  };

  let linesAfterDescriptions = 0;

  it("descriptions: a pause is returned, not thrown; photo checks (step A) are paid once; costs are logged", async () => {
    const r = await runStage({ orderId: ID, req: { until: "descriptions" }, instanceId: "inst-1" }, deps);
    expect(r).toEqual({ ok: false, status: "stopped after descriptions", error: null });
    expect(await stepA()).toBeGreaterThan(0);
    linesAfterDescriptions = (await readCalls()).length;
    expect(linesAfterDescriptions).toBeGreaterThan(0);
    const o = (await stores.orders.get(ID))!;
    expect(o.run).toMatchObject({ state: "stopped", status: "stopped after descriptions", error: null });
    expect(JSON.parse(dec((await stores.files.get("work", ID, "descriptions.json"))!.bytes))).toHaveProperty("ava");
    expect(existsSync(path.join(wsRoot, ID))).toBe(false); // temp folder removed
  }, 120_000);

  it("sheets: reuses the photo checks (no new step A line) and stores a sheet per person", async () => {
    const before = await stepA();
    await startRun("sheets");
    const r = await runStage({ orderId: ID, req: { until: "sheets" }, instanceId: "inst-1" }, deps);
    expect(r.status).toBe("stopped after sheets");
    expect(r.ok).toBe(false);
    expect(await stepA()).toBe(before);
    const sheets = (await stores.files.list("work", ID, "sheets/")).map((f) => f.path);
    for (const p of ["ima", "abba", "ava"])
      expect(
        sheets.some((s) => s.startsWith(`sheets/${p}.`) && /\.(png|jpg)$/.test(s)),
        p,
      ).toBe(true);
    expect((await readCalls()).length).toBeGreaterThan(linesAfterDescriptions);
  }, 180_000);

  it("book: book.json and page images in orders, book.pdf in pdf, a periodic save before the run ended, still no step A", async () => {
    const before = await stepA();
    putsWhilePipelineRuns.length = 0;
    await startRun("book");
    const r = await runStage({ orderId: ID, req: { until: "book" }, instanceId: "inst-1" }, deps);
    expect(r).toEqual({ ok: true, status: "done", error: null });
    expect(await stepA()).toBe(before);
    expect(await stores.files.get("orders", ID, "book.json")).not.toBeNull();
    const images = (await stores.files.list("orders", ID, "images/")).filter((f) => /\.(jpg|png)$/.test(f.path));
    expect(images.length).toBeGreaterThan(0);
    const pdf = await stores.files.get("pdf", ID, "book.pdf");
    expect(pdf).not.toBeNull();
    expect(dec(pdf!.bytes.slice(0, 5))).toBe("%PDF-");
    expect(await stores.files.get("work", ID, "book.pdf")).toBeNull();
    expect(putsWhilePipelineRuns.length, "files saved while the pipeline was still running").toBeGreaterThan(0);
  }, 300_000);

  it("costs: exactly one entry per calls.jsonl line, none repeated by another sync", async () => {
    const lines = await readCalls();
    const costs = await stores.costs.listByOrder(ID);
    expect(costs).toHaveLength(lines.length);
    expect(
      costs.every((c) => c.orderId === ID && (c.kind === "claude" || c.kind === "image") && typeof c.usd === "number"),
    ).toBe(true);
    expect(costs.some((c) => c.kind === "image")).toBe(true);
    expect(costs.some((c) => c.kind === "claude")).toBe(true);
    // a fresh workspace folder holding the same calls.jsonl: the stored mark keeps it from being copied again
    const dir = path.join(tempRoot("fbsync-"), "ws");
    mkdirSync(path.join(dir, "orders-work", ID), { recursive: true });
    writeFileSync(
      path.join(dir, "orders-work", ID, "calls.jsonl"),
      (await stores.files.get("work", ID, "calls.jsonl"))!.bytes,
    );
    expect(await syncCosts(stores, ID, dir)).toBe(0);
    expect(await stores.costs.listByOrder(ID)).toHaveLength(lines.length);
  });

  it("finishRun marks the run done with spentUsd equal to the cost sum", async () => {
    const sum = (await stores.costs.listByOrder(ID)).reduce((n, e) => n + e.usd, 0);
    expect(sum).toBeGreaterThan(0);
    await finishRun(
      { orderId: ID, ok: true, status: "done", error: null, at: "2026-12-01T20:00:00.000Z", instanceId: "inst-1" },
      deps,
    );
    const run = (await stores.orders.get(ID))!.run;
    expect(run.state).toBe("done");
    expect(run.status).toBe("done");
    expect(run.spentUsd).toBeCloseTo(sum, 10);
  });

  it("a spend cap that is too small stops the run: returned as a stopped status, not thrown", async () => {
    const pages = JSON.parse(dec((await stores.files.get("work", ID, "pages.json"))!.bytes)).pages as Record<
      string,
      unknown
    >;
    const page = Number(Object.keys(pages)[0]);
    const costsBefore = (await stores.costs.listByOrder(ID)).length;
    await startRun("book");
    const r = await runStage(
      { orderId: ID, req: { until: "book", redo: { pages: [page] }, capUsd: 0.0001 }, instanceId: "inst-1" },
      deps,
    );
    expect(r.ok).toBe(false);
    expect(r.status).toBe("stopped: spend cap");
    expect(r.error).toBe("The spending limit for this book was reached.");
    expect((await stores.costs.listByOrder(ID)).length).toBe(costsBefore); // nothing was bought
  }, 120_000);
});
