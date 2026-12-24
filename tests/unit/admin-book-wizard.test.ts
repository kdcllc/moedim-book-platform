import { describe, expect, it } from "vitest";
import { canOpenPart, idFromTitle, nextPart, parsePart, partAfterRun, partLine } from "../../src/admin/book-checklist";
import { BOOK_IDEAS } from "../../src/admin/book-ideas";

const run = (state: string, step?: string) => ({ state, current: step ? { step } : null }) as never;
const view = (pages: number, outline: number, r = run("idle")) =>
  ({
    pages: Array.from({ length: pages }, (_, i) => ({ number: i })),
    outline: outline ? Array.from({ length: outline }, (_, i) => ({ number: i })) : null,
    run: r,
  }) as never;

describe("idFromTitle", () => {
  it("makes a web name from a title", () => {
    expect(idFromTitle("The Story of Esther")).toBe("the-story-of-esther");
    expect(idFromTitle("  Ruth & Naomi: A Harvest!  ")).toBe("ruth-naomi-a-harvest");
    expect(idFromTitle("Café Étoile")).toBe("cafe-etoile");
  });
  it("turns ß, æ, ø, œ and ł into letters", () => {
    expect(idFromTitle("Straße")).toBe("strasse");
    expect(idFromTitle("Ærø Øresund Œuvre Łódź")).toBe("aero-oresund-oeuvre-lodz");
  });
  it("gives nothing for a title with no usable letters", () => {
    expect(idFromTitle("מגילת אסתר")).toBe("");
    expect(idFromTitle("---")).toBe("");
  });
  it("keeps at most 40 characters and no trailing hyphen", () => {
    const id = idFromTitle(`${"a".repeat(39)} bbbb`);
    expect(id.length).toBeLessThanOrEqual(40);
    expect(id.endsWith("-")).toBe(false);
  });
});

describe("manuscript parts", () => {
  it("parses and words the parts", () => {
    expect(parsePart("outline")).toBe("outline");
    expect(parsePart("x")).toBeNull();
    expect(partLine("upload")).toBe("Part 1 of 3: Upload your file");
    expect(partLine("pages")).toBe("Part 3 of 3: Read and edit the pages");
  });
  it("opens the part that is next to do", () => {
    expect(nextPart(view(0, 0))).toBe("describe");
    expect(nextPart(view(0, 3))).toBe("outline");
    expect(nextPart(view(4, 3))).toBe("pages");
    expect(nextPart(view(0, 3, run("running", "drafts")))).toBe("outline");
    expect(nextPart(view(0, 0, run("running", "outline")))).toBe("describe");
    expect(nextPart(view(0, 0), "upload")).toBe("upload");
    expect(nextPart(view(2, 0), "upload")).toBe("pages");
  });
  it("opens later parts only when they have something to show", () => {
    expect(canOpenPart(view(0, 0), "outline")).toBe(false);
    expect(canOpenPart(view(0, 0), "pages")).toBe(false);
    expect(canOpenPart(view(2, 2), "pages")).toBe(true);
    expect(canOpenPart(view(0, 0), "upload")).toBe(true);
  });
  it("says where a finished run leads", () => {
    expect(partAfterRun("outline")).toEqual({ from: "describe", to: "outline" });
    expect(partAfterRun("drafts")).toEqual({ from: "outline", to: "pages" });
    expect(partAfterRun("sheets")).toBeNull();
    expect(partAfterRun(null)).toBeNull();
  });
});

describe("book ideas", () => {
  it("has the four feasts with passages and no quotation marks", () => {
    expect(BOOK_IDEAS.map((i) => i.name)).toEqual(["Purim", "Passover", "Shavuot", "Sukkot"]);
    for (const i of BOOK_IDEAS) {
      expect(i.passages).not.toBe("");
      expect(i.topic).not.toMatch(/["“”]/);
    }
  });
});
