// The library: the published books from GET /api/catalog (no sign-in), each linking to the reader.
import "./library.css";
import { coverUrl, fetchRetrying, WAKING_LINE, type WaitState } from "../books";
import type { CatalogEntryView, CatalogListView } from "../create/api-types";
import { DEFAULT_BOOK_ID } from "../create/api-types";
import { mountThemeToggle } from "../shared/theme";

const app = document.getElementById("app") as HTMLElement;
// Mounted once: each mount adds a storage listener. The header of every state takes this same node.
const themeToggle = mountThemeToggle();

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function readerHref(id: string): string {
  return id === DEFAULT_BOOK_ID ? "/" : `/?book=${encodeURIComponent(id)}`;
}

function card(book: CatalogEntryView): HTMLElement {
  const item = make("li", "lib-item");
  const link = make("a", "lib-card");
  link.href = readerHref(book.id);
  const cover = coverUrl(book.id, book.coverImage);
  if (cover) {
    const img = make("img", "lib-cover");
    img.src = cover;
    img.alt = `Cover of ${book.title}`;
    img.loading = "lazy";
    link.append(img);
  }
  const text = make("span", "lib-text");
  text.append(make("span", "lib-title", book.title));
  if (book.subtitle) text.append(make("span", "lib-subtitle", book.subtitle));
  if (book.ages) text.append(make("span", "lib-ages", `Ages ${book.ages.replace(/^ages\s+/i, "")}`));
  link.append(text);
  // An ordinary link to the book's own page (the one search engines list), beside the card that opens the reader.
  const about = make("a", "lib-link lib-about", `About ${book.title}`);
  about.href = `/books/${encodeURIComponent(book.id)}`;
  item.append(link, about);
  return item;
}

/** Always shown, so every state of the page has a way back to the story. */
function homeLink(): HTMLElement {
  const head = make("header", "lib-head");
  const logo = make("img", "lib-logo");
  logo.src = "/brand/logo.svg";
  logo.alt = "moedim.dev books";
  logo.width = 228;
  logo.height = 64;
  const home = make("a", "lib-link", "Back to the story");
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

function show(list: CatalogListView): void {
  const heading = make("h1", "", "Library");
  const books = list.books.filter((b) => typeof b?.id === "string" && typeof b?.title === "string");
  if (books.length === 0) {
    app.replaceChildren(homeLink(), heading, make("p", "lib-message", "No books yet."));
    return;
  }
  const ul = make("ul", "lib-list");
  for (const book of books) ul.append(card(book));
  app.replaceChildren(homeLink(), heading, ul);
}

async function load(): Promise<void> {
  try {
    const res = await fetchRetrying("/api/catalog", undefined, showWait);
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as CatalogListView;
    if (!data || !Array.isArray(data.books)) throw new Error("bad list");
    show(data);
  } catch {
    showError();
  }
}

void load();
