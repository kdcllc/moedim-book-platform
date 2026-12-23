import { describe, expect, it } from "vitest";
import {
  approvalLine,
  canOpen,
  freeNumber,
  mergeBooks,
  moveItem,
  pageLabels,
  pagesLeft,
  parseStep,
  stepItems,
} from "../../src/admin/book-checklist";
import type { BookProjectSummary, CatalogEntryView } from "../../src/create/api-types";

const entry = (id: string, over: Partial<CatalogEntryView> = {}): CatalogEntryView => ({
  id,
  title: `Title ${id}`,
  language: "en",
  status: "published",
  sortOrder: 1,
  version: "1.0.0",
  personalizable: false,
  bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

const project = (id: string, over: Partial<BookProjectSummary> = {}): BookProjectSummary => ({
  id,
  title: `Draft ${id}`,
  step: "manuscript",
  pages: 0,
  publishedVersion: null,
  spentUsd: 0,
  capUsd: 20,
  run: { state: "idle", status: null, startedAt: null, finishedAt: null, spentUsd: 0, error: null, refused: [] },
  updatedAt: "2026-12-02T10:00:00.000Z",
  ...over,
});

describe("steps", () => {
  it("names the five engine steps in order", () => {
    expect(stepItems("manuscript", "manuscript").map((s) => s.label)).toEqual([
      "Manuscript",
      "Approve text",
      "Characters and scenes",
      "Pictures",
      "Publish",
    ]);
  });

  it("opens the reached step and every step before it, never one after", () => {
    expect(canOpen("pictures", "manuscript")).toBe(true);
    expect(canOpen("pictures", "pictures")).toBe(true);
    expect(canOpen("pictures", "publish")).toBe(false);
    expect(canOpen("manuscript", "approve")).toBe(false);
  });

  it("marks the shown step current, earlier ones open and later ones locked", () => {
    const states = stepItems("setup", "approve").map((s) => s.state);
    expect(states).toEqual(["open", "current", "open", "locked", "locked"]);
  });

  it("reads a step from a route part and ignores anything else", () => {
    expect(parseStep("approve")).toBe("approve");
    expect(parseStep("edit")).toBeNull();
    expect(parseStep(undefined)).toBeNull();
  });
});

describe("mergeBooks", () => {
  it("lists catalog books in catalog order, then drafts that are not in the catalog, newest first", () => {
    const rows = mergeBooks(
      [entry("hanukkah"), entry("purim", { status: "draft" })],
      [
        project("old-draft", { updatedAt: "2026-11-01T00:00:00.000Z" }),
        project("new-draft", { updatedAt: "2026-12-05T00:00:00.000Z" }),
      ],
    );
    expect(rows.map((r) => r.id)).toEqual(["hanukkah", "purim", "new-draft", "old-draft"]);
    expect(rows.find((r) => r.id === "new-draft")).toMatchObject({
      status: "draft",
      inCatalog: false,
      hasProject: true,
      version: null,
    });
  });

  it("joins a catalog book with its project: the step shows, the live version stays", () => {
    const [row] = mergeBooks(
      [entry("sukkot")],
      [project("sukkot", { step: "pictures", publishedVersion: "1.0.0", updatedAt: "2026-12-09T00:00:00.000Z" })],
    );
    expect(row).toMatchObject({
      title: "Title sukkot",
      status: "published",
      version: "1.0.0",
      step: "pictures",
      hasProject: true,
      inCatalog: true,
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
  });

  it("shows a published book with no project as editable from its version", () => {
    const [row] = mergeBooks([entry("hanukkah")], []);
    expect(row).toMatchObject({ hasProject: false, step: null, version: "1.0.0", status: "published" });
  });

  it("shows no version for a catalog draft that was never published", () => {
    const [row] = mergeBooks([entry("purim", { status: "draft" })], []);
    expect(row?.version).toBeNull();
  });
});

describe("approval and page order", () => {
  it("counts the pages still to approve and words the count", () => {
    const pages = [{ approved: true }, { approved: false }, { approved: false }];
    expect(pagesLeft(pages)).toBe(2);
    expect(approvalLine(2, 3)).toBe("2 of 3 pages still to approve.");
    expect(approvalLine(1, 3)).toBe("1 of 3 pages still to approve.");
    expect(approvalLine(0, 3)).toBe("All 3 pages are approved.");
    expect(approvalLine(0, 1)).toBe("All 1 page is approved.");
    expect(approvalLine(0, 0)).toBe("There are no pages to approve yet.");
  });

  it("calls page 0 the cover and counts the rest in list order", () => {
    const labels = pageLabels([{ number: 0 }, { number: 5 }, { number: 2 }]);
    expect([...labels]).toEqual([
      [0, "Cover"],
      [5, "Page 1"],
      [2, "Page 2"],
    ]);
  });

  it("moves an item and leaves the list alone when the move is out of range", () => {
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    const same = ["a", "b"];
    expect(moveItem(same, 0, -1)).toBe(same);
    expect(moveItem(same, 1, 2)).toBe(same);
  });

  it("finds a free page number", () => {
    expect(freeNumber([1, 2, 4])).toBe(3);
    expect(freeNumber([0, 1, 2])).toBe(3);
    expect(freeNumber([])).toBe(1);
  });
});
