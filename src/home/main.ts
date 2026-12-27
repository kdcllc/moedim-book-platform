// The home page of builds with the wizard ("/" without a reader link): a story-led hero, how a family book comes to
// life, the waiting list, then the published books. The header carries the account menu.
import "../library/library.css"; // the book cards
import "./home.css";
import { coverUrl, WAKING_LINE, type WaitState } from "../books";
import { loadMe } from "../create/account";
import type { CatalogEntryView } from "../create/api-types";
import { bookList, loadBooks, make } from "../library/list";
import { mountThemeToggle } from "../shared/theme";
import { mountWaitlist, sendVisit } from "../waitlist/form";
import { waitlistParams } from "../waitlist/params";
import { accountMenu, signInLink } from "./account-menu";

function link(cls: string, text: string, href: string): HTMLAnchorElement {
  const a = make("a", cls, text);
  a.href = href;
  return a;
}

const hanukkahLink = (): HTMLAnchorElement => link("home-link", "Read the Hanukkah book", "/?book=hanukkah");

const SVG_NS = "http://www.w3.org/2000/svg";

/** A small line icon (24×24, stroke = currentColor), hidden from screen readers: the text beside it says it all. */
function icon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "28");
  svg.setAttribute("height", "28");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("home-icon");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

const ICONS = {
  // an open book
  book: ["M2 5.5C4.5 4.5 8 4.5 12 6.5c4-2 7.5-2 10-1V19c-2.5-1-6-1-10 1-4-2-7.5-2-10-1Z", "M12 6.5V20"],
  // a family: two grown-ups and a child
  family: [
    "M7 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    "M17 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
    "M3 21v-5a4 4 0 0 1 7-2.6",
    "M21 21v-5a4 4 0 0 0-7-2.6",
    "M8.5 21v-1.5a3.5 3.5 0 0 1 7 0V21",
  ],
  // a crayon over a page
  color: ["M4 20h16", "M14.5 4.5l5 5L10 19H5v-5Z", "M12.5 6.5l5 5"],
};

interface Chapter {
  icon: keyof typeof ICONS;
  title: string;
  text: string;
}

const CHAPTERS: Chapter[] = [
  {
    icon: "book",
    title: "Choose a story",
    text: "Begin with Hanukkah, the story of Judah the Maccabee and God's holy Temple. Purim and Genesis come next.",
  },
  {
    icon: "family",
    title: "Step into the pictures",
    text: "Your family is painted into the watercolor pictures, right inside the story, as if you had been there.",
  },
  {
    icon: "color",
    title: "Read, talk and color",
    text: "Every page has Scripture, questions to talk about together and a coloring page. And somewhere in the pictures hides a little Maccabee mouse.",
  },
];

function hero(): { section: HTMLElement; art: HTMLElement } {
  const section = make("section", "home-hero");
  section.setAttribute("aria-labelledby", "home-hero-title");
  const text = make("div", "home-hero-text");
  const title = make("h1", "home-hero-title", "Bible stories your family can step into.");
  title.id = "home-hero-title";
  const actions = make("div", "home-actions");
  actions.append(
    link("home-button home-button-primary", "Read The Story of Hanukkah", "/?book=hanukkah"),
    link("home-button home-button-quiet", "Join the waiting list", "#join"),
  );
  text.append(
    make("p", "home-eyebrow", "Picture books for Messianic Jewish families"),
    title,
    make(
      "p",
      "home-lead",
      "Long ago, a small family stood firm for God, and His Temple was made holy again. Our picture books tell the great stories of Scripture, page by page, and soon your own family can step into them.",
    ),
    actions,
  );
  // The cover goes in once the catalog answers; the frame keeps its space so nothing moves.
  const art = make("div", "home-hero-art");
  art.setAttribute("aria-hidden", "true");
  section.append(text, art);
  return { section, art };
}

function chapters(): HTMLElement {
  const section = make("section", "home-story");
  section.setAttribute("aria-labelledby", "home-story-title");
  const title = make("h2", "home-section-title", "How a family book comes to life");
  title.id = "home-story-title";
  const list = make("ol", "home-chapters");
  CHAPTERS.forEach((c, i) => {
    const li = make("li", "home-chapter");
    const mark = make("div", "home-chapter-mark");
    mark.append(icon(ICONS[c.icon]));
    li.append(
      mark,
      make("p", "home-chapter-number", `Chapter ${i + 1}`),
      make("h3", "home-chapter-title", c.title),
      make("p", "home-chapter-text", c.text),
    );
    list.append(li);
  });
  section.append(title, list);
  return section;
}

/** The hero picture: the first published book's cover, framed like a book. */
function showCover(art: HTMLElement, books: readonly CatalogEntryView[]): void {
  const book = books.find((b) => b.id === "hanukkah") ?? books[0];
  const src = book ? coverUrl(book.id, book.coverImage) : null;
  if (!src) return;
  const img = make("img", "home-cover");
  img.src = src;
  img.alt = "";
  img.width = 416;
  img.height = 416;
  img.decoding = "async";
  img.fetchPriority = "high"; // the hero picture, above the fold
  img.addEventListener("load", () => art.classList.add("has-cover"));
  art.replaceChildren(img);
}

/** Fills the section under "Read a book now". While the library wakes up (or offline) the Hanukkah book is offered. */
async function showBooks(box: HTMLElement, art: HTMLElement): Promise<void> {
  const message = (text: string, offer: boolean): void => {
    const line = make("p", "home-message", text);
    line.setAttribute("role", "status");
    box.replaceChildren(line, ...(offer ? [hanukkahLink()] : []));
  };
  try {
    const books = await loadBooks((state: WaitState) => {
      if (state === "waking") message(WAKING_LINE, true);
      else message("Loading the books…", false);
    });
    showCover(art, books);
    if (books.length === 0) message("No books yet.", true);
    else box.replaceChildren(bookList(books));
  } catch {
    message("The books could not be listed.", true);
  }
}

/** Takes the place of the reader's page. */
export function mountHome(): void {
  document.title = "moedim.dev books: Bible stories your family can step into";

  const head = make("header", "home-head");
  const headInner = make("div", "home-head-inner");
  const logoLink = link("home-logo-link", "", "/");
  logoLink.setAttribute("aria-label", "moedim.dev books, home");
  const logo = make("img", "home-logo lib-logo");
  logo.src = "/brand/logo.svg";
  logo.alt = "";
  logo.width = 228;
  logo.height = 64;
  logoLink.append(logo);
  const nav = make("nav", "home-nav");
  nav.setAttribute("aria-label", "Site");
  nav.append(link("home-link", "Library", "/library.html"));
  const account = make("div", "home-account-slot");
  const tools = make("div", "home-tools");
  tools.append(mountThemeToggle(), account);
  headInner.append(logoLink, nav, tools);
  head.append(headInner);

  const { section: heroSection, art } = hero();

  const join = make("section", "home-join");
  join.id = "join";
  join.tabIndex = -1;
  join.setAttribute("aria-label", "Waiting list");
  const form = make("div", "home-waitlist");
  join.append(form);

  const books = make("section", "home-books");
  books.setAttribute("aria-labelledby", "home-books-title");
  const booksTitle = make("h2", "home-section-title", "Read a book now");
  booksTitle.id = "home-books-title";
  const box = make("div", "home-list");
  books.append(booksTitle, make("p", "home-section-lead", "Free to read on any phone, tablet or computer."), box);

  const main = make("main", "home-main");
  main.id = "home-content";
  main.tabIndex = -1;
  const skip = link("home-skip", "Skip to content", "#home-content");
  main.append(heroSection, chapters(), join, books);

  const foot = make("footer", "home-foot");
  const brand = make("span", "", "moedim.dev");
  brand.setAttribute("translate", "no");
  const line = make("p", "");
  line.append(brand, " books: Bible stories for the whole family.");
  foot.append(line);

  document.body.classList.add("home-page");
  document.body.replaceChildren(skip, head, main, foot);

  const { list, variant } = waitlistParams(location.search);
  mountWaitlist(form, {
    list,
    variant,
    headingLevel: 2,
    title: "Be the first to know",
    promise:
      "Personalized Hanukkah, Purim and Genesis books for Messianic Jewish families are coming in 2027. Join the waiting list and we will tell you when they are ready.",
  });
  sendVisit(list, variant);
  void showBooks(box, art);
  void loadMe().then((me) => {
    if (me) {
      nav.append(link("home-link", "Make a book", "/create.html"));
      account.append(accountMenu(me));
    } else {
      account.append(signInLink());
    }
  });
}
