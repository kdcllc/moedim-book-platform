// Print layout of the book: which pages the PDF has, in which order (planPages, pure), and the markup of
// each page (pageHtml). Every string from the book is HTML-escaped here; nothing is inserted as markup.
//
// Page size: 8.5 in trim plus 0.125 in bleed on each side = 8.75 in (630 pt). Everything sits inside the
// safe area, 0.5 in inside the trim = 0.625 in from the page edge.

export const PAGE_IN = 8.75;
export const BLEED_IN = 0.125;
export const SAFE_IN = 0.625;
export const SAFE_BOX_IN = PAGE_IN - 2 * SAFE_IN; // 7.5
export const GLOSSARY_PAGE_BUDGET = 1600;
export const GLOSSARY_HEADING_COST = 200;
export const GLOSSARY_ENTRY_OVERHEAD = 40;

/** Largest size, in inches, a picture may take on each kind of page. The picture keeps its aspect ratio. */
export const PICTURE_BOXES = {
  cover: { w: SAFE_BOX_IN, h: 4.3 },
  picture: { w: SAFE_BOX_IN, h: SAFE_BOX_IN },
  coloring: { w: SAFE_BOX_IN, h: 6.8 },
};

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Greedy split of the glossary into pages by a character budget. An entry is never split. */
export function splitGlossary(entries) {
  const pages = [];
  let current = [];
  let cost = GLOSSARY_HEADING_COST;
  for (const e of entries) {
    const c = String(e.term ?? "").length + String(e.definition ?? "").length + GLOSSARY_ENTRY_OVERHEAD;
    if (current.length && cost + c > GLOSSARY_PAGE_BUDGET) {
      pages.push(current);
      current = [];
      cost = 0;
    }
    current.push(e);
    cost += c;
  }
  if (current.length || !pages.length) pages.push(current);
  return pages;
}

/** The ordered page descriptors of a book. Pure: no files, no sizes. */
export function planPages(book) {
  const pages = [...(book.pages ?? [])].sort((a, b) => a.number - b.number);
  const cover = pages.find((p) => p.number === 0);
  const out = [];
  out.push({
    kind: "cover",
    number: 0,
    title: book.title ?? "",
    subtitle: book.subtitle ?? "",
    titleLine: book.personalization?.titleLine ?? "",
    publisher: book.publisher?.name ?? "",
    picture: cover ? { file: cover.image.file, alt: cover.image.alt ?? "", number: 0, kind: "image" } : null,
  });
  out.push({ kind: "blank" });
  const dedication = book.personalization?.dedication?.trim();
  if (dedication) out.push({ kind: "dedication", heading: "Dedication", text: dedication });
  else
    out.push({
      kind: "title",
      title: book.title ?? "",
      subtitle: book.subtitle ?? "",
      publisher: book.publisher?.name ?? "",
      version: book.version ?? "",
    });

  for (const p of pages) {
    if (p.number < 1) continue;
    out.push({
      kind: "picture",
      number: p.number,
      title: p.title ?? "",
      picture: { file: p.image.file, alt: p.image.alt ?? "", number: p.number, kind: "image" },
    });
    out.push({
      kind: "text",
      number: p.number,
      title: book.showPageTitles ? (p.title ?? "") : "",
      paragraphs: [...(p.text ?? [])],
      questions: [...(p.questions ?? [])],
      references: (p.references ?? []).length ? (p.references ?? []).join("; ") : "",
      folio: p.number,
    });
  }

  const chunks = splitGlossary(book.glossary ?? []);
  if ((book.glossary ?? []).length) {
    chunks.forEach((entries, i) =>
      out.push({
        kind: "glossary",
        heading: i === 0 ? "Glossary" : "Glossary (continued)",
        entries: entries.map((e) => ({ term: e.term, definition: e.definition })),
        part: i + 1,
      }),
    );
  }

  for (const p of pages) {
    if (p.number < 1 || !p.coloring?.file) continue;
    out.push({
      kind: "coloring",
      number: p.number,
      title: p.title ?? "",
      caption: `Page ${p.number} · ${p.title ?? ""}`,
      picture: { file: p.coloring.file, alt: `Coloring page for page ${p.number}`, number: p.number, kind: "coloring" },
    });
  }

  while (out.length % 4 !== 0) out.push({ kind: "blank" });
  return out;
}

/** A short name of a page for messages: "text page 3", "glossary page 1". */
export function describePage(desc, index) {
  const at = index === undefined ? "" : ` (PDF page ${index + 1})`;
  if (desc.kind === "text" || desc.kind === "picture" || desc.kind === "coloring")
    return `${desc.kind} page ${desc.number}${at}`;
  if (desc.kind === "glossary") return `glossary page ${desc.part}${at}`;
  return `${desc.kind} page${at}`;
}

function img(desc) {
  const p = desc.picture;
  if (!p || !p.src) return "";
  return `<img class="pic" src="${escapeHtml(p.src)}" alt="${escapeHtml(p.alt)}" style="width:${p.widthIn}in;height:${p.heightIn}in">`;
}

/** The HTML of one page (the .page element). Every book string is escaped. */
export function pageHtml(desc, index = 0) {
  const e = escapeHtml;
  const open = `<section class="page ${e(desc.kind)}" data-kind="${e(desc.kind)}" data-index="${index}">`;
  const wrap = (inner) => `${open}<div class="safe">${inner}</div></section>`;
  switch (desc.kind) {
    case "blank":
      return `${open}</section>`;
    case "cover":
      return wrap(
        `<div class="cover-head"><h1>${e(desc.title)}</h1>` +
          (desc.titleLine ? `<p class="title-line">${e(desc.titleLine)}</p>` : "") +
          (desc.subtitle ? `<p class="subtitle">${e(desc.subtitle)}</p>` : "") +
          `</div><div class="figure">${img(desc)}</div>` +
          (desc.publisher ? `<p class="publisher">${e(desc.publisher)}</p>` : ""),
      );
    case "dedication":
      return wrap(
        `<div class="content centered"><h2>${e(desc.heading)}</h2><p class="dedication-text">${e(desc.text)}</p></div>`,
      );
    case "title":
      return wrap(
        `<div class="content centered"><h1>${e(desc.title)}</h1>` +
          (desc.subtitle ? `<p class="subtitle">${e(desc.subtitle)}</p>` : "") +
          (desc.publisher ? `<p class="publisher-line">${e(desc.publisher)}</p>` : "") +
          (desc.version ? `<p class="version">Version ${e(desc.version)}</p>` : "") +
          `</div>`,
      );
    case "picture":
      return wrap(`<div class="figure full">${img(desc)}</div>`);
    case "text": {
      let html = "";
      if (desc.title) html += `<h2>${e(desc.title)}</h2>`;
      for (const para of desc.paragraphs) html += `<p>${e(para)}</p>`;
      if (desc.questions.length)
        html += `<ol class="questions">${desc.questions.map((q) => `<li>${e(q)}</li>`).join("")}</ol>`;
      if (desc.references) html += `<p class="refs">Read it yourself: ${e(desc.references)}</p>`;
      return wrap(`<div class="content">${html}</div><div class="folio">${e(desc.folio)}</div>`);
    }
    case "glossary":
      return wrap(
        `<div class="content glossary"><h2>${e(desc.heading)}</h2>` +
          desc.entries.map((g) => `<p class="entry"><b>${e(g.term)}</b>: ${e(g.definition)}</p>`).join("") +
          `</div>`,
      );
    case "coloring":
      return wrap(`<div class="figure">${img(desc)}</div><p class="caption">${e(desc.caption)}</p>`);
    default:
      throw new Error(`unknown page kind "${desc.kind}"`);
  }
}
