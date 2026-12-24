// The search-engine pages: sitemap, one page per published book, the plain not-found page and their style sheet.
// Pure rendering (strings in, strings out); nothing here reads a store. Contract: docs/family-book/ux-api.md, "Site pages".
// Every value that comes from a book or a catalog record is escaped for the place it lands in (HTML text, attribute,
// XML text, JSON inside a script block).

const SITE_NAME = "moedim.dev";
const DESCRIPTION_MAX = 160;
const TITLES_MAX = 60;
const W3C_DATETIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
const LANGUAGE = /^[a-z]{2}(-[A-Z]{2})?$/;
const AGES = /^\d{1,2}(-\d{1,2}|\+)?$/;

/** Escapes text for HTML text and quoted attributes, and for XML text. */
export function escapeMarkup(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON for a script block: no character that could close the block or start a comment. */
export function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** The first words of a text, at most `max` characters, cut at a word; "…" marks a cut. Duplicate of shortDescription in src/books.ts. */
export function shortDescription(text: string, max = DESCRIPTION_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–—]+$/, "")}…`;
}

export interface SiteBook {
  id: string;
  title: string;
  subtitle?: string;
  ages?: string;
  language: string;
  coverImage?: string;
  updatedAt: string;
}

/** What a book page shows from the stored book.json; every field is optional because the file is data. */
interface BookFacts {
  publisher: string;
  coverFile: string | null;
  coverAlt: string | null;
  pageTitles: string[];
  firstTitle: string | null;
  firstText: string[];
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Reads the facts of a book page from a parsed book.json, ignoring anything that is not the expected shape. */
function bookFacts(book: unknown): BookFacts {
  const b = (book && typeof book === "object" ? book : {}) as Record<string, unknown>;
  const pages = (Array.isArray(b.pages) ? b.pages : []).filter(
    (p): p is Record<string, unknown> => !!p && typeof p === "object",
  );
  const pub = b.publisher && typeof b.publisher === "object" ? str((b.publisher as Record<string, unknown>).name) : "";
  const cover =
    pages[0]?.image && typeof pages[0].image === "object" ? (pages[0].image as Record<string, unknown>) : null;
  const paragraphs = (p: Record<string, unknown>): string[] =>
    (Array.isArray(p.text) ? p.text : []).map(str).filter((t) => t !== "");
  const first = pages.find((p) => paragraphs(p).length > 0);
  return {
    publisher: pub || SITE_NAME,
    coverFile: cover ? str(cover.file).split("/").pop() || null : null,
    coverAlt: cover ? str(cover.alt) || null : null,
    pageTitles: pages
      .slice(1)
      .map((p) => str(p.title))
      .filter((t) => t !== "")
      .slice(0, TITLES_MAX),
    firstTitle: first ? str(first.title) || null : null,
    firstText: first ? paragraphs(first) : [],
  };
}

/** The reader's address of a book (the library links the same way): "/" for the first book. */
const readerPath = (id: string): string => (id === "hanukkah" ? "/" : `/?book=${encodeURIComponent(id)}`);

const coverOf = (site: string, b: SiteBook, f: BookFacts): string | null => {
  const name = (b.coverImage ?? "").split("/").pop() || f.coverFile || "";
  return PICTURE_NAME.test(name) ? `${site}/api/books/${b.id}/images/${name}` : null;
};

/** The sitemap: the library and every given (published) book, each with its own lastmod and cover. */
export function renderSitemap(site: string, books: SiteBook[]): string {
  const url = (loc: string, extra = "") => `  <url>\n    <loc>${escapeMarkup(loc)}</loc>\n${extra}  </url>\n`;
  // Only addresses whose own canonical is that same address: the home page is the reader, not a book page, so it is not listed.
  const out = [url(`${site}/library.html`)];
  for (const b of books) {
    const mod = W3C_DATETIME.test(b.updatedAt) && !Number.isNaN(Date.parse(b.updatedAt));
    const cover = coverOf(site, b, bookFacts(null));
    out.push(
      url(
        `${site}/books/${b.id}`,
        (mod ? `    <lastmod>${escapeMarkup(b.updatedAt)}</lastmod>\n` : "") +
          (cover
            ? `    <image:image>\n      <image:loc>${escapeMarkup(cover)}</image:loc>\n      <image:title>${escapeMarkup(b.title)}</image:title>\n    </image:image>\n`
            : ""),
      ),
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${out.join("")}</urlset>\n`;
}

/** The style sheet of the pages below: the library's colors, readable from 390 px. Served from the site itself, so the CSP needs no inline style. */
export const SITE_CSS = `:root{--paper:#f7efdc;--paper-edge:#e8dbbb;--ink:#3a2a1a;--ink-soft:#6b5640;--accent:#8a3b1f;--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif;--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--serif);line-height:1.6}
main{max-width:44rem;margin:0 auto;padding:1rem;padding-left:max(1rem,env(safe-area-inset-left));padding-right:max(1rem,env(safe-area-inset-right))}
h1{margin:.5rem 0;text-wrap:balance;overflow-wrap:anywhere}
h2{margin:1.5rem 0 .5rem;font-size:1.25rem}
.subtitle,.meta,.nav a{font-family:var(--sans);color:var(--ink-soft)}
.cover{display:block;width:100%;max-width:24rem;height:auto;margin:1rem 0;border:2px solid var(--paper-edge);border-radius:.5rem;background:#fffaf0}
.button,.nav a{display:inline-flex;align-items:center;min-height:44px;font-weight:600;color:var(--accent)}
.button{padding:0 1.25rem;border-radius:.5rem;background:var(--accent);color:#fff;text-decoration:none}
.nav{margin:0 0 .5rem}
ol{padding-left:1.5rem}
li{overflow-wrap:anywhere}
a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
`;

const CSP =
  "default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

const head = (title: string, extra: string, lang = "en") =>
  `<!DOCTYPE html>\n<html lang="${escapeMarkup(lang)}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeMarkup(title)}</title>\n<meta name="theme-color" content="#5b3a1e">\n<link rel="stylesheet" href="/api/site/style.css">\n${extra}</head>\n`;

/** The one plain page for a draft, hidden, unknown or badly named book: no hint which of these it was, never indexed. */
export function renderNotFound(): string {
  return `${head("Page not found | moedim.dev", '<meta name="robots" content="noindex">\n')}<body>\n<main>\n<h1>Page not found</h1>\n<p>This book is not here.</p>\n<p class="nav"><a href="/library.html">See the library</a></p>\n</main>\n</body>\n</html>\n`;
}

/** One book's page: title, text a crawler can read, a link to read the book, and the tags that describe it. */
export function renderBookPage(site: string, b: SiteBook, book: unknown): string {
  const f = bookFacts(book);
  const lang = LANGUAGE.test(b.language) ? b.language : "en";
  const canonical = `${site}/books/${b.id}`;
  const cover = coverOf(site, b, f);
  const alt = f.coverAlt ?? `Cover of ${b.title}`;
  const words = f.firstText.join(" ");
  const description = shortDescription(words || b.subtitle || b.title);
  const ages = AGES.test((b.ages ?? "").replace(/^ages\s+/i, "")) ? (b.ages ?? "").replace(/^ages\s+/i, "") : null;
  const title = `${b.title} | ${SITE_NAME}`;
  const e = escapeMarkup;
  const meta = (attr: string, name: string, content: string) => `<meta ${attr}="${name}" content="${e(content)}">\n`;
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Book",
    name: b.title,
    author: { "@type": "Organization", name: f.publisher },
    publisher: { "@type": "Organization", name: f.publisher },
    inLanguage: lang,
    url: canonical,
    isAccessibleForFree: true,
    description,
  };
  if (cover) ld.image = cover;
  if (ages) ld.typicalAgeRange = ages;
  const tags =
    meta("name", "description", description) +
    `<link rel="canonical" href="${e(canonical)}">\n` +
    meta("property", "og:type", "book") +
    meta("property", "og:site_name", SITE_NAME) +
    meta("property", "og:title", b.title) +
    meta("property", "og:description", description) +
    meta("property", "og:url", canonical) +
    (cover ? meta("property", "og:image", cover) + meta("property", "og:image:alt", alt) : "") +
    meta("name", "twitter:card", cover ? "summary_large_image" : "summary") +
    meta("name", "twitter:title", b.title) +
    meta("name", "twitter:description", description) +
    (cover ? meta("name", "twitter:image", cover) : "") +
    `<script type="application/ld+json">${safeJson(ld)}</script>\n`;
  const body = [
    '<p class="nav"><a href="/library.html">The library</a></p>',
    `<h1>${e(b.title)}</h1>`,
    b.subtitle ? `<p class="subtitle">${e(b.subtitle)}</p>` : "",
    ages ? `<p class="meta">Ages ${e(ages)}</p>` : "",
    cover
      ? `<img class="cover" src="${e(`/api/books/${b.id}/images/${cover.split("/").pop()}`)}" alt="${e(alt)}">`
      : "",
    `<p>${e(description)}</p>`,
    `<p><a class="button" href="${e(readerPath(b.id))}">Read the book</a></p>`,
    f.pageTitles.length
      ? `<h2>In this book</h2>\n<ol>\n${f.pageTitles.map((t) => `<li>${e(t)}</li>`).join("\n")}\n</ol>`
      : "",
    f.firstText.length
      ? `<h2>${e(f.firstTitle ?? "From the story")}</h2>\n${f.firstText.map((p) => `<p>${e(p)}</p>`).join("\n")}`
      : "",
    `<p><a class="button" href="${e(readerPath(b.id))}">Read the book</a></p>`,
    '<p class="nav"><a href="/library.html">More books in the library</a></p>',
  ]
    .filter((s) => s !== "")
    .join("\n");
  return `${head(title, tags, lang)}<body>\n<main>\n${body}\n</main>\n</body>\n</html>\n`;
}
