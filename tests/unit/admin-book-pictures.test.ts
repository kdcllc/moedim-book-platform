import { describe, expect, it } from "vitest";
import { serverChanged } from "../../src/admin/book-checklist";
import { coloringState, finishedLine, pictureState } from "../../src/admin/views/book-pictures";
import { nextVersion, problemTarget, problemWords } from "../../src/admin/views/book-publish";
import type { BookProjectView } from "../../src/create/api-types";

const image = (over: Partial<{ accepted: boolean; stale: boolean }> = {}) => ({
  file: "p1.jpg",
  url: "/x/p1.jpg",
  accepted: false,
  previous: null,
  stale: false,
  ...over,
});
const coloring = (stale = false) => ({ file: "c1.png", url: "/x/c1.png", previous: null, stale });

describe("picture and coloring states", () => {
  it("tells missing, new, accepted and stale apart; stale wins over accepted", () => {
    expect(pictureState({ image: null })).toBe("missing");
    expect(pictureState({ image: image() })).toBe("new");
    expect(pictureState({ image: image({ accepted: true }) })).toBe("accepted");
    expect(pictureState({ image: image({ accepted: true, stale: true }) })).toBe("stale");
  });

  it("tells a coloring page that is missing, ready or made for an older picture", () => {
    expect(coloringState({ coloring: null })).toBe("missing");
    expect(coloringState({ coloring: coloring() })).toBe("ready");
    expect(coloringState({ coloring: coloring(true) })).toBe("stale");
  });
});

describe("finishedLine", () => {
  it("counts pictures of every page and coloring pages of the accepted non-cover pages only", () => {
    const pages = [
      { number: 0, image: image({ accepted: true }), coloring: null },
      { number: 1, image: image({ accepted: true }), coloring: coloring() },
      { number: 2, image: image(), coloring: null },
      { number: 3, image: null, coloring: null },
    ];
    expect(finishedLine(pages)).toBe("3 of 4 pictures and 1 of 1 coloring pages are made.");
  });
});

describe("publish problems", () => {
  it("sends each problem to the step that fixes it", () => {
    expect(problemTarget("the book has no pages")).toBe("manuscript");
    expect(problemTarget("page 2: the words are not approved")).toBe("approve");
    expect(problemTarget("page 2: no picture scene")).toBe("setup");
    expect(problemTarget("page 2: no picture")).toBe("pictures");
    expect(problemTarget("page 2: the coloring page is for an older picture")).toBe("pictures");
  });

  it("words a problem with the page's label on screen", () => {
    const labels = new Map([
      [0, "Cover"],
      [5, "Page 1"],
    ]);
    expect(problemWords("page 5: no picture", labels)).toBe("Page 1: no picture.");
    expect(problemWords("page 0: no picture", labels)).toBe("Cover: no picture.");
    expect(problemWords("page 9: no picture", labels)).toBe("Page 9: no picture.");
  });
});

describe("nextVersion", () => {
  it("starts at 1.0.0, then raises the patch or the minor", () => {
    expect(nextVersion(null, "patch")).toBe("1.0.0");
    expect(nextVersion(null, "minor")).toBe("1.0.0");
    expect(nextVersion("1.0.9", "patch")).toBe("1.0.10");
    expect(nextVersion("1.4.2", "minor")).toBe("1.5.0");
  });
});

describe("conflicts on style, characters and scenes", () => {
  const view = (over: { style?: string; desc?: string; scene?: string | null }): BookProjectView =>
    ({
      pages: [{ number: 1, scene: over.scene === null ? null : { prompt: over.scene ?? "s", alt: "a", cast: [] } }],
      style: { imageStyle: over.style ?? "i", coloringStyle: "c", promptRules: ["r"] },
      cast: [{ id: "maya", description: over.desc ?? "d" }],
    }) as unknown as BookProjectView;

  it("notices a server change under a typed style, character or scene field", () => {
    const base = view({});
    expect(serverChanged(base, view({ style: "other" }), ["style:image"])).toBe(true);
    expect(serverChanged(base, view({ style: "other" }), ["style:coloring", "style:rules"])).toBe(false);
    expect(serverChanged(base, view({ desc: "other" }), ["cast:maya:desc"])).toBe(true);
    expect(serverChanged(base, view({ scene: "other" }), ["scene:1:prompt"])).toBe(true);
    expect(serverChanged(base, view({ scene: "other" }), ["scene:1:alt"])).toBe(false);
  });

  it("takes a vanished character or page as a change, and a scene that was never there as empty", () => {
    const gone = { ...view({}), cast: [], pages: [] } as unknown as BookProjectView;
    expect(serverChanged(view({}), gone, ["cast:maya:desc"])).toBe(true);
    expect(serverChanged(view({}), gone, ["scene:1:prompt"])).toBe(true);
    expect(serverChanged(view({ scene: null }), view({ scene: null }), ["scene:1:prompt"])).toBe(false);
  });
});
