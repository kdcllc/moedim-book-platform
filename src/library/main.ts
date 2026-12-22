// The library: the published books from GET /api/catalog (no sign-in), each linking to the reader.
import "./library.css";
import type { CatalogEntryView, CatalogListView } from "../create/api-types";
import { DEFAULT_BOOK_ID } from "../create/api-types";

const app = document.getElementById("app") as HTMLElement;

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
  if (book.coverImage) {
    const img = make("img", "lib-cover");
    img.src = book.coverImage;
    img.alt = `Cover of ${book.title}`;
    img.loading = "lazy";
    link.append(img);
  }
  const text = make("span", "lib-text");
  text.append(make("span", "lib-title", book.title));
  if (book.subtitle) text.append(make("span", "lib-subtitle", book.subtitle));
  if (book.ages) text.append(make("span", "lib-ages", `Ages ${book.ages.replace(/^ages\s+/i, "")}`));
  link.append(text);
  item.append(link);
  return item;
}

/** Always shown, so every state of the page has a way back to the story. */
function homeLink(): HTMLElement {
  const home = make("a", "lib-link", "Back to the story");
  home.href = "/";
  return home;
}

function showError(): void {
  const box = make("div", "lib-message");
  box.setAttribute("role", "alert");
  box.append(make("p", "", "The library could not be loaded. Try again later."));
  app.replaceChildren(homeLink(), make("h1", "", "Library"), box);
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
    const res = await fetch("/api/catalog");
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as CatalogListView;
    if (!data || !Array.isArray(data.books)) throw new Error("bad list");
    show(data);
  } catch {
    showError();
  }
}

void load();
