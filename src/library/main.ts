// The library: the published books from GET /api/catalog (no sign-in), each linking to the reader.
import "./library.css";
import { WAKING_LINE, type WaitState } from "../books";
import type { CatalogEntryView } from "../create/api-types";
import { mountThemeToggle } from "../shared/theme";
import { bookList, loadBooks, make } from "./list";

const app = document.getElementById("app") as HTMLElement;
// Mounted once: each mount adds a storage listener. The header of every state takes this same node.
const themeToggle = mountThemeToggle();

/** Always shown, so every state of the page has a way back to the home page. */
function homeLink(): HTMLElement {
  const head = make("header", "lib-head");
  const logo = make("img", "lib-logo");
  logo.src = "/brand/logo.svg";
  logo.alt = "moedim.dev books";
  logo.width = 228;
  logo.height = 64;
  const home = make("a", "lib-link", "Home");
  home.href = "/";
  head.append(logo, home, themeToggle);
  return head;
}

function showError(): void {
  const box = make("div", "lib-message");
  box.setAttribute("role", "alert");
  box.append(make("p", "", "The library could not be loaded. Try again later."));
  const retry = make("button", "lib-link", "Try again");
  retry.type = "button";
  retry.addEventListener("click", () => void load());
  box.append(retry);
  app.replaceChildren(homeLink(), make("h1", "", "Library"), box);
  retry.focus();
}

/** The loading line is a live region: after 4 s or a first failure it says the library is waking up. */
function showWait(state: WaitState): void {
  let line = app.querySelector<HTMLElement>(".lib-wait");
  if (!line) {
    line = make("p", "lib-message lib-wait");
    line.setAttribute("role", "status");
    app.replaceChildren(homeLink(), make("h1", "", "Library"), line);
  }
  const text = state === "waking" ? WAKING_LINE : "Loading the library…";
  if (line.textContent !== text) line.textContent = text;
}

function show(books: CatalogEntryView[]): void {
  const heading = make("h1", "", "Library");
  if (books.length === 0) {
    app.replaceChildren(homeLink(), heading, make("p", "lib-message", "No books yet."));
    return;
  }
  app.replaceChildren(homeLink(), heading, bookList(books));
}

async function load(): Promise<void> {
  try {
    show(await loadBooks(showWait));
  } catch {
    showError();
  }
}

void load();
