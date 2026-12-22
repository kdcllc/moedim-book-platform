// The pure progress numbers behind the wizard's long steps: computed from an OrderView only, never `done > total`.
import { describe, expect, it } from "vitest";
import type { OrderView, PageView, PersonInput } from "../../src/create/api-types";
import { PIPELINE, runProgress, STAGE_WORDS, stepsFor } from "../../src/create/run-progress";

const person = (id: string): PersonInput =>
  ({ id, name: id, role: "child", ageGroup: "child-6-9", mode: "described" }) as PersonInput;
const page = (number: number, extra: Partial<PageView> = {}): PageView => ({
  number,
  imageUrl: `/p${number}.jpg`,
  drawnAt: null,
  needsHuman: false,
  problems: [],
  redos: 0,
  ...extra,
});

function order(extra: Partial<Omit<OrderView, "run">> & { run?: Partial<OrderView["run"]> } = {}): OrderView {
  const { run, ...rest } = extra;
  return {
    orderId: "fam-test",
    step: "making",
    family: { people: [person("ima"), person("ava"), person("noah")], titleLine: null, dedication: null },
    photos: {},
    checks: null,
    descriptions: null,
    sheets: null,
    pages: null,
    pagesTotal: null,
    run: {
      state: "running",
      status: "",
      steps: {},
      logTail: [],
      until: "book",
      startedAt: null,
      redoPages: null,
      ...run,
    },
    cost: { spentUsd: 0, capUsd: 20 },
    readerUrl: null,
    pdfUrl: null,
    share: null,
    ...rest,
  } as OrderView;
}
const done = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, "done"]));

describe("stepsFor", () => {
  it("stops at the step the run ends with", () => {
    expect(stepsFor("descriptions").map(([k]) => k)).toEqual(["photos", "descriptions"]);
    expect(stepsFor("sheets").map(([k]) => k)).toEqual(["photos", "descriptions", "sheets"]);
    expect(stepsFor("book")).toHaveLength(PIPELINE.length);
    expect(stepsFor(null)).toHaveLength(PIPELINE.length);
  });
  it("has a plain-words stage text for every step", () => {
    for (const [key] of PIPELINE) expect(STAGE_WORDS[key], key).toBeTruthy();
  });
});

describe("runProgress: describe", () => {
  it("counts the people described so far", () => {
    const o = order({ descriptions: { ima: { description: "x", edited: false } } });
    expect(runProgress(o, "describe")).toEqual({
      done: 1,
      total: 3,
      label: "1 of 3 people described",
      stageLabel: "Describing each person",
      nowLine: null,
      etaText: null,
    });
  });
  it("is 0 of N before any description and N of N at the end; a single person reads singular", () => {
    expect(runProgress(order(), "describe")).toMatchObject({ done: 0, total: 3 });
    const all = order({
      descriptions: Object.fromEntries(["ima", "ava", "noah"].map((id) => [id, { description: "x", edited: false }])),
    });
    expect(runProgress(all, "describe")).toMatchObject({ done: 3, total: 3 });
    const one = order({ family: { people: [person("ima")], titleLine: null, dedication: null } });
    expect(runProgress(one, "describe").label).toBe("0 of 1 person described");
  });
  it("ignores descriptions of people who are gone (never more done than total)", () => {
    const o = order({
      descriptions: { ima: { description: "x", edited: false }, ghost: { description: "y", edited: false } },
    });
    expect(runProgress(o, "describe")).toMatchObject({ done: 1, total: 3 });
  });
  it("no people: unknown total (indeterminate) with a plain label", () => {
    const o = order({ family: { people: [], titleLine: null, dedication: null } });
    expect(runProgress(o, "describe")).toMatchObject({ done: 0, total: 0, label: "Working…" });
  });
});

describe("runProgress: characters", () => {
  it("counts the sheets drawn so far", () => {
    const o = order({
      sheets: {
        ima: { url: "/s.png", mode: "described", redos: 0 },
        ava: { url: "/t.png", mode: "described", redos: 0 },
      },
    });
    expect(runProgress(o, "characters")).toEqual({
      done: 2,
      total: 3,
      label: "2 of 3 characters drawn",
      stageLabel: "Drawing the characters",
      nowLine: null,
      etaText: null,
    });
  });
  it("0 of N with no sheets; unknown total with no people", () => {
    expect(runProgress(order(), "characters")).toMatchObject({ done: 0, total: 3, label: "0 of 3 characters drawn" });
    expect(
      runProgress(order({ family: { people: [], titleLine: null, dedication: null } }), "characters"),
    ).toMatchObject({ total: 0, label: "Working…" });
  });
  it("one person reads singular", () => {
    const o = order({
      family: { people: [person("ima")], titleLine: null, dedication: null },
      sheets: { ima: { url: "/s.png", mode: "described", redos: 0 } },
    });
    expect(runProgress(o, "characters").label).toBe("1 of 1 character drawn");
  });
});

describe("runProgress: making", () => {
  it("before the drawing stage it counts pipeline steps and names the current one", () => {
    const o = order({ run: { steps: done("photos", "descriptions") } });
    expect(runProgress(o, "making")).toEqual({
      done: 2,
      total: 10,
      label: "2 of 10 steps done",
      stageLabel: "Drawing the characters",
      nowLine: null,
      etaText: null,
    });
  });
  it("at the start nothing is done", () => {
    expect(runProgress(order(), "making")).toMatchObject({ done: 0, total: 10, stageLabel: "Checking the photos" });
  });
  it("a run that ends at sheets has three steps", () => {
    const o = order({ run: { until: "sheets", steps: done("photos") } });
    expect(runProgress(o, "making")).toMatchObject({
      done: 1,
      total: 3,
      label: "1 of 3 steps done",
      stageLabel: "Describing each person",
    });
  });
  it("in the drawing stage it counts pictures drawn out of the pages this run draws, and rises as pages arrive", () => {
    const steps = done("photos", "descriptions", "sheets", "plan", "scenes");
    const at = (n: number) =>
      runProgress(
        order({ pagesTotal: 12, pages: Array.from({ length: n }, (_, i) => page(i + 1)), run: { steps } }),
        "making",
      );
    expect(at(0)).toEqual({
      done: 0,
      total: 12,
      label: "0 of 12 pictures drawn",
      stageLabel: "Drawing the pages",
      nowLine: null,
      etaText: null,
    });
    expect(at(5)).toMatchObject({ done: 5, total: 12, label: "5 of 12 pictures drawn" });
    expect(at(6).done).toBeGreaterThan(at(5).done);
    expect(at(12)).toMatchObject({ done: 12, total: 12 });
  });
  it("only pages with a picture count", () => {
    const o = order({
      pagesTotal: 4,
      pages: [page(1), page(2, { imageUrl: null }), page(3)],
      run: { steps: done("photos", "descriptions", "sheets", "plan", "scenes") },
    });
    expect(runProgress(o, "making")).toMatchObject({ done: 2, total: 4 });
  });
  it("over-full input never shows done above total", () => {
    const o = order({
      pagesTotal: 3,
      pages: [1, 2, 3, 4, 5].map((n) => page(n)),
      run: { steps: done("photos", "descriptions", "sheets", "plan", "scenes") },
    });
    expect(runProgress(o, "making")).toMatchObject({ done: 3, total: 3 });
    const extra = order({ run: { steps: { ...done("photos"), bogus: "done" } } });
    const p = runProgress(extra, "making");
    expect(p.done).toBeLessThanOrEqual(p.total);
  });
  it("an unknown page total in the drawing stage falls back to the step count (indeterminate pictures are never shown)", () => {
    const o = order({
      pagesTotal: null,
      pages: [page(1)],
      run: { steps: done("photos", "descriptions", "sheets", "plan", "scenes") },
    });
    expect(runProgress(o, "making")).toMatchObject({
      done: 5,
      total: 10,
      label: "5 of 10 steps done",
      stageLabel: "Drawing the pages",
    });
    expect(
      runProgress(
        order({ pagesTotal: 0, run: { steps: done("photos", "descriptions", "sheets", "plan", "scenes") } }),
        "making",
      ).total,
    ).toBe(10);
  });
  it("after the pictures it counts steps again and names the later stage", () => {
    const o = order({
      pagesTotal: 12,
      pages: Array.from({ length: 12 }, (_, i) => page(i + 1)),
      run: { steps: done("photos", "descriptions", "sheets", "plan", "scenes", "pages") },
    });
    expect(runProgress(o, "making")).toEqual({
      done: 6,
      total: 10,
      label: "6 of 10 steps done",
      stageLabel: "Making the coloring pages",
      nowLine: null,
      etaText: null,
    });
  });
  it("all steps done reads Finishing up", () => {
    const o = order({ run: { steps: done(...PIPELINE.map(([k]) => k)) } });
    expect(runProgress(o, "making")).toEqual({
      done: 10,
      total: 10,
      label: "10 of 10 steps done",
      stageLabel: "Finishing up",
      nowLine: null,
      etaText: null,
    });
  });
  it("a page redo counts only the redone pages drawn since the run started", () => {
    const startedAt = "2026-12-01T10:00:00.000Z";
    const o = order({
      pagesTotal: 12,
      pages: [
        page(3, { drawnAt: "2026-12-01T09:00:00.000Z" }),
        page(5, { drawnAt: "2026-12-01T10:05:00.000Z" }),
        page(7, { drawnAt: "2026-12-01T10:06:00.000Z" }),
      ],
      run: { startedAt, redoPages: [3, 5], steps: done("photos") },
    });
    expect(runProgress(o, "making")).toEqual({
      done: 1,
      total: 2,
      label: "1 of 2 pictures drawn again",
      stageLabel: "Describing each person",
      nowLine: null,
      etaText: null,
    });
  });
  it("a one-page redo reads singular and an unparsable start time counts none", () => {
    const o = order({
      pages: [page(3, { drawnAt: "2026-12-01T10:05:00.000Z" })],
      run: { startedAt: "not a date", redoPages: [3] },
    });
    expect(runProgress(o, "making")).toMatchObject({ done: 0, total: 1, label: "0 of 1 picture drawn again" });
  });
});
