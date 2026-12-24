// The admin's draft preview (/?preview=<id>): what the address opens, how the draft is treated as private, and the
// panel for a picture that is not drawn yet.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assetUrl,
  BookLoadError,
  emptyDraft,
  loadBook,
  pictureUrls,
  previewAssetUrl,
  previewIdFrom,
  previewRefused,
  readerPlan,
} from "../../src/data";
import { buildPage } from "../../src/pageView";
import type { Book, Page } from "../../src/types";

const TOKEN = "a".repeat(32);

describe("previewIdFrom", () => {
  it("takes a valid book id only", () => {
    expect(previewIdFrom("?preview=purim")).toBe("purim");
    expect(previewIdFrom("?preview=../x")).toBeNull();
    expect(previewIdFrom("?preview=")).toBeNull();
    expect(previewIdFrom("?book=purim")).toBeNull();
  });
});

describe("previewAssetUrl", () => {
  it("sends pictures and coloring pages to the draft file route", () => {
    expect(previewAssetUrl("images/p01-1a2b3c4d.jpg", "purim")).toBe(
      "/api/admin/projects/purim/files/images/p01-1a2b3c4d.jpg",
    );
    expect(previewAssetUrl("coloring/p01.png", "purim")).toBe("/api/admin/projects/purim/files/coloring/p01.png");
  });

  it("fetches nothing else", () => {
    for (const file of ["", "book.json", "images/../book.json", "images/a/b.jpg", "https://example.org/a.jpg"])
      expect(previewAssetUrl(file, "purim")).toBe("");
  });
});

describe("readerPlan", () => {
  it("lets a preview win over share, order and book", () => {
    const plan = readerPlan(`?preview=purim&share=${TOKEN}&order=levi&book=hanukkah`);
    expect(plan).toMatchObject({ previewId: "purim", shareToken: null, orderId: null, badShare: false });
    expect(readerPlan("?preview=purim&share=bad").badShare).toBe(false);
  });

  it("treats a preview as a private book", () => {
    expect(readerPlan("?preview=purim")).toMatchObject({
      isPrivate: true,
      noindex: true,
      offline: false,
      searchTags: false,
      makeLink: false,
      positionKey: "preview-purim",
    });
  });

  it("keeps the rules of the other books", () => {
    expect(readerPlan("?book=purim")).toMatchObject({
      previewId: null,
      noindex: false,
      offline: true,
      searchTags: true,
      makeLink: true,
      positionKey: "book.purim",
    });
    expect(readerPlan("?order=levi")).toMatchObject({ noindex: true, offline: false, positionKey: "levi" });
    expect(readerPlan(`?share=${TOKEN}`).positionKey).toBe(`share-${TOKEN.slice(0, 12)}`);
  });
});

describe("preview states", () => {
  it("says a draft with no pages is empty, only in a preview", () => {
    expect(emptyDraft("purim", [])).toBe(true);
    expect(emptyDraft("purim", [{}])).toBe(false);
    expect(emptyDraft(null, [])).toBe(false);
  });

  it("knows a refused preview", () => {
    expect(previewRefused("purim", 401)).toBe(true);
    expect(previewRefused("purim", 404)).toBe(true);
    expect(previewRefused("purim", 500)).toBe(false);
    expect(previewRefused(null, 404)).toBe(false);
  });
});

/** The least of a DOM that `el` and `buildPage` need. */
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
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all()))];
  }
}

const page = (file: string): Page => ({ number: 1, title: "One", text: [], image: { file, alt: "A lamp" } });
const book = { title: "Purim", pages: [page("")], glossary: [] } as unknown as Book;

describe("a draft page", () => {
  afterEach(() => vi.unstubAllGlobals());

  const render = (p: Page): FakeNode[] => {
    vi.stubGlobal("document", { createElement: (t: string) => new FakeNode(t), createTextNode: (t: string) => t });
    return (buildPage(p, book, new Map()) as unknown as FakeNode).all();
  };

  it("shows a panel, and no img, when the picture is not drawn", () => {
    const nodes = render(page(""));
    expect(nodes.filter((n) => n.tag === "img")).toHaveLength(0);
    expect(nodes.find((n) => n.className === "no-picture-text")?.textContent).toBe("Picture not drawn yet");
    expect(nodes.some((n) => n.className === "page-figure no-picture")).toBe(true);
  });

  it("shows the img when there is a picture", () => {
    const nodes = render(page("images/p01.jpg"));
    expect(nodes.filter((n) => n.tag === "img")).toHaveLength(1);
    expect(nodes.some((n) => n.className === "no-picture-text")).toBe(false);
  });

  it("loads from the preview route and names only the pictures that exist", async () => {
    const draft = { ...book, pages: [page(""), page("images/p02.jpg")] };
    const fetched = vi.fn(async () => new Response(JSON.stringify(draft)));
    vi.stubGlobal("fetch", fetched);
    const loaded = await loadBook(null, null, undefined, undefined, "purim");
    expect(fetched).toHaveBeenCalledWith("/api/admin/projects/purim/preview/book.json", expect.anything());
    expect(assetUrl("images/p02.jpg")).toBe("/api/admin/projects/purim/files/images/p02.jpg");
    expect(pictureUrls(loaded.book)).toEqual(["/api/admin/projects/purim/files/images/p02.jpg"]);
  });

  it("does not call an answer that is not a book a refusal", async () => {
    for (const body of ["<!doctype html>", "{}"]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body)),
      );
      const err: unknown = await loadBook(null, null, undefined, undefined, "purim").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(BookLoadError);
    }
  });

  it("reports a refused preview with its status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    await expect(loadBook(null, null, undefined, undefined, "purim")).rejects.toMatchObject({ status: 404 });
  });
});
