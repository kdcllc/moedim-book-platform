// A page an upload leaves with only questions (no paragraphs, and no heading) must show in the reader, read aloud, and
// lay out in the PDF as it is.
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPage, speechText } from "../../src/pageView";
import type { Book, Page } from "../../src/types";

// @ts-expect-error plain .mjs script, no type declarations
const layout = (await import("../../scripts/pdf/layout.mjs")) as {
  planPages: (b: unknown) => Array<{ kind: string; number: number; questions: string[]; paragraphs: string[] }>;
  pageHtml: (d: unknown, o: unknown) => string;
};

const page: Page = {
  number: 3,
  title: "",
  text: [],
  questions: ["Who lit the lamp?", "When was it lit?"],
  references: [],
  image: { file: "images/p03.jpg", alt: "A lamp" },
};
const book = {
  title: "Book",
  pages: [page],
  glossary: [],
  showPageTitles: true,
  publisher: { name: "p", url: "https://example.org" },
  version: "1.0.0",
} as unknown as Book;

/** The least of a DOM that `el` and `buildPage` need: nodes with a tag, class, text and children. */
class FakeNode {
  children: Array<FakeNode | string> = [];
  className = "";
  textContent = "";
  style = { setProperty: () => undefined };
  classList = {
    add: (c: string) => {
      this.className += ` ${c}`;
    },
  };
  constructor(public tag: string) {}
  append(...n: Array<FakeNode | string>) {
    this.children.push(...n);
  }
  setAttribute() {}
  addEventListener() {}
  find(tag: string, cls: string): FakeNode[] {
    const own = this.tag === tag && this.className.split(" ").includes(cls) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.find(tag, cls)))];
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("a page with only questions", () => {
  it("shows its questions in the reader, with no paragraph box", () => {
    vi.stubGlobal("document", { createElement: (t: string) => new FakeNode(t), createTextNode: (t: string) => t });
    const root = buildPage(page, book, new Map()) as unknown as FakeNode;
    expect(root.find("div", "page-text")).toHaveLength(0);
    const list = root.find("ol", "questions");
    expect(list).toHaveLength(1);
    expect(list[0]?.children.map((li) => (li as FakeNode).textContent)).toEqual(page.questions);
  });

  it("reads the questions aloud", () => {
    expect(speechText(page, book)).toBe("Who lit the lamp?\n\nWhen was it lit?");
  });

  it("lays out in the PDF as a text page with its questions, and no empty heading", () => {
    const planned = layout.planPages({ ...book, pages: [{ ...page, number: 0 }, page] });
    const text = planned.find((p) => p.kind === "text" && p.number === 3);
    if (!text) throw new Error("no text page");
    expect(text.questions).toEqual(page.questions);
    expect(text.paragraphs).toEqual([]);
    const html = layout.pageHtml(text, {});
    expect(html).toContain('<ol class="questions"><li>Who lit the lamp?</li><li>When was it lit?</li></ol>');
    expect(html).not.toContain("<h2>");
  });
});
