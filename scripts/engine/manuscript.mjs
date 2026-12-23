// Reads a story document (.docx or .odt) from bytes and splits it into pages.
// Shared by scripts/build-book.mjs and the book engine. No packages needed.
//
// Design rule 11: at most 5 MB uploaded and at most 50 MB unpacked. Every problem with a file is a
// ManuscriptError whose message is plain words for the person who uploaded it; `code` is one of
// EMPTY, NOT_ZIP, DAMAGED, WRONG_TYPE, TOO_BIG, NO_TEXT, and `status` is the HTTP status to answer with.

import { inflateRawSync } from "node:zlib";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;

export class ManuscriptError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = "ManuscriptError";
    this.code = code;
    this.status = status;
  }
}

const MAX_ENTRIES = 1000;
const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;

function stripTags(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]+>/g, "");
  } while (s !== prev);
  return s;
}

function clean(s) {
  return decodeEntities(stripTags(s))
    .replace(/[\s\u00a0\u2028\u2029]+/g, " ")
    .trim();
}

function attr(tag, name) {
  return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
}

function codePoint(n) {
  // Zero, a surrogate or a number past U+10FFFF is not a character: show the replacement character.
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n)
    : "\uFFFD";
}

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
    e[0] === "#"
      ? codePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()],
  );
}

const tooBig = () =>
  new ManuscriptError(
    `This file is too big to read: it unpacks to more than ${mb(MAX_UNPACKED_BYTES)}. Save a shorter copy of the story and try again.`,
    "TOO_BIG",
    413,
  );
const damaged = () =>
  new ManuscriptError("This file looks damaged and cannot be read. Save the story again and try again.", "DAMAGED");

/** Minimal zip reader: returns { name: Buffer }. Supports stored and deflated entries; stops at the unpack limit. */
function readZip(buf, { maxUnpacked = MAX_UNPACKED_BYTES } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0)
    throw new ManuscriptError(
      "This file is not a .docx or .odt document. Save it from Word or LibreOffice and upload it again.",
      "NOT_ZIP",
    );
  try {
    const count = buf.readUInt16LE(eocd + 10);
    if (count > MAX_ENTRIES) throw tooBig();
    let p = buf.readUInt32LE(eocd + 16);
    const files = {};
    let declared = 0; // what the headers say
    let unpacked = 0; // the bytes really unpacked so far
    for (let n = 0; n < count; n++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) break;
      const method = buf.readUInt16LE(p + 10);
      const size = buf.readUInt32LE(p + 20);
      const rawSize = buf.readUInt32LE(p + 24);
      const nameLen = buf.readUInt16LE(p + 28);
      const extraLen = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      const local = buf.readUInt32LE(p + 42);
      const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
      // Headers can lie: the declared total is checked first, the real bytes are counted as they unpack.
      declared += rawSize;
      if (declared > maxUnpacked) throw tooBig();
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) files[name] = data;
      else if (method === 8) {
        try {
          // Never more than the budget still left, so memory stays under the limit even for one entry.
          files[name] = inflateRawSync(data, { maxOutputLength: Math.max(1, maxUnpacked - unpacked) });
        } catch (e) {
          if (e?.code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
          throw damaged();
        }
      }
      unpacked += files[name]?.length ?? 0;
      if (unpacked > maxUnpacked) throw tooBig();
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  } catch (e) {
    if (e instanceof ManuscriptError) throw e;
    throw damaged();
  }
}

/** LibreOffice / OpenDocument: returns blocks { text, isHeading, isTitle, breakBefore, breakAfter }. */
function readOdt(files) {
  if (!files["content.xml"])
    throw new ManuscriptError("This .odt has no content.xml, so it is not a text document.", "WRONG_TYPE");
  const content = files["content.xml"].toString("utf8");
  const styles = (files["styles.xml"]?.toString("utf8") ?? "") + content;

  // Paragraph styles: page breaks and heading/title, with inheritance.
  const defs = new Map();
  for (const m of styles.matchAll(/<style:style\b([^>]*?)(\/>|>([\s\S]*?)<\/style:style>)/g)) {
    const name = attr(m[1], "style:name");
    if (!name) continue;
    const props = m[3] ?? "";
    defs.set(name, {
      parent: attr(m[1], "style:parent-style-name"),
      before: attr(props, "fo:break-before"),
      after: attr(props, "fo:break-after"),
    });
  }
  const resolve = (name, key, seen = new Set()) => {
    const d = defs.get(name);
    if (!d || seen.has(name)) return null;
    seen.add(name);
    return d[key] ?? (d.parent ? resolve(d.parent, key, seen) : null);
  };
  const chain = (name, seen = new Set()) => {
    const out = [];
    while (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
      name = defs.get(name)?.parent;
    }
    return out;
  };

  let body = content.slice(content.indexOf("<office:text"), content.lastIndexOf("</office:text>"));
  body = body
    .replace(/<office:annotation\b[\s\S]*?<\/office:annotation>/g, "")
    .replace(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g, "")
    .replace(/<text:note\b[\s\S]*?<\/text:note>/g, "")
    .replace(/<draw:frame\b[\s\S]*?<\/draw:frame>/g, "")
    .replace(/<text:s\b[^>]*?text:c="(\d+)"[^>]*\/>/g, (_, n) => " ".repeat(Number(n)))
    .replace(/<text:(s|tab|line-break)\b[^>]*\/>/g, " ");

  const blocks = [];
  for (const m of body.matchAll(/<text:(p|h)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text:\1>)/g)) {
    const style = attr(m[2], "text:style-name");
    const names = chain(style).map((n) => n.toLowerCase());
    blocks.push({
      text: clean(m[3] ?? ""),
      isHeading: m[1] === "h" || names.some((n) => n.startsWith("heading")),
      isTitle: names.some((n) => n === "title"),
      breakBefore: resolve(style, "before") === "page",
      breakAfter: resolve(style, "after") === "page",
    });
  }
  return blocks;
}

/** Word: returns the same blocks as readOdt. */
function readDocx(files) {
  if (!files["word/document.xml"])
    throw new ManuscriptError("This .docx has no word/document.xml, so it is not a text document.", "WRONG_TYPE");
  const xml = files["word/document.xml"].toString("utf8");
  const blocks = [];
  for (const m of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const inner = m[1] ?? "";
    const style = (inner.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? "").toLowerCase();
    const runs = inner.replace(/<w:del\b[\s\S]*?<\/w:del>/g, "");
    let text = "";
    let breakAfter = false;
    for (const t of runs.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\b([^>]*)\/>/g)) {
      if (t[1] !== undefined) text += t[1];
      else if (t[2] && /w:type="page"/.test(t[2])) breakAfter = true;
      else text += " ";
    }
    blocks.push({
      text: clean(text),
      isHeading: style.startsWith("heading"),
      isTitle: style === "title",
      breakBefore: /<w:pageBreakBefore(?![^>]*w:val="(false|0)")/.test(inner),
      breakAfter,
    });
  }
  return blocks;
}

/**
 * Reads the paragraphs of a .docx or .odt (`ext` is ".docx" or ".odt", any case) from its bytes.
 * Returns blocks { text, isHeading, isTitle, breakBefore, breakAfter }. Throws ManuscriptError.
 */
export function readBlocks(bytes, ext, { maxBytes = MAX_UPLOAD_BYTES, maxUnpacked = MAX_UNPACKED_BYTES } = {}) {
  const kind = String(ext).toLowerCase().replace(/^\./, "");
  if (kind !== "odt" && kind !== "docx")
    throw new ManuscriptError("The story must be a .odt or .docx file.", "WRONG_TYPE", 415);
  const buf = Buffer.from(bytes);
  if (!buf.length) throw new ManuscriptError("This file is empty. Choose the story document and try again.", "EMPTY");
  if (buf.length > maxBytes)
    throw new ManuscriptError(
      `This file is ${mb(buf.length)}, more than the ${mb(maxBytes)} allowed. Remove pictures from the document and try again.`,
      "TOO_BIG",
      413,
    );
  const files = readZip(buf, { maxUnpacked });
  return kind === "odt" ? readOdt(files) : readDocx(files);
}

/** Splits one paragraph at sentence ends into pages of about the same length. */
function splitParagraph(text, maxWords) {
  const sentences = text.split(/(?<=[.!?…]["”’')\]]*)\s+(?=["“‘(]?[A-Z0-9])/);
  const counts = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
  const total = counts.reduce((a, b) => a + b, 0);
  const k = Math.max(1, Math.ceil(total / maxWords));
  if (k === 1 || sentences.length === 1) return [text];
  // Put each break at the sentence end closest to an even share of the words.
  const cum = [];
  counts.reduce((a, c, i) => (cum[i] = a + c), 0);
  const cuts = [];
  for (let j = 1; j < k; j++) {
    const target = (total * j) / k;
    let best = -1;
    let bestDist = Infinity;
    for (let i = (cuts.at(-1) ?? -1) + 1; i < sentences.length - 1; i++) {
      const d = Math.abs(cum[i] - target);
      if (d < bestDist) {
        best = i;
        bestDist = d;
      }
    }
    if (best >= 0) cuts.push(best);
  }
  const out = [];
  let from = 0;
  for (const c of [...cuts, sentences.length - 1]) {
    out.push(sentences.slice(from, c + 1).join(" "));
    from = c + 1;
  }
  return out.filter(Boolean);
}

/**
 * Splits blocks into pages. Returns { pages: [{ title, paras, questions, isQuestions }], bookTitle, hasManualBreaks }.
 *   - With manual page breaks (or a "---" paragraph) only those start a page; otherwise every paragraph does,
 *     and a long paragraph is split at sentence ends into pages of at most about `maxWords` words.
 *   - A heading starts a page and becomes its title.
 *   - "Q&A:" or "Questions:" starts the last page; the paragraphs after it are its questions.
 */
export function splitPages(blocks, { maxWords = 90 } = {}) {
  let bookTitle = null;
  const sections = [];
  const hasManualBreaks = blocks.some((b) => b.breakBefore || b.breakAfter || b.text === "---");
  let cur = null;
  let pendingBreak = true;
  const startSection = (title = null) => {
    cur = { title, paras: [], questions: [], isQuestions: false };
    sections.push(cur);
  };

  for (const b of blocks) {
    const text = b.text;
    if (b.isTitle && !bookTitle && !sections.some((s) => s.paras.length)) {
      if (text) bookTitle = text;
      continue;
    }
    if (text === "---") {
      pendingBreak = true;
      continue;
    }
    if (b.breakBefore) pendingBreak = true;
    if (!text) {
      if (b.breakAfter) pendingBreak = true;
      continue;
    }

    if (/^(q\s*&\s*a|questions)\s*:?\s*$/i.test(text)) {
      startSection(null);
      cur.isQuestions = true;
      pendingBreak = false;
      continue;
    }
    if (b.isHeading) {
      startSection(text);
      pendingBreak = false;
      continue;
    }
    if (cur?.isQuestions) {
      cur.questions.push(text);
      continue;
    }
    if (!cur || pendingBreak || !hasManualBreaks) {
      if (!(cur && !cur.paras.length && cur.title)) startSection();
    }
    pendingBreak = false;
    cur.paras.push(text);
    if (b.breakAfter) pendingBreak = true;
  }

  const pages = [];
  for (const s of sections) {
    if (s.isQuestions) {
      pages.push(s);
      continue;
    }
    if (!s.paras.length) continue;
    if (hasManualBreaks || s.paras.length > 1) {
      pages.push(s);
      continue;
    }
    const chunks = splitParagraph(s.paras[0], maxWords);
    for (const [i, c] of chunks.entries())
      pages.push({ title: i === 0 ? s.title : null, paras: [c], questions: [], isQuestions: false });
  }
  return { pages, bookTitle, hasManualBreaks };
}

/** What the API accepts for a page (BOOK_LIMITS in api/src/core/book-projects.ts); an upload is split to fit, never cut, so the admin can save every page. */
export const PAGE_LIMITS = { pages: 39, paragraphs: 20, paragraph: 2000, title: 120, questions: 6, question: 300 };

/** A long paragraph as pieces of at most `max` characters, cut at a sentence end, else at a space, else anywhere. */
function pieces(text, max) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
    const cut = sentence > 0 ? sentence + 1 : head.lastIndexOf(" ") > 0 ? head.lastIndexOf(" ") : max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

const quote = (text) => `"${text.split(/\s+/).slice(0, 5).join(" ")}…"`;
const tooLong = (page, what, text, max) =>
  new ManuscriptError(
    `Page ${page}: the ${what} ${quote(text)} is too long (${max} characters at most). Shorten it in your document and upload it again.`,
    "TOO_BIG",
  );

/**
 * Pages whose words and questions fit the limits, with every word kept in order: a long paragraph is split, extra
 * paragraphs and extra questions go to following pages. A title or a question that is too long is refused, never cut.
 */
function fitPages(pages, startAt) {
  const out = [];
  const chunks = (list, size) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
  for (const p of pages) {
    const here = startAt + out.length;
    if (p.title && p.title.length > PAGE_LIMITS.title) throw tooLong(here, "title", p.title, PAGE_LIMITS.title);
    for (const q of p.questions)
      if (q.length > PAGE_LIMITS.question) throw tooLong(here, "question", q, PAGE_LIMITS.question);
    const paras = p.paras.flatMap((t) => pieces(t, PAGE_LIMITS.paragraph));
    const groups = paras.length ? chunks(paras, PAGE_LIMITS.paragraphs) : [[]];
    const asked = chunks(p.questions, PAGE_LIMITS.questions);
    for (const [i, g] of groups.entries())
      out.push({ ...p, title: i === 0 ? p.title : null, paras: g, questions: i === 0 ? (asked[0] ?? []) : [] });
    for (const q of asked.slice(1)) out.push({ ...p, title: null, paras: [], questions: q });
  }
  if (out.length > PAGE_LIMITS.pages)
    throw new ManuscriptError(
      `The story comes to ${out.length} pages, and a book can have ${PAGE_LIMITS.pages} story pages at most. Shorten the story or split it into two books.`,
      "TOO_BIG",
    );
  return out;
}

/**
 * An upload to draft pages: { title, pages: [{ number, title, text, references: [], questions?, source: "upload" }] }.
 * Numbers start at `startAt` (the cover, number 0, is the caller's). Throws ManuscriptError (NO_TEXT when
 * the document holds no story).
 */
export function manuscriptToPages(bytes, ext, { maxWords = 90, startAt = 1, ...limits } = {}) {
  const split = splitPages(readBlocks(bytes, ext, limits), { maxWords });
  const { bookTitle } = split;
  if (!split.pages.length) throw new ManuscriptError("No story text found in the document.", "NO_TEXT");
  return {
    title: bookTitle,
    pages: fitPages(split.pages, startAt).map((p, i) => ({
      number: startAt + i,
      title: p.title ?? (p.isQuestions ? "Q&A" : ""),
      text: p.paras,
      references: [],
      ...(p.isQuestions ? { questions: p.questions } : {}),
      source: "upload",
    })),
  };
}
