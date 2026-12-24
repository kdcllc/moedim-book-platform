import { assetUrl } from "./data";
import { el } from "./dom";
import { referenceUrl } from "./links";
import type { Book, GlossaryEntry, Page } from "./types";

/** A reference as a link to the text online, or plain text when no link can be made. */
function refNode(ref: string, book: Book): Node {
  const url = referenceUrl(ref, book.links);
  if (!url) return document.createTextNode(ref);
  const a = el("a", "ref-link", ref);
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/** Wrap the first appearance on the page of each glossary term in a tappable button.
 *  The story's words are not changed. */
function linkify(text: string, glossary: Map<string, GlossaryEntry>, used: Set<string>): DocumentFragment {
  const frag = document.createDocumentFragment();
  const terms = [...glossary.values()].map((g) => g.term).filter((t) => !used.has(t.toLowerCase()));
  if (!terms.length) {
    frag.append(text);
    return frag;
  }
  terms.sort((a, b) => b.length - a.length);
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const word = m[1] ?? "";
    const key = word.toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    frag.append(text.slice(last, m.index));
    const b = el("button", "gloss", word);
    b.type = "button";
    b.dataset.term = key;
    frag.append(b);
    last = m.index + word.length;
  }
  frag.append(text.slice(last));
  return frag;
}

/** Number of the dedication view; real pages are 0 (cover) and up. */
export const DEDICATION_NUMBER = -1;

/** The dedication as a page view (no picture, no coloring), or null when the book has none. */
export function dedicationView(book: Book): Page | null {
  const text = book.personalization?.dedication?.trim();
  if (!text) return null;
  return { number: DEDICATION_NUMBER, title: "Dedication", text: [text], image: { file: "", alt: "" } };
}

/** The hidden-mouse game under a family picture: the question and a "Need a hint?" disclosure. */
export function buildMouseHunt(hint: string, name?: string): HTMLElement {
  const box = el("div", "mouse-hunt");
  box.append(el("p", "mouse-question", `\u{1F42D} Can you find the hidden ${name?.trim() || "Maccabee mouse"}?`));
  const details = el("details", "mouse-hint");
  details.append(el("summary", null, "Need a hint?"));
  // textContent only: the hint comes from the order book, never HTML.
  details.append(el("p", "mouse-hint-text", hint));
  box.append(details);
  return box;
}

/** A page's name for headings, labels and lists: its title, or "Page N" when the title is blank ("Cover" for page 0). */
export function pageName(page: Pick<Page, "number" | "title">): string {
  const t = page.title?.trim();
  if (t) return t;
  return page.number === 0 ? "Cover" : `Page ${page.number}`;
}

export function buildPage(page: Page, book: Book, glossary: Map<string, GlossaryEntry>): HTMLElement {
  if (page.number === DEDICATION_NUMBER) return buildDedication(page);
  const root = el("article", "page");
  const isCover = page.number === 0;
  if (isCover) root.classList.add("cover");
  root.setAttribute("aria-label", isCover ? book.title : pageName(page));

  root.append(page.image.file ? buildPicture(page) : buildNoPicture());

  const body = el("div", "page-body");
  root.append(body);
  // Under the picture: first in the body on story pages, after the title block on the cover.
  const mouseHint = page.hiddenMouse?.hint?.trim();
  const mouseHunt = mouseHint ? buildMouseHunt(mouseHint, page.hiddenMouse?.name) : null;

  if (isCover) {
    body.append(el("h2", "page-title", book.title));
    const titleLine = book.personalization?.titleLine;
    if (titleLine) body.append(el("p", "cover-title-line", titleLine));
    if (book.subtitle) body.append(el("p", "cover-sub", book.subtitle));
    if (book.publisher) {
      const pub = el("p", "cover-publisher", "Published by ");
      const a = el("a", "publisher-link", book.publisher.name);
      a.href = book.publisher.url;
      a.target = "_blank";
      a.rel = "noopener";
      pub.append(a);
      body.append(pub);
    }
    if (mouseHunt) body.append(mouseHunt);
    body.append(el("p", "swipe-hint", "Swipe to turn the page →"));
    return root;
  }

  if (mouseHunt) body.append(mouseHunt);
  if (book.showPageTitles !== false && page.title?.trim()) body.append(el("h2", "page-title", page.title));

  if (page.text.length) {
    const textBox = el("div", "page-text");
    const used = new Set<string>();
    for (const para of page.text) {
      const p = el("p");
      p.append(linkify(para, glossary, used));
      textBox.append(p);
    }
    body.append(textBox);
  }

  if (page.questions?.length) {
    const list = el("ol", "questions");
    for (const q of page.questions) list.append(el("li", null, q));
    body.append(list);
  }

  if (page.references?.length) {
    const refs = el("p", "refs", "Read it yourself: ");
    page.references.forEach((ref, i) => {
      if (i) refs.append("; ");
      refs.append(refNode(ref, book));
    });
    body.append(refs);
  }
  return root;
}

function buildPicture(page: Page): HTMLElement {
  const figure = el("div", "page-figure");
  const src = assetUrl(page.image.file);
  // CSSOM, not a style attribute: the production CSP (style-src 'self') blocks inline styles.
  figure.style.setProperty(
    "--pic",
    `url("${src.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\A ").replace(/\r/g, "\\D ")}")`,
  );
  const img = el("img", "page-image");
  img.alt = page.image.alt;
  img.decoding = "async";
  img.addEventListener("error", () => figure.classList.add("missing"), { once: true });
  img.src = src;
  figure.append(img);
  return figure;
}

/** A draft page whose picture is not drawn yet: a panel of the picture's size. */
function buildNoPicture(): HTMLElement {
  const figure = el("div", "page-figure no-picture");
  figure.append(el("p", "no-picture-text", "Picture not drawn yet"));
  return figure;
}

function buildDedication(page: Page): HTMLElement {
  const root = el("article", "page dedication");
  root.setAttribute("aria-label", page.title);
  const body = el("div", "page-body");
  body.append(el("h2", "page-title", page.title));
  // textContent only: the dedication is the family's own text, never HTML.
  body.append(el("p", "dedication-text", page.text.join("\n")));
  root.append(body);
  return root;
}

/** Plain text of a page for read-aloud. */
export function speechText(page: Page, book: Book): string {
  if (page.number === DEDICATION_NUMBER) return `${page.title}.\n\n${page.text.join("\n\n")}`;
  if (page.number === 0) {
    const line = book.personalization?.titleLine;
    return `${book.title}. ${line ? line + ". " : ""}${book.subtitle ?? ""}`;
  }
  return [...page.text, ...(page.questions ?? [])].join("\n\n");
}
