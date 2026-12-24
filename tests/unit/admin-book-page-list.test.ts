import { describe, expect, it, vi } from "vitest";
import {
  currentIndex,
  keyTarget,
  moveWithSave,
  nameOf,
  neighbours,
  optionText,
  sceneState,
} from "../../src/admin/views/book-page-list";

const PAGES = [0, 1, 2, 5];

describe("page list model", () => {
  it("opens the asked page, and the first one when it is unknown", () => {
    expect(currentIndex(PAGES, 5)).toBe(3);
    expect(currentIndex(PAGES, 9)).toBe(0);
    expect(currentIndex(PAGES, undefined)).toBe(0);
  });

  it("has no Previous at the start and no Next at the end", () => {
    expect(neighbours(PAGES, 0)).toEqual({ previous: null, next: 1 });
    expect(neighbours(PAGES, 2)).toEqual({ previous: 1, next: 5 });
    expect(neighbours(PAGES, 3)).toEqual({ previous: 2, next: null });
  });

  it("moves within the list with arrow, Home and End keys", () => {
    expect(keyTarget("ArrowDown", 1, 4)).toBe(2);
    expect(keyTarget("ArrowDown", 3, 4)).toBe(3);
    expect(keyTarget("ArrowUp", 0, 4)).toBe(0);
    expect(keyTarget("Home", 2, 4)).toBe(0);
    expect(keyTarget("End", 0, 4)).toBe(3);
    expect(keyTarget("Enter", 1, 4)).toBeNull();
  });

  it("saves typed changes before it moves", async () => {
    const save = vi.fn(async () => true);
    await expect(moveWithSave(1, 2, () => true, save)).resolves.toBe(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("stays on the page when the save fails", async () => {
    await expect(
      moveWithSave(
        1,
        2,
        () => true,
        async () => false,
      ),
    ).resolves.toBe(1);
  });

  it("moves without saving when nothing was typed", async () => {
    const save = vi.fn(async () => false);
    await expect(moveWithSave(1, 2, () => false, save)).resolves.toBe(2);
    expect(save).not.toHaveBeenCalled();
  });

  it("names the scene state: none, saved, changed", () => {
    expect(sceneState(false, false)).toBe("none");
    expect(sceneState(true, false)).toBe("saved");
    expect(sceneState(true, true)).toBe("changed");
    expect(sceneState(false, true)).toBe("changed");
  });

  it("names a page with its title, and the picker adds the state", () => {
    expect(nameOf({ label: "Page 3", title: "The Temple" })).toBe("Page 3: The Temple");
    expect(nameOf({ label: "Cover", title: "" })).toBe("Cover");
    expect(optionText({ label: "Page 3", title: "The Temple" }, "Saved")).toBe("Page 3: The Temple — Saved");
  });
});
