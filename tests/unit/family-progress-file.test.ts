// progress.json: the run's "what am I working on now" file, and the pure reader that validates it.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// biome-ignore format: @ts-expect-error must stay on the line it covers
// @ts-expect-error plain .mjs script, no type declarations
const { PROGRESS_FILE, clearProgress, readRunCurrent, writeProgress } = (await import("../../scripts/family/progress-file.mjs")) as Record<string, any>;

const RUN_START = "2026-01-01T10:00:00.000Z";
const valid = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  step: "descriptions",
  index: 2,
  total: 5,
  label: "Grandma",
  itemStartedAt: "2026-01-01T10:05:00.000Z",
  avgItemMs: 12000,
  ...extra,
});

describe("readRunCurrent: accepted input", () => {
  it("returns exactly the six keys, without v", () => {
    const r = readRunCurrent({ ...valid(), extra: "x" }, {}, RUN_START);
    expect(Object.keys(r).sort()).toEqual(["avgItemMs", "index", "itemStartedAt", "label", "step", "total"]);
    expect(r).toEqual({
      step: "descriptions",
      index: 2,
      total: 5,
      label: "Grandma",
      itemStartedAt: "2026-01-01T10:05:00.000Z",
      avgItemMs: 12000,
    });
  });
  it("works without v", () => {
    const { v, ...rest } = valid();
    expect(v).toBe(1);
    expect(readRunCurrent(rest, {}, RUN_START)).toMatchObject({ step: "descriptions", index: 2 });
  });
  it("works with no steps map and no run start", () => {
    expect(readRunCurrent(valid(), undefined, undefined)).not.toBeNull();
    expect(readRunCurrent(valid(), null, null)).not.toBeNull();
  });
  it("accepts index equal to total and index 1", () => {
    expect(readRunCurrent(valid({ index: 5, total: 5 }), {}, RUN_START)).not.toBeNull();
    expect(readRunCurrent(valid({ index: 1, total: 1 }), {}, RUN_START)).not.toBeNull();
  });
  it("accepts itemStartedAt exactly at the run start (not before)", () => {
    expect(readRunCurrent(valid({ itemStartedAt: RUN_START }), {}, RUN_START)).not.toBeNull();
  });
  it("a step marked something other than done (running) still counts", () => {
    expect(readRunCurrent(valid(), { descriptions: "running" }, RUN_START)).not.toBeNull();
  });
  it("an unparsable run start does not null the file", () => {
    expect(readRunCurrent(valid(), {}, "not a date")).not.toBeNull();
  });
});

describe("readRunCurrent: null rules", () => {
  it.each([
    ["null", null],
    ["a string", "x"],
    ["a number", 3],
    ["an array", [valid()]],
    ["undefined", undefined],
  ])("%s is not a progress object", (_name, raw) => {
    expect(readRunCurrent(raw, {}, RUN_START)).toBeNull();
  });
  it("v: 2 (an unknown version)", () => expect(readRunCurrent(valid({ v: 2 }), {}, RUN_START)).toBeNull());
  it("v: 0", () => expect(readRunCurrent(valid({ v: 0 }), {}, RUN_START)).toBeNull());
  it("empty or missing step", () => {
    expect(readRunCurrent(valid({ step: "" }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ step: 3 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ step: undefined }), {}, RUN_START)).toBeNull();
  });
  it("index or total not whole numbers", () => {
    expect(readRunCurrent(valid({ index: 1.5 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ total: "5" }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ index: undefined }), {}, RUN_START)).toBeNull();
  });
  it("index below 1 or above total", () => {
    expect(readRunCurrent(valid({ index: 0 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ index: 6, total: 5 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ index: -1 }), {}, RUN_START)).toBeNull();
  });
  it("a label that is not a string", () => {
    expect(readRunCurrent(valid({ label: 7 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ label: undefined }), {}, RUN_START)).toBeNull();
  });
  it("itemStartedAt missing, not a string or not a date", () => {
    expect(readRunCurrent(valid({ itemStartedAt: undefined }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ itemStartedAt: 123 }), {}, RUN_START)).toBeNull();
    expect(readRunCurrent(valid({ itemStartedAt: "yesterday-ish" }), {}, RUN_START)).toBeNull();
  });
  it("the step is already done (a redo's leftover item)", () => {
    expect(readRunCurrent(valid(), { descriptions: "done" }, RUN_START)).toBeNull();
    expect(readRunCurrent(valid(), { photos: "done" }, RUN_START)).not.toBeNull(); // another step's mark does not matter
  });
  it("itemStartedAt before the run start (a stale file of an earlier run)", () => {
    expect(readRunCurrent(valid({ itemStartedAt: "2026-01-01T09:59:59.999Z" }), {}, RUN_START)).toBeNull();
  });
});

describe("readRunCurrent: normalization", () => {
  it("trims and cuts the label to 80 characters", () => {
    const long = "x".repeat(200);
    expect(readRunCurrent(valid({ label: long }), {}, RUN_START).label).toBe("x".repeat(80));
    expect(readRunCurrent(valid({ label: "x".repeat(80) }), {}, RUN_START).label).toHaveLength(80);
    expect(readRunCurrent(valid({ label: "  Grandma \n" }), {}, RUN_START).label).toBe("Grandma");
  });
  it.each([
    [0, null],
    [-5, null],
    [Number.NaN, null],
    [Infinity, null],
    ["9", null],
    [null, null],
    [undefined, null],
    [1, 1],
    [12345.5, 12345.5],
  ])("avgItemMs %s -> %s", (input, expected) => {
    expect(readRunCurrent(valid({ avgItemMs: input }), {}, RUN_START).avgItemMs).toBe(expected);
  });
});

describe("writeProgress / clearProgress", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "progress-file-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const item = {
    step: "pages",
    index: 3,
    total: 9,
    label: "Page 3",
    itemStartedAt: "2026-01-01T10:05:00.000Z",
    avgItemMs: 4000,
  };

  it("writes v: 1 json that readRunCurrent accepts, and leaves no .tmp file", () => {
    writeProgress(dir, item);
    expect(readdirSync(dir)).toEqual([PROGRESS_FILE]);
    const raw = JSON.parse(readFileSync(join(dir, PROGRESS_FILE), "utf8"));
    expect(raw).toEqual({ v: 1, ...item });
    expect(readRunCurrent(raw, {}, RUN_START)).toEqual(item);
  });
  it("a second write replaces the first, still no .tmp", () => {
    writeProgress(dir, item);
    writeProgress(dir, { ...item, index: 4, label: "Page 4" });
    expect(readdirSync(dir)).toEqual([PROGRESS_FILE]);
    expect(JSON.parse(readFileSync(join(dir, PROGRESS_FILE), "utf8")).index).toBe(4);
  });
  it("creates the work folder when it is missing", () => {
    const nested = join(dir, "orders-work", "x");
    writeProgress(nested, item);
    expect(existsSync(join(nested, PROGRESS_FILE))).toBe(true);
  });
  it("clearProgress removes the file and is idempotent", () => {
    writeProgress(dir, item);
    clearProgress(dir);
    expect(existsSync(join(dir, PROGRESS_FILE))).toBe(false);
    expect(() => clearProgress(dir)).not.toThrow();
    expect(() => clearProgress(join(dir, "nowhere"))).not.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
  it("clearProgress leaves other files alone", () => {
    writeFileSync(join(dir, "state.json"), "{}");
    writeProgress(dir, item);
    clearProgress(dir);
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });
});
