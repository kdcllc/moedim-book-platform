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
import { bookPaths, parseBookArg } from "./book-paths.mjs";
import { freshFileName, headerComment, textHash } from "./book-utils.mjs";
import { readBlocks, splitPages } from "./engine/manuscript.mjs";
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
let blocks;
try {
  blocks = readBlocks(readFileSync(opt.doc), ext, { maxBytes: Number.POSITIVE_INFINITY });
} catch (e) {
  fail(e.message);
}

// ---------------------------------------------------------------- split into pages
let split;
try {
  split = splitPages(blocks, { maxWords: opt.maxWords });
} catch (e) {
  fail(e.message);
}
const { hasManualBreaks, bookTitle: bookTitleFromDoc } = split;
const pagesText = split.pages; // { title, paras[], questions[], isQuestions }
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
