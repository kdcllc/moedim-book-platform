#!/usr/bin/env node
// Rebuilds public/book/book.json from the story document (LibreOffice .odt or Word .docx).
// Reading the document needs no packages; the scene writer (write-prompts.mjs) uses @anthropic-ai/foundry-sdk.
//
// Usage:
//   npm run book                          # uses the .odt or .docx in story/
//   npm run book -- path/to/story.odt
//   npm run book -- story.odt --dry-run   # show what would change, write nothing
//   npm run book -- story.odt --max-words 90
//   npm run book -- --no-prompts          # do not call the chat model afterwards
//
// What it does
//   1. Reads the document's paragraphs, word for word (comments and tracked deletions are ignored).
//   2. Splits them into pages:
//        - If the document has manual page breaks (Ctrl+Enter in LibreOffice or Word),
//          or paragraphs that contain only "---", each break starts a new page. Nothing else is split.
//        - Otherwise every paragraph starts a new page, and a long paragraph is split at
//          sentence ends into pages of about the same length (at most --max-words, default 90).
//        - A heading starts a new page and becomes that page's title.
//        - A paragraph "Q&A:" (or "Questions:") starts the last page; the paragraphs after it
//          become its questions.
//   3. Keeps everything else from the current book.json: the cover, title, art style, cast,
//      glossary, links. Each new page is matched to the old page with the most similar text,
//      and keeps that page's title, picture prompt, cast, references and image files.
//   4. Pages with new text get a placeholder title and an empty picture scene, and new image
//      file names, so an old picture is never shown on a new page.
//   5. Runs scripts/write-prompts.mjs: a chat model on your Azure resource writes the scenes for
//      new pages and checks whether edited pages' scenes still fit (see that file for settings).
//      Then run "npm run images".
//
// The report at the end says which pages are unchanged, edited, or new, and which picture files
// are no longer used.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { inflateRawSync } from "node:zlib";
import { bookPaths, parseBookArg } from "./book-paths.mjs";
import { freshFileName, headerComment, textHash } from "./book-utils.mjs";
import { writePrompts } from "./write-prompts.mjs";

// ---------------------------------------------------------------- options
const args = process.argv.slice(2);
const opt = { book: "public/book/book.json", maxWords: 90, dryRun: false, prompts: true, doc: null };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--dry-run") opt.dryRun = true;
  else if (a === "--no-prompts") opt.prompts = false;
  else if (a === "--book") opt.bookArg = args[++i];
  else if (a === "--max-words") opt.maxWords = Number(args[++i]);
  else if (a === "-h" || a === "--help") {
    help();
    process.exit(0);
  } else if (a.startsWith("--")) fail(`Unknown option ${a}. Try --help.`);
  else opt.doc = a;
}
if (!Number.isFinite(opt.maxWords) || opt.maxWords < 20) fail("--max-words must be a number of at least 20.");
// --book: a book id (its files come from book-paths.mjs) or, as before, the path of a book.json.
let bookId = null;
if (opt.bookArg !== undefined) {
  let parsed;
  try {
    parsed = parseBookArg(opt.bookArg);
  } catch (e) {
    fail(e.message);
  }
  if (parsed.path) opt.book = parsed.path;
  else bookId = parsed.id;
}
const paths = bookPaths(".", bookId ?? undefined);
if (bookId) opt.book = paths.bookFile;
const storyDir = bookId ? paths.storyDir : "story";
if (!opt.doc) {
  const found = existsSync(storyDir)
    ? readdirSync(storyDir).filter((f) => /\.(odt|docx)$/i.test(f) && !f.startsWith("~"))
    : [];
  if (found.length !== 1)
    fail(
      found.length
        ? `More than one document in ${storyDir}/: ${found.join(", ")}. Name the one to use.`
        : `Put the story document in ${storyDir}/, or name it: npm run book -- path/to/story.odt`,
    );
  opt.doc = join(storyDir, found[0]);
}
if (!existsSync(opt.doc)) fail(`Cannot find ${opt.doc}`);
if (!existsSync(opt.book)) fail(`Cannot find ${opt.book}. Run this from the project folder.`);

// ---------------------------------------------------------------- read the document
const ext = extname(opt.doc).toLowerCase();
const zip = readZip(readFileSync(opt.doc));
const blocks =
  ext === ".odt" ? readOdt(zip) : ext === ".docx" ? readDocx(zip) : fail("The story must be a .odt or .docx file.");

// ---------------------------------------------------------------- split into pages
let bookTitleFromDoc = null;
const sections = []; // { title, paras[], questions[], isQuestions }
const hasManualBreaks = blocks.some((b) => b.breakBefore || b.breakAfter || b.text === "---");
let cur = null;
let pendingBreak = true;
const startSection = (title = null) => {
  cur = { title, paras: [], questions: [], isQuestions: false };
  sections.push(cur);
};

for (const b of blocks) {
  const text = b.text;
  if (b.isTitle && !bookTitleFromDoc && !sections.some((s) => s.paras.length)) {
    if (text) bookTitleFromDoc = text;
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

// Without manual breaks, split long paragraphs at sentence ends into pages of similar length.
const pagesText = [];
for (const s of sections) {
  if (s.isQuestions) {
    pagesText.push(s);
    continue;
  }
  if (!s.paras.length) continue;
  if (hasManualBreaks || s.paras.length > 1) {
    pagesText.push(s);
    continue;
  }
  const chunks = splitParagraph(s.paras[0], opt.maxWords);
  chunks.forEach((c, i) =>
    pagesText.push({ title: i === 0 ? s.title : null, paras: [c], questions: [], isQuestions: false }),
  );
}
if (!pagesText.length) fail("No story text found in the document.");

// ---------------------------------------------------------------- merge with the current book
const oldBook = JSON.parse(readFileSync(opt.book, "utf8"));
const oldPages = oldBook.pages ?? [];
const cover = oldPages.find((p) => p.number === 0);
const oldStory = oldPages.filter((p) => p.number !== 0);
const imagesDir = bookId ? paths.publicDir : join(opt.book, "..", ".."); // the folder holding images/ and coloring/ (public/)
// File names in book.json are relative to the book's own folder (public/ for Hanukkah, public/books/<id>/
// otherwise), so they read "images/p01.jpg" and "coloring/p01.png" for every book.
const showDir = (dir) => (bookId ? `${relative(".", dir).replaceAll("\\", "/")}/` : null);

// Match each new page to the most similar old page (greedy, best pairs first).
const pairs = [];
pagesText.forEach((np, ni) => {
  oldStory.forEach((op, oi) => {
    const sim =
      np.isQuestions || op.questions?.length
        ? np.isQuestions && op.questions?.length
          ? 1
          : 0
        : similarity(np.paras.join(" "), (op.text ?? []).join(" "));
    if (sim >= 0.35) pairs.push({ ni, oi, sim });
  });
});
pairs.sort((a, b) => b.sim - a.sim);
const matchOf = new Map();
const usedOld = new Set();
for (const p of pairs)
  if (!matchOf.has(p.ni) && !usedOld.has(p.oi)) {
    matchOf.set(p.ni, p);
    usedOld.add(p.oi);
  }

const takenFiles = new Set();
if (cover) {
  takenFiles.add(cover.image?.file);
  if (cover.coloring) takenFiles.add(cover.coloring.file);
}
for (const [, m] of matchOf) {
  const op = oldStory[m.oi];
  takenFiles.add(op.image?.file);
  if (op.coloring) takenFiles.add(op.coloring.file);
}
const freshName = (dir, number, text, ext) => freshFileName(dir, number, text, ext, takenFiles, imagesDir);

const report = [];
const newPages = cover ? [cover] : [];
pagesText.forEach((np, ni) => {
  const number = ni + 1;
  const m = matchOf.get(ni);
  const old = m ? oldStory[m.oi] : null;
  const allText = [...np.paras, ...np.questions].join(" ");
  const page = { number, title: "", text: np.paras };
  if (np.isQuestions) page.questions = np.questions;

  if (old) {
    const same =
      JSON.stringify(old.text ?? []) === JSON.stringify(np.paras) &&
      JSON.stringify(old.questions ?? []) === JSON.stringify(np.questions);
    page.title = np.title ?? old.title;
    if (old.references) page.references = old.references;
    page.image = old.image;
    // A scene written before forText existed: mark it with the old words, so write-prompts sees the edit.
    if (!same && page.image?.prompt && !page.image.forText) page.image = { ...page.image, forText: textHash(old) };
    if (old.coloring) page.coloring = old.coloring;
    else page.coloring = { file: freshName("coloring", number, allText, "png") };
    report.push({ number, status: same ? "unchanged" : "edited", title: page.title, was: old.number, sim: m.sim });
  } else {
    page.title = np.title ?? (np.isQuestions ? "Q&A" : placeholderTitle(np.paras[0]));
    page.references = [];
    page.image = { file: freshName("images", number, allText, "jpg"), alt: "", cast: [], prompt: "" };
    page.coloring = { file: freshName("coloring", number, allText, "png") };
    report.push({ number, status: "new", title: page.title });
  }
  // Keep the key order tidy.
  newPages.push({
    number: page.number,
    title: page.title,
    text: page.text,
    ...(page.questions ? { questions: page.questions } : {}),
    references: page.references ?? [],
    image: page.image,
    coloring: page.coloring,
  });
});

const newBook = { ...oldBook, pages: newPages };
if (bookTitleFromDoc) newBook.title = bookTitleFromDoc;

// ---------------------------------------------------------------- report
const removed = oldStory.filter((_, oi) => !usedOld.has(oi));
const words = (s) => s.split(/\s+/).filter(Boolean).length;
console.log(
  `Read ${basename(opt.doc)}: ${blocks.filter((b) => b.text).length} paragraphs, ${pagesText.length} pages` +
    (hasManualBreaks
      ? " (split at your page breaks)."
      : ` (split at paragraphs and sentences, at most about ${opt.maxWords} words a page).`),
);
console.log("");
for (const r of report) {
  const p = newPages.find((x) => x.number === r.number);
  const w = words([...p.text, ...(p.questions ?? [])].join(" "));
  const label = { unchanged: "unchanged", edited: "EDITED   ", new: "NEW      " }[r.status] ?? r.status;
  const note =
    r.status === "edited"
      ? `  (was page ${r.was}; kept its picture, check it still fits)`
      : r.status === "unchanged" && r.was !== r.number
        ? `  (was page ${r.was})`
        : r.status === "new"
          ? "  (needs a title and a picture scene)"
          : "";
  console.log(`  ${String(r.number).padStart(2)}  ${label}  ${String(w).padStart(3)} words  ${r.title}${note}`);
}
const long = report.filter((r) => {
  const p = newPages.find((x) => x.number === r.number);
  return words(p.text.join(" ")) > opt.maxWords * 1.5;
});
if (hasManualBreaks && long.length) {
  console.log(
    `\nWARNING: your document has page breaks, so the script splits ONLY at them, and page${long.length > 1 ? "s" : ""} ${long.map((r) => r.number).join(", ")} ${long.length > 1 ? "are" : "is"} very long.`,
  );
  console.log(
    "Add more page breaks (Ctrl+Enter, or a line with only ---), or remove them all to let the script split the story for you.",
  );
}
if (removed.length) {
  console.log("\nOld pages whose text is no longer in the story:");
  for (const p of removed) console.log(`  was page ${p.number}: ${p.title}`);
}
const used = new Set(newPages.flatMap((p) => [p.image?.file, p.coloring?.file]).filter(Boolean));
const orphans = [];
const artDir = bookId ? paths.artDir : join(imagesDir, "..", "art"); // art/: the full-size masters (see scripts/art-copies.mjs)
for (const [base, prefix] of [
  [imagesDir, showDir(imagesDir) ?? "public/"],
  [artDir, showDir(artDir) ?? "art/"],
]) {
  for (const dir of ["images", "coloring"]) {
    const full = join(base, dir);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full))
      if (/\.(png|jpe?g|webp)$/i.test(f) && !used.has(`${dir}/${f}`)) orphans.push(`${prefix}${dir}/${f}`);
  }
}
if (orphans.length) console.log(`\nPicture files no longer used (safe to delete):\n  ${orphans.join("\n  ")}`);

const glossaryText = newPages
  .map((p) => [...(p.text ?? []), ...(p.questions ?? [])].join(" "))
  .join(" ")
  .toLowerCase();
const unusedTerms = (newBook.glossary ?? []).filter(
  (g) => !new RegExp(`\\b${g.term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(glossaryText),
);
if (unusedTerms.length)
  console.log(
    `\nGlossary words not in the story any more (they do nothing): ${unusedTerms.map((g) => g.term).join(", ")}`,
  );

const todo = report.filter((r) => r.status === "new").map((r) => r.number);
if (opt.dryRun) {
  console.log("\nDry run: nothing written.");
} else {
  writeFileSync(opt.book, JSON.stringify(newBook, null, 2) + "\n");
  console.log(`\nWrote ${opt.book}.`);
}
if (!opt.prompts) {
  if (todo.length) {
    console.log(`\nNext: write picture scenes for pages ${todo.join(", ")}:  npm run prompts`);
  }
} else {
  // Have the chat model write scenes for new pages and check edited ones.
  console.log("");
  const result = await writePrompts({ book: bookId ?? opt.book, data: newBook, dryRun: opt.dryRun });
  if (result.failed) process.exitCode = 1;
}

// ================================================================ helpers

function help() {
  console.log(headerComment(readFileSync(new URL(import.meta.url), "utf8")));
}
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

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

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
    e[0] === "#"
      ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()],
  );
}

/** Minimal zip reader: returns { name: Buffer }. Supports stored and deflated entries. */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) fail("This file is not a valid .odt or .docx (it is not a zip file).");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10),
      size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28),
      extraLen = buf.readUInt16LE(p + 30),
      commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) files[name] = data;
    else if (method === 8) files[name] = inflateRawSync(data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** LibreOffice / OpenDocument: returns blocks { text, isHeading, isTitle, breakBefore, breakAfter }. */
function readOdt(files) {
  if (!files["content.xml"]) fail("This .odt has no content.xml.");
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
  const xml = files["word/document.xml"]?.toString("utf8") ?? fail("This .docx has no word/document.xml.");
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
    let best = -1,
      bestDist = Infinity;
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

/** 0..1: how much of two texts' wording is shared (word triples). */
function similarity(a, b) {
  const grams = (s) => {
    const w = s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
    const g = new Set();
    for (let i = 0; i + 2 < w.length; i++) g.add(w.slice(i, i + 3).join(" "));
    return g;
  };
  const A = grams(a),
    B = grams(b);
  if (!A.size || !B.size) return a.trim() === b.trim() ? 1 : 0;
  let shared = 0;
  for (const g of A) if (B.has(g)) shared++;
  return (2 * shared) / (A.size + B.size);
}

function placeholderTitle(text) {
  const w = text
    .split(/\s+/)
    .slice(0, 6)
    .join(" ")
    .replace(/[,;:.!?–—-]+$/, "");
  return `${w}…`;
}
