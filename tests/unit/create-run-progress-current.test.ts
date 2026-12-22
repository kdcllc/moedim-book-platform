// run.current-driven progress numbers: fractional bar, now line, estimate and announce rules. Pure, no DOM.
import { describe, expect, it } from "vitest";
import type { OrderView, PageView, PersonInput, RunCurrent } from "../../src/create/api-types";
import { expectedText, heartbeatText, runProgress } from "../../src/create/run-progress";
import { announcePct, percentOf, shouldAnnounce } from "../../src/create/ui";

const T0 = Date.parse("2026-01-01T10:00:00Z");
const person = (id: string): PersonInput =>
  ({ id, name: id, role: "child", ageGroup: "child-6-9", mode: "described" }) as PersonInput;
const desc = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { description: "x", edited: false }]));
const page = (number: number, extra: Partial<PageView> = {}): PageView => ({
  number,
  imageUrl: `/p${number}.jpg`,
  drawnAt: null,
  needsHuman: false,
  problems: [],
  redos: 0,
  ...extra,
});
const cur = (extra: Partial<RunCurrent> = {}, agoMs = 0): RunCurrent => ({
  step: "descriptions",
  index: 1,
  total: 3,
  label: "Grandma",
  itemStartedAt: new Date(T0 - agoMs).toISOString(),
  avgItemMs: 10000,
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
      current: null,
      ...run,
    },
    cost: { spentUsd: 0, capUsd: 20 },
    readerUrl: null,
    pdfUrl: null,
    share: null,
    ...rest,
  } as OrderView;
}

describe("runProgress with run.current: fractional bar", () => {
  it("adds the share of the current item; whole counts stay whole in the label", () => {
    const o = order({ descriptions: desc("ima"), run: { current: cur({ index: 2 }) } });
    const p = runProgress(o, "describe", T0 + 5000); // 5 s of a 10 s item
    expect(p.done).toBeCloseTo(1.5, 5);
    expect(p.label).toBe("1 of 3 people described");
    expect(Number.isInteger(Number(p.label.split(" ")[0]))).toBe(true);
  });
  it("caps the share at 0.9 of an item", () => {
    const o = order({ run: { current: cur({ index: 1 }) } });
    expect(runProgress(o, "describe", T0 + 10_000_000).done).toBeCloseTo(0.9, 5);
    expect(runProgress(o, "describe", T0 + 9000).done).toBeCloseTo(0.9, 5); // exactly 0.9 of the item
    expect(runProgress(o, "describe", T0 + 8000).done).toBeCloseTo(0.8, 5);
  });
  it("never exceeds total", () => {
    const o = order({ descriptions: desc("ima", "ava", "noah"), run: { current: cur({ index: 3 }) } });
    expect(runProgress(o, "describe", T0 + 9000).done).toBeLessThanOrEqual(3);
    const sheetsOrder = order({ run: { current: cur({ step: "sheets", index: 3, total: 3 }) } });
    expect(runProgress(sheetsOrder, "characters", T0 + 9000).done).toBeLessThanOrEqual(3);
  });
  it("whole = max(count, index - 1): a lagging count still shows the items before the current one", () => {
    const o = order({ descriptions: desc("ima"), run: { current: cur({ index: 3 }) } });
    const p = runProgress(o, "describe", T0);
    expect(p.done).toBeCloseTo(2, 5);
    expect(p.label).toBe("2 of 3 people described");
    // a count ahead of the index wins
    const o2 = order({ descriptions: desc("ima", "ava"), run: { current: cur({ index: 1 }) } });
    expect(runProgress(o2, "describe", T0).label).toBe("2 of 3 people described");
  });
  it("an item that has not started (clock behind) adds nothing", () => {
    const o = order({ run: { current: cur({}, 0) } });
    expect(runProgress(o, "describe", T0 - 5000).done).toBe(0);
  });
  it("a current on another step does not move the bar", () => {
    const o = order({ descriptions: desc("ima"), run: { current: cur({ step: "photos", index: 2, total: 3 }) } });
    expect(runProgress(o, "describe", T0 + 5000).done).toBe(1);
  });
  it("uses the typical item time when avgItemMs is null", () => {
    const o = order({ run: { current: cur({ avgItemMs: null }) } }); // descriptions: 30 s typical
    expect(runProgress(o, "describe", T0 + 15000).done).toBeCloseTo(0.5, 5);
  });
  it("page redo: counts and fraction on the pages step", () => {
    const o = order({
      pagesTotal: 12,
      pages: [page(1, { drawnAt: "2026-01-01T09:00:00Z" })],
      run: {
        until: "book",
        startedAt: "2026-01-01T09:30:00Z",
        redoPages: [1, 2],
        steps: { photos: "done" },
        current: cur({ step: "pages", index: 1, total: 2, label: "Page 1" }),
      },
    });
    const p = runProgress(o, "making", T0 + 5000);
    expect(p.total).toBe(2);
    expect(p.done).toBeCloseTo(0.5, 5);
    expect(p.label).toBe("0 of 2 pictures drawn again");
  });
});

describe("runProgress: making", () => {
  it("step-count mode (not on the pages step) has no fraction and no estimate, but a now line", () => {
    const o = order({
      run: { steps: { photos: "done" }, current: cur({ step: "scenes", index: 2, total: 12, label: "Page 2" }) },
    });
    const p = runProgress(o, "making", T0 + 5000);
    expect(p.done).toBe(1);
    expect(p.total).toBe(10);
    expect(p.label).toBe("1 of 10 steps done");
    expect(p.etaText).toBeNull();
    expect(p.nowLine).toBe("Now: Writing the scene for page 2 (2 of 12)");
  });
  it("picture mode on the pages step: fraction, whole label, estimate", () => {
    const o = order({
      pagesTotal: 10,
      pages: [page(1), page(2)],
      run: { steps: done5(), current: cur({ step: "pages", index: 3, total: 10, label: "Page 3", avgItemMs: 60000 }) },
    });
    const p = runProgress(o, "making", T0 + 30000);
    expect(p.done).toBeCloseTo(2.5, 5);
    expect(p.label).toBe("2 of 10 pictures drawn");
    expect(p.etaText).toBe("About 8 minutes left"); // (10 - 2.5) * 60 s = 7.5 min
  });
});
function done5() {
  return Object.fromEntries(["photos", "descriptions", "sheets", "plan", "scenes"].map((k) => [k, "done"]));
}

describe("nowLine wording", () => {
  const line = (c: Partial<RunCurrent>) => runProgress(order({ run: { current: cur(c) } }), "describe", T0).nowLine;
  it("is null without run.current", () => {
    expect(runProgress(order(), "describe", T0).nowLine).toBeNull();
  });
  it("photos", () =>
    expect(line({ step: "photos", label: "Grandma", index: 2, total: 5 })).toBe(
      "Now: Checking Grandma's photos (2 of 5)",
    ));
  it("descriptions", () =>
    expect(line({ step: "descriptions", label: "Grandma", index: 1, total: 3 })).toBe(
      "Now: Describing Grandma (1 of 3)",
    ));
  it("sheets", () =>
    expect(line({ step: "sheets", label: "Noah", index: 3, total: 3 })).toBe("Now: Drawing Noah (3 of 3)"));
  it("scenes lower-cases the first letter of the label", () =>
    expect(line({ step: "scenes", label: "Page 4", index: 4, total: 11 })).toBe(
      "Now: Writing the scene for page 4 (4 of 11)",
    ));
  it("pages", () =>
    expect(line({ step: "pages", label: "Page 4", index: 4, total: 11 })).toBe("Now: Drawing page 4 (4 of 11)"));
  it("pages: the cover", () =>
    expect(line({ step: "pages", label: "the cover", index: 1, total: 11 })).toBe("Now: Drawing the cover (1 of 11)"));
  it("coloring", () =>
    expect(line({ step: "coloring", label: "Page 4", index: 4, total: 11 })).toBe(
      "Now: Making the coloring page for page 4 (4 of 11)",
    ));
  it("any other step falls back to Working on", () =>
    expect(line({ step: "plan", label: "Page 4", index: 1, total: 2 })).toBe("Now: Working on page 4 (1 of 2)"));
});

describe("etaText branches", () => {
  // 3 people, none described, current descriptions item 1 just started, avg 10 s each -> left = 3 * 10 s = 30 s
  const eta = (c: Partial<RunCurrent>, now: number, people = 3) => {
    const o = order({
      family: { people: Array.from({ length: people }, (_, i) => person(`p${i}`)), titleLine: null, dedication: null },
      run: { current: cur(c) },
    });
    return runProgress(o, "describe", now).etaText;
  };
  it("less than a minute", () => expect(eta({}, T0)).toBe("Less than a minute left"));
  it("about a minute (60 s to under 120 s)", () => {
    expect(eta({ avgItemMs: 20000 }, T0, 3)).toBe("About a minute left"); // 60 s exactly
    expect(eta({ avgItemMs: 39000 }, T0, 3)).toBe("About a minute left"); // 117 s
  });
  it("N minutes, rounded up (120 s and above)", () => {
    expect(eta({ avgItemMs: 40000 }, T0, 3)).toBe("About 2 minutes left"); // 120 s exactly
    expect(eta({ avgItemMs: 61000 }, T0, 3)).toBe("About 4 minutes left"); // 183 s
  });
  it("59 s is still under a minute", () =>
    expect(eta({ avgItemMs: 59000 / 3 }, T0, 3)).toBe("Less than a minute left"));
  it("taking longer than usual once the item has run over twice its typical time", () => {
    expect(eta({}, T0 + 20000)).toMatch(/^Less than|^About/); // exactly 2x is not over
    expect(eta({}, T0 + 20001)).toBe("Taking a bit longer than usual — still working");
  });
  it("null without run.current", () => {
    expect(runProgress(order(), "describe", T0).etaText).toBeNull();
  });
  it("Describe ETA during photos includes the describe items still to come", () => {
    const o = order({ run: { current: cur({ step: "photos", index: 1, total: 3, avgItemMs: 15000 }) } });
    const p = runProgress(o, "describe", T0);
    // photos left: (3 - 1 + 1 - 0) * 15 s = 45 s; plus 3 people * 30 s typical = 90 s -> 135 s -> 3 minutes
    expect(p.etaText).toBe("About 3 minutes left");
    expect(p.done).toBe(0);
    expect(p.nowLine).toBe("Now: Checking Grandma's photos (1 of 3)");
  });
  it("Characters step shows no estimate while a photos item runs", () => {
    const o = order({ run: { current: cur({ step: "photos" }) } });
    expect(runProgress(o, "characters", T0).etaText).toBeNull();
  });
});

describe("expectedText", () => {
  it("describe: 30 s per person, rounded up to whole minutes", () => {
    const o = order({
      family: { people: Array.from({ length: 7 }, (_, i) => person(`p${i}`)), titleLine: null, dedication: null },
    });
    expect(expectedText(o, "describe")).toBe("This usually takes about 4 minutes for 7 people");
  });
  it("describe: one person is singular, at least 1 minute", () => {
    const o = order({ family: { people: [person("ima")], titleLine: null, dedication: null } });
    expect(expectedText(o, "describe")).toBe("This usually takes about 1 minute for 1 person");
  });
  it("characters: 60 s per person", () => {
    expect(expectedText(order(), "characters")).toBe("This usually takes about 3 minutes for 3 people");
  });
  it("making: pages x (page + coloring) typical time", () => {
    expect(expectedText(order({ pagesTotal: 12 }), "making")).toBe("This usually takes about 27 minutes"); // 12 * 135 s
  });
  it("making: null when pagesTotal is unknown or zero", () => {
    expect(expectedText(order({ pagesTotal: null }), "making")).toBeNull();
    expect(expectedText(order({ pagesTotal: 0 }), "making")).toBeNull();
  });
  it("null with no people", () => {
    const o = order({ family: { people: [], titleLine: null, dedication: null } });
    expect(expectedText(o, "describe")).toBeNull();
    expect(expectedText(o, "characters")).toBeNull();
  });
});

describe("heartbeatText", () => {
  it("just now under 2 s, then seconds", () => {
    expect(heartbeatText(0)).toBe("Still working — last update just now");
    expect(heartbeatText(1999)).toBe("Still working — last update just now");
    expect(heartbeatText(2000)).toBe("Still working — last update 2 seconds ago");
    expect(heartbeatText(7400)).toBe("Still working — last update 7 seconds ago");
    expect(heartbeatText(-5)).toBe("Still working — last update just now");
  });
});

describe("percentOf", () => {
  it("rounds to whole percents and clamps", () => {
    expect(percentOf(1, 3)).toBe(33);
    expect(percentOf(2, 3)).toBe(67);
    expect(percentOf(5, 3)).toBe(100);
    expect(percentOf(-1, 3)).toBe(0);
    expect(percentOf(1.5, 3)).toBe(50);
  });
  it("0 when the total is unknown", () => {
    expect(percentOf(2, 0)).toBe(0);
    expect(percentOf(2, -1)).toBe(0);
  });
});

describe("announce rules", () => {
  const info = (done: number, total = 4, extra = {}) => ({
    done,
    total,
    label: "",
    stageLabel: "S",
    nowLine: null,
    etaText: null,
    ...extra,
  });
  it("announcePct uses whole counts: a fractional done crossing 25% does not change it", () => {
    expect(announcePct(info(0.9))).toBe(0);
    expect(announcePct(info(0.9))).toBe(announcePct(info(0)));
    expect(announcePct(info(1))).toBe(25);
    expect(announcePct(info(1.9))).toBe(25);
    expect(announcePct(info(2.4))).toBe(50);
    expect(announcePct(info(0.5, 0))).toBe(0);
  });
  it("a fractional crossing is not announced; a whole one is", () => {
    const prev = { pct: announcePct(info(0)), stage: "S" };
    expect(shouldAnnounce(prev, { pct: announcePct(info(0.9)), stage: "S" })).toBe(false);
    expect(shouldAnnounce(prev, { pct: announcePct(info(1)), stage: "S" })).toBe(true);
  });
  it("shouldAnnounce: first time, stage change, 25% step; not a small change", () => {
    expect(shouldAnnounce(null, { pct: 0, stage: "a" })).toBe(true);
    expect(shouldAnnounce({ pct: 10, stage: "a" }, { pct: 20, stage: "a" })).toBe(false);
    expect(shouldAnnounce({ pct: 10, stage: "a" }, { pct: 25, stage: "a" })).toBe(true);
    expect(shouldAnnounce({ pct: 10, stage: "a" }, { pct: 10, stage: "b" })).toBe(true);
  });
  it("a nowLine-only change does not change the announce inputs", () => {
    const a = runProgress(order({ run: { current: cur({ index: 1, label: "Grandma" }) } }), "describe", T0);
    const b = runProgress(order({ run: { current: cur({ index: 1, label: "Grandpa" }) } }), "describe", T0);
    expect(a.nowLine).not.toBe(b.nowLine);
    expect(
      shouldAnnounce({ pct: announcePct(a), stage: a.stageLabel }, { pct: announcePct(b), stage: b.stageLabel }),
    ).toBe(false);
  });
});
