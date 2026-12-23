import { describe, expect, it } from "vitest";
import { pageName, speechText } from "../../src/pageView";
import type { Book, Page } from "../../src/types";

// The hidden Maccabee mouse hint is shown on screen only; read-aloud never says it.
const HINT = "peeking out from behind the clay jar on the right";
const book = { title: "Book", subtitle: "Sub", pages: [] } as unknown as Book;
const page: Page = {
  number: 4,
  title: "T",
  text: ["One.", "Two."],
  questions: ["Why?"],
  image: { file: "orders/o1/images/page-04.jpg", alt: "a" },
  hiddenMouse: { hint: HINT },
};

describe("read-aloud text of a page with a hidden mouse", () => {
  it("is the same as without the mouse and never contains the hint or the question", () => {
    const plain: Page = { ...page };
    delete plain.hiddenMouse;
    const t = speechText(page, book);
    expect(t).toBe(speechText(plain, book));
    expect(t).toBe("One.\n\nTwo.\n\nWhy?");
    expect(t).not.toContain(HINT);
    expect(t).not.toMatch(/mouse|hint/i);
  });

  it("the cover's read-aloud text leaves the hint out too", () => {
    const cover = { ...page, number: 0, text: [] };
    expect(speechText(cover, book)).toBe("Book. Sub");
  });
});

describe("the name of a page", () => {
  it("is its title, or Page N (Cover for page 0) when the title is blank", () => {
    expect(pageName({ number: 4, title: "The jar" })).toBe("The jar");
    expect(pageName({ number: 4, title: "" })).toBe("Page 4");
    expect(pageName({ number: 4, title: "   " })).toBe("Page 4");
    expect(pageName({ number: 0, title: " " })).toBe("Cover");
  });
});
