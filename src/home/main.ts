// The home page of builds with the wizard ("/" without a reader link): the waiting list, then the published books.
import "../library/library.css"; // the book cards
import "./home.css";
import { WAKING_LINE, type WaitState } from "../books";
import { loadMe } from "../create/account";
import { bookList, loadBooks, make } from "../library/list";
import { mountThemeToggle } from "../shared/theme";
import { mountWaitlist, sendVisit } from "../waitlist/form";
import { waitlistParams } from "../waitlist/params";

function link(cls: string, text: string, href: string): HTMLAnchorElement {
  const a = make("a", cls, text);
  a.href = href;
  return a;
}

const hanukkahLink = (): HTMLAnchorElement => link("home-link", "Read the Hanukkah book", "/?book=hanukkah");

/** Fills the section under "Read a book now". While the library wakes up (or offline) the Hanukkah book is offered. */
async function showBooks(box: HTMLElement): Promise<void> {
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
  const logo = make("img", "home-logo lib-logo");
  logo.src = "/brand/logo.svg";
  logo.alt = "moedim.dev books";
  logo.width = 228;
  logo.height = 64;
  const nav = make("nav", "home-nav");
  nav.setAttribute("aria-label", "Site");
  nav.append(link("home-link", "Library", "/library.html"));
  head.append(logo, nav, mountThemeToggle());

  const form = make("div", "home-waitlist");
  const books = make("section", "home-books");
  const box = make("div", "home-list");
  books.append(make("h2", "home-title", "Read a book now"), box);
  const main = make("main", "home-main");
  main.append(form, books);

  document.body.classList.add("home-page");
  document.body.replaceChildren(head, main);

  const { list, variant } = waitlistParams(location.search);
  mountWaitlist(form, { list, variant, headingLevel: 1 });
  sendVisit(list, variant);
  void showBooks(box);
  void loadMe().then((me) => {
    if (me) nav.append(link("home-link", "Make a book", "/create.html"));
  });
}
