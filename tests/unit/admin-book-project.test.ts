import { describe, expect, it } from "vitest";
import {
  CONFLICT_TEXT,
  dollars,
  estimateLine,
  isConflict,
  runNote,
  runProgress,
  sentence,
  serverChanged,
  shouldPoll,
  spendLine,
  toLines,
  toList,
  toParagraphs,
} from "../../src/admin/book-checklist";
import { mayLeave, setLeaveGuard } from "../../src/admin/router";
import type { BookProjectView, BookRunView } from "../../src/create/api-types";

const run = (over: Partial<BookRunView> = {}): BookRunView => ({
  state: "idle",
  status: null,
  startedAt: null,
  finishedAt: null,
  spentUsd: 0,
  error: null,
  refused: [],
  ...over,
});

describe("money lines", () => {
  it("shows the spend against the limit", () => {
    expect(spendLine(1.2, 20)).toBe("Spent $1.20 of the $20.00 limit for this book. $18.80 left.");
    expect(spendLine(25, 20)).toContain("$0.00 left.");
  });

  it("puts the estimate before the spend and warns only when the limit would pass", () => {
    expect(estimateLine(0.4, 7, 1, 20)).toBe(`About $0.40 for 7 items. ${spendLine(1, 20)}`);
    expect(estimateLine(0.1, 1, 0, 20)).toContain("About $0.10 for 1 item.");
    expect(estimateLine(5, 3, 15, 20)).not.toContain("pass the limit");
    expect(estimateLine(5.01, 3, 15, 20)).toContain("may pass the limit");
    expect(dollars(Number.NaN)).toBe("$0.00");
  });
});

describe("running work", () => {
  it("has progress only while running", () => {
    expect(runProgress(run({ state: "done" }))).toBeNull();
    expect(runProgress(run({ state: "running" }))).toMatchObject({ done: 0, total: 0, stageLabel: "Starting" });
  });

  it("reads the item being worked on", () => {
    const p = runProgress(
      run({
        state: "running",
        current: { step: "drafts", index: 3, total: 8, label: "Page 3", itemStartedAt: "x", avgItemMs: null },
      }),
    );
    expect(p).toEqual({
      done: 2,
      total: 8,
      label: "Drafting the pages: Page 3 (3 of 8)",
      stageLabel: "Drafting the pages",
    });
  });

  it("says how a finished run ended, in plain words", () => {
    expect(runNote(run())).toBeNull();
    expect(runNote(run({ state: "running" }))).toBeNull();
    expect(runNote(run({ state: "done", spentUsd: 1.5 }))?.text).toBe("The last run finished. It spent $1.50.");
    expect(runNote(run({ state: "stopped", status: "stopped: spend cap" }))).toMatchObject({ kind: "warn" });
    expect(runNote(run({ state: "stopped", status: "stopped: spend cap" }))?.text).toContain("spending limit");
    const failed = runNote(run({ state: "failed", error: "the model did not answer" }));
    expect(failed?.kind).toBe("bad");
    expect(failed?.text).toContain("The model did not answer.");
    expect(failed?.text).toContain("you can run it again");
  });
});

describe("polling", () => {
  it("polls only a running job on a visible page", () => {
    expect(shouldPoll(true, run({ state: "running" }))).toBe(true);
    expect(shouldPoll(false, run({ state: "running" }))).toBe(false);
    expect(shouldPoll(true, run({ state: "done" }))).toBe(false);
    expect(shouldPoll(true, run())).toBe(false);
  });
});

describe("errors and typed words", () => {
  it("separates a lost write race from other conflicts", () => {
    expect(isConflict(409, "the book changed since you opened it; reload it and try again")).toBe(true);
    expect(isConflict(409, "the words of this page changed; reload the book")).toBe(true);
    expect(isConflict(409, "a run is already going")).toBe(false);
    expect(isConflict(409, "nothing to do: no item is missing or out of date for this step")).toBe(false);
    expect(isConflict(400, "the book changed")).toBe(false);
    expect(CONFLICT_TEXT).toContain("Your words are still here");
  });

  it("turns a server message into a sentence", () => {
    expect(sentence("the file is empty")).toBe("The file is empty.");
    expect(sentence("Already done.")).toBe("Already done.");
    expect(sentence("  ")).toBe("");
  });

  it("splits typed words the way the forms send them", () => {
    expect(toParagraphs("One.\n\n  Two\nstill two.\n\n\n\nThree.")).toEqual(["One.", "Two\nstill two.", "Three."]);
    expect(toList("Daniel 3, Esther 4,\n ,")).toEqual(["Daniel 3", "Esther 4"]);
    expect(toLines("Why?\n\n How? \n")).toEqual(["Why?", "How?"]);
  });
});

describe("leaving with unsaved words", () => {
  it("asks only when a guard says there are unsaved words", () => {
    const asked: string[] = [];
    const yes = (m: string): boolean => {
      asked.push(m);
      return true;
    };
    const no = (m: string): boolean => {
      asked.push(m);
      return false;
    };
    setLeaveGuard(null);
    expect(mayLeave(no)).toBe(true);
    expect(asked).toEqual([]);
    setLeaveGuard(() => null);
    expect(mayLeave(no)).toBe(true);
    setLeaveGuard(() => "Unsaved words.");
    expect(mayLeave(no)).toBe(false);
    expect(mayLeave(yes)).toBe(true);
    expect(asked).toEqual(["Unsaved words.", "Unsaved words."]);
    setLeaveGuard(null);
  });
});

describe("did someone change the words being typed", () => {
  const view = (title: string, text: string[]): BookProjectView =>
    ({
      pages: [{ number: 1, title, text, references: [], questions: undefined }],
      outline: [{ number: 1, title: "Item", summary: "About.", references: [] }],
      brief: null,
    }) as unknown as BookProjectView;

  it("is true only for a typed field whose saved words differ", () => {
    const before = view("One", ["a", "b"]);
    const after = view("One", ["a", "c"]);
    expect(serverChanged(before, after, ["page:1:text"])).toBe(true);
    expect(serverChanged(before, after, ["page:1:title"])).toBe(false);
    expect(serverChanged(before, after, ["page:1:title", "page:1:text"])).toBe(true);
  });

  it("ignores fields that have no saved counterpart and takes a vanished page as a change", () => {
    const before = view("One", ["a"]);
    expect(serverChanged(before, view("Two", ["z"]), ["note:1:", "newpage:title", "outline-new:summary"])).toBe(false);
    const gone = { ...before, pages: [] } as unknown as BookProjectView;
    expect(serverChanged(before, gone, ["page:1:text"])).toBe(true);
    expect(serverChanged(before, view("One", ["a"]), ["outline:1:summary", "page:1:refs"])).toBe(false);
  });
});
