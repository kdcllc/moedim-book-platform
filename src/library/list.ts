// The published books of GET /api/catalog (no sign-in) as a list of cards: used by the library and the home page.
import { coverUrl, fetchRetrying, type WaitState } from "../books";
import type { CatalogEntryView, CatalogListView } from "../create/api-types";

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Every book by its id, the default one too: "/" alone is the home page where these lists are shown. */
function readerHref(id: string): string {
  return `/?book=${encodeURIComponent(id)}`;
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

/** The catalog's books that have an id and a title; throws when the catalog cannot be read. */
export async function loadBooks(onWait: (state: WaitState) => void): Promise<CatalogEntryView[]> {
  const res = await fetchRetrying("/api/catalog", undefined, onWait);
  if (!res.ok) throw new Error(String(res.status));
  const data = (await res.json()) as CatalogListView;
  if (!data || !Array.isArray(data.books)) throw new Error("bad list");
  return data.books.filter((b) => typeof b?.id === "string" && typeof b?.title === "string");
}

export function bookList(books: readonly CatalogEntryView[]): HTMLUListElement {
  const ul = make("ul", "lib-list");
  for (const book of books) ul.append(card(book));
  return ul;
}
