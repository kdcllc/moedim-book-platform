// Checks the book before it is published. No dependencies.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, checkBookId, DEFAULT_BOOK_ID, listBooks } from "./book-paths.mjs";
import { RISKY_WORDS, textHash } from "./book-utils.mjs";
import { MAX_MEMBERS, MOUSE_HINT_MAX, READER_MAX_BYTES } from "./family/order.mjs";

// Usage: node scripts/validate-book.mjs [public] [--book <bookId>] [--order <orderId>]
let root = "public";
let orderArg = null;
let bookArg = null;
let bookIds = [DEFAULT_BOOK_ID];
function readArgs() {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--order") orderArg = argv[++i] ?? "";
    else if (argv[i] === "--book") bookArg = argv[++i] ?? "";
    else root = argv[i];
  }
  // The books present under `root` (the public folder); a book is present when its book file is.
  const repoRoot = dirname(resolve(root));
  if (basename(resolve(root)) === "public") bookIds = listBooks(repoRoot).filter((id) => existsSync(bookFile(id)));
  else {
    console.log(`WARNING: ${root} is not a public/ folder; checking Hanukkah only`);
    bookIds = existsSync(bookFile(DEFAULT_BOOK_ID)) ? [DEFAULT_BOOK_ID] : [];
  }
}
// A non-default book's picture names are relative to its own folder (bookPaths(...).publicDir), as in the
// reader (base + image.file): "images/…" for pictures, "coloring/…" for coloring pages, no ".." segment.
// Hanukkah's folder is public/ itself, so its names resolve against `root` as before.
const bookFolder = (id) => join(root, relative("public", bookPaths("", id).publicDir));
const ownFolder = (kind) => (kind === "picture" ? "images/" : "coloring/");
const insideOwn = (kind, file) => file.startsWith(ownFolder(kind)) && !file.split(/[\\/]/).includes("..");
const bookFile = (id) => join(root, relative("public", bookPaths("", id).bookFile));
const RISKY = RISKY_WORDS;
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const isPersonalized = (p) => (p.image?.cast ?? []).some((c) => c === "family" || c === "modern");

// Every string anywhere in a JSON value.
function* strings(v) {
  if (typeof v === "string") yield v;
  else if (Array.isArray(v)) for (const x of v) yield* strings(x);
  else if (v && typeof v === "object") for (const x of Object.values(v)) yield* strings(x);
}

// A page's hidden-mouse hint (order books only): { hint: non-empty string of at most MOUSE_HINT_MAX characters }.
function checkHiddenMouse(p, orderId, problems) {
  if (!("hiddenMouse" in p)) return;
  const n = p.number ?? "?";
  if (orderId === null) {
    problems.push(`page ${n}: "hiddenMouse" is only allowed in a family order book`);
    return;
  }
  const m = p.hiddenMouse;
  const keysOk =
    m !== null &&
    typeof m === "object" &&
    !Array.isArray(m) &&
    Object.keys(m).every((k) => k === "hint" || k === "name");
  if (!keysOk || typeof m.hint !== "string" || !m.hint.trim())
    problems.push(`page ${n}: "hiddenMouse" must be { "hint": "<where the mouse is>" } with a non-empty hint`);
  else if ("name" in m && !(typeof m.name === "string" && m.name.trim() && m.name.length <= MOUSE_NAME_MAX))
    problems.push(`page ${n}: hiddenMouse.name must be 1 to ${MOUSE_NAME_MAX} characters`);
  else if (m.hint.length > MOUSE_HINT_MAX)
    problems.push(`page ${n}: hiddenMouse.hint is ${m.hint.length} characters (at most ${MOUSE_HINT_MAX})`);
  else if (!(p.image?.file ?? "").startsWith(`orders/${orderId}/`))
    problems.push(`page ${n}: has a hiddenMouse but its picture is not one drawn for the family`);
}

// The family profile of a book (optional): the facts its family books are drawn from.
const MOUSE_NAME_MAX = 40;
function checkFamilyProfile(book, problems) {
  if (!("family" in book)) return;
  const f = book.family;
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const text = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (!isObj(f)) return void problems.push('"family" must be an object');
  for (const k of Object.keys(f))
    if (!["setting", "clothing", "heroes", "notes", "mouse"].includes(k)) problems.push(`family: unknown key "${k}"`);
  if (!text(f.setting, 300)) problems.push("family.setting must be 1 to 300 characters");
  if (!text(f.clothing, 500)) problems.push("family.clothing must be 1 to 500 characters");
  if (!Array.isArray(f.heroes) || f.heroes.length > 12 || f.heroes.some((h) => typeof h !== "string"))
    problems.push("family.heroes must be a list of at most 12 cast ids");
  else
    for (const h of f.heroes) if (!(h in (book.cast ?? {}))) problems.push(`family.heroes: "${h}" is not in the cast`);
  if (!Array.isArray(f.notes) || f.notes.length > 10 || f.notes.some((x) => !text(x, 300)))
    problems.push("family.notes must be a list of at most 10 notes of 1 to 300 characters");
  if (!isObj(f.mouse) || !text(f.mouse.name, MOUSE_NAME_MAX) || !text(f.mouse.look, 300))
    problems.push(`family.mouse must be { name (1 to ${MOUSE_NAME_MAX} characters), look (1 to 300 characters) }`);
}

// What the book opts into for the engine's picture checks (optional).
function checkBookChecks(book, problems) {
  if (!("checks" in book)) return;
  const c = book.checks;
  if (c === null || typeof c !== "object" || Array.isArray(c)) return void problems.push('"checks" must be an object');
  for (const k of Object.keys(c)) if (k !== "lampstand") problems.push(`checks: unknown key "${k}"`);
  if ("lampstand" in c && typeof c.lampstand !== "boolean") problems.push("checks.lampstand must be true or false");
}

// The per-page checks shared by the foundation and the order books (orderId null for the foundation).
function checkBook(book, existing, problems, warnings, orderId = null, catalogId = null) {
  // A catalog book is published as v/<x.y.z>/book.json, so it must name its version (an order book's is checked apart).
  if (orderId === null && (typeof book.version !== "string" || !/^\d+\.\d+\.\d+$/.test(book.version)))
    problems.push('book.json needs a "version" like 1.0.0');
  if (book.publisher && (!book.publisher.name || !/^https:\/\//.test(book.publisher.url ?? "")))
    problems.push("book.json publisher needs a name and an https url");
  if (!book.imageStyle) warnings.push("book.json has no imageStyle (needed to generate pictures)");
  if (!book.coloringStyle) warnings.push("book.json has no coloringStyle (needed to generate coloring pages)");
  checkFamilyProfile(book, problems);
  checkBookChecks(book, problems);
  const cast = book.cast ?? {};
  const seen = new Set();
  const fileOwner = new Map();
  let pictures = 0,
    coloring = 0;

  for (const p of book.pages ?? []) {
    const n = p.number ?? "?";
    for (const key of ["number", "title", "text", "image"])
      if (!(key in p)) problems.push(`page ${n}: missing "${key}"`);
    if (seen.has(n)) problems.push(`page ${n}: number used twice`);
    seen.add(n);
    if (n !== 0 && !(p.text ?? []).length && !(p.questions ?? []).length) problems.push(`page ${n}: no text`);

    for (const id of p.image?.cast ?? [])
      if (!(id in cast)) problems.push(`page ${n}: cast "${id}" is not described in book.json`);
    if (!p.image?.prompt) warnings.push(`page ${n}: no picture scene yet (image.prompt)`);
    checkHiddenMouse(p, orderId, problems);
    if (/\u2026$/.test(p.title ?? "")) warnings.push(`page ${n}: still has a placeholder title`);
    if (n !== 0 && p.image?.prompt && p.image?.forText && p.image.forText !== textHash(p))
      warnings.push(
        `page ${n}: the words changed after its picture scene was written; redraw it in the admin Books view`,
      );
    for (const pat of RISKY) {
      if (pat.test(p.image?.prompt ?? "") || pat.test(p.coloring?.prompt ?? ""))
        problems.push(`page ${n}: prompt uses ${pat}, which image models may refuse`);
    }
    for (const [kind, file] of [
      ["picture", p.image?.file],
      ["coloring page", p.coloring?.file],
    ]) {
      if (file && fileOwner.has(file))
        problems.push(`page ${n}: uses the same file as page ${fileOwner.get(file)} (${file})`);
      if (file) fileOwner.set(file, n);
      if (!file) {
        if (kind === "picture") problems.push(`page ${n}: no picture file name`);
        continue;
      }
      if (!/\.(png|jpe?g)$/i.test(file)) problems.push(`page ${n}: ${file} must end in .png or .jpg`);
      const own = catalogId && catalogId !== DEFAULT_BOOK_ID;
      if (own && !insideOwn(kind, file)) {
        problems.push(`page ${n}: ${file} is outside this book's own folder (${ownFolder(kind)})`);
        continue;
      }
      if (existing.has(file)) kind === "picture" ? pictures++ : coloring++;
      else warnings.push(`page ${n}: ${kind} not made yet (${file})`);
    }
  }

  return { seen, pictures, coloring };
}

/**
 * The rules of a book, as a pure function. `existing` has `has(name)` for the picture names that exist, as the book
 * writes them ("images/p01.jpg"; an order book's "orders/<id>/..."). `orderId` marks a family order book; `catalogId`
 * a catalog book (another book than Hanukkah must keep its pictures in its own images/ and coloring/ folders).
 * Returns { problems, warnings, pages, pictures, coloring }.
 */
export function validateBook(book, existing, { orderId = null, catalogId = null } = {}) {
  const problems = [];
  const warnings = [];
  const r = checkBook(book, existing, problems, warnings, orderId, catalogId);
  return { problems, warnings, pages: r.seen.size, pictures: r.pictures, coloring: r.coloring };
}

const existingIn = (folder) => ({ has: (file) => existsSync(join(folder, file)) });

function report(label, problems, warnings, r) {
  console.log(`${label}${r.seen.size} pages checked. Pictures: ${r.pictures}. Coloring pages: ${r.coloring}.`);
  for (const w of warnings) console.log("  warning:", w);
  for (const p of problems) console.log("  PROBLEM:", p);
  console.log(problems.length ? `${problems.length} problem(s) to fix.` : "OK");
}

// One order book against the foundation it was made from.
function checkOrder(orderId) {
  const problems = [],
    warnings = [];
  let book;
  try {
    book = readJson(join(root, "orders", orderId, "book.json"));
  } catch (e) {
    problems.push(`orders/${orderId}/book.json: ${e.message}`);
    report(`order ${orderId}: `, problems, warnings, { seen: new Set(), pictures: 0, coloring: 0 });
    return problems.length;
  }
  const r = checkBook(book, existingIn(root), problems, warnings, orderId);
  const pz = book.personalization;
  // The foundation is the base book named by the order (absent = Hanukkah).
  let foundation = null;
  const baseId = pz && typeof pz === "object" ? (pz.baseBook ?? DEFAULT_BOOK_ID) : DEFAULT_BOOK_ID;
  if (!bookIds.includes(baseId)) problems.push(`order ${orderId}: base book "${baseId}" is not in the catalog`);
  else {
    try {
      foundation = readJson(bookFile(baseId));
    } catch (e) {
      problems.push(`base book ${baseId}: ${e.message}`);
    }
  }
  if (!pz || typeof pz !== "object") problems.push(`order ${orderId}: book has no "personalization" block`);
  else {
    if (pz.orderId !== orderId) problems.push(`personalization.orderId is "${pz.orderId}", expected "${orderId}"`);
    for (const k of ["foundationVersion", "createdAt"]) if (!pz[k]) problems.push(`personalization.${k} is missing`);
    if (!Array.isArray(pz.people)) problems.push("personalization.people is missing");
    else if (pz.people.length < 1 || pz.people.length > 8)
      problems.push(`personalization.people must have 1 to 8 people (found ${pz.people.length})`);
    if (!Array.isArray(pz.pages)) problems.push("personalization.pages is missing");
    if (pz.foundationVersion && foundation) {
      if (book.version !== pz.foundationVersion)
        problems.push(
          `book.json version ${book.version} differs from personalization.foundationVersion ${pz.foundationVersion}`,
        );
      if (foundation.version !== pz.foundationVersion)
        warnings.push(
          `the order is pinned to foundation ${pz.foundationVersion}; the current foundation is ${foundation.version}`,
        );
      else {
        const base = new Map((foundation.pages ?? []).map((p) => [p.number, p]));
        for (const p of book.pages ?? []) {
          const f = base.get(p.number);
          if (!f) {
            problems.push(`page ${p.number}: not in the foundation book`);
            continue;
          }
          for (const key of ["number", "title", "text", "questions", "references"]) {
            if (JSON.stringify(p[key]) !== JSON.stringify(f[key]))
              problems.push(`page ${p.number}: "${key}" differs from the foundation (the story text never changes)`);
          }
        }
        for (const n of base.keys())
          if (!(book.pages ?? []).some((p) => p.number === n)) problems.push(`page ${n}: missing from the order book`);
      }
    }
    const ids = new Set(Array.isArray(pz.people) ? pz.people.map((p) => p?.id) : []);
    for (const pg of Array.isArray(pz.pages) ? pz.pages : []) {
      const page = (book.pages ?? []).find((p) => p.number === pg?.number);
      if (!page) {
        problems.push(`personalization page ${pg?.number}: no such page`);
        continue;
      }
      if (!isPersonalized(page)) problems.push(`page ${page.number}: is not a personalized page (cast family/modern)`);
      const members = Array.isArray(pg.members) ? pg.members : [];
      if (members.length > MAX_MEMBERS)
        problems.push(`page ${page.number}: ${members.length} members (at most ${MAX_MEMBERS})`);
      for (const id of members) if (!ids.has(id)) problems.push(`page ${page.number}: "${id}" is not a known person`);
      if (!(page.image?.file ?? "").startsWith(`orders/${orderId}/`))
        warnings.push(`page ${page.number}: picture is the foundation file, so the page is not personalized`);
    }
  }
  for (const s of strings(book)) {
    if (s.includes("orders-work/") || /(^|[\s"'/\\])photos[/\\]/.test(s)) {
      problems.push(`private file referenced: "${s.slice(0, 60)}"`);
      break;
    }
  }
  for (const p of book.pages ?? []) {
    for (const file of [p.image?.file, p.coloring?.file]) {
      if (!file?.startsWith(`orders/${orderId}/`)) continue;
      try {
        const size = statSync(join(root, file)).size;
        if (size > READER_MAX_BYTES)
          problems.push(
            `page ${p.number}: ${file} is ${Math.ceil(size / 1024)} KB (over the 400 KB reader budget; run npm run family-book again to make reader copies)`,
          );
      } catch {
        /* not made yet: already warned */
      }
    }
  }
  report(`order ${orderId}: `, problems, warnings, r);
  return problems.length;
}

// One catalog book: its own files, the 400 KB reader budget. Hanukkah prints as before;
// another book's report and messages carry a "[<id>] " prefix. Returns 1 when it has problems.
function checkCatalogBook(id) {
  const tag = id === DEFAULT_BOOK_ID ? "" : `[${id}] `;
  const problems = [];
  const warnings = [];
  let book;
  try {
    book = readJson(bookFile(id));
  } catch (e) {
    console.log(`PROBLEM: ${tag}book.json: ${e.message}`);
    return 1;
  }
  const result = checkBook(
    book,
    existingIn(id === DEFAULT_BOOK_ID ? root : bookFolder(id)),
    problems,
    warnings,
    null,
    id,
  );
  // Referenced pictures must stay within the reader budget (full-size masters live in art/).
  for (const p of book.pages ?? []) {
    for (const [kind, file] of [
      ["picture", p.image?.file],
      ["coloring page", p.coloring?.file],
    ]) {
      if (!file) continue;
      if (id !== DEFAULT_BOOK_ID && !insideOwn(kind, file)) continue; // already a problem
      try {
        const size = statSync(join(id === DEFAULT_BOOK_ID ? root : bookFolder(id), file)).size;
        if (size > READER_MAX_BYTES)
          problems.push(
            `page ${p.number}: ${file} is ${Math.ceil(size / 1024)} KB (over the 400 KB reader budget; make a smaller reader copy in the admin Books view)`,
          );
      } catch {
        /* not made yet: already warned */
      }
    }
  }
  report(
    tag,
    problems.map((m) => tag + m),
    warnings.map((m) => tag + m),
    result,
  );
  return problems.length ? 1 : 0;
}

function main() {
  readArgs();
  if (orderArg !== null) {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(orderArg)) {
      console.log(`PROBLEM: invalid order id "${orderArg}"`);
      process.exit(1);
    }
    process.exit(checkOrder(orderArg) ? 1 : 0);
  }

  let selected = bookIds;
  if (bookArg !== null) {
    let ok = true;
    try {
      checkBookId(bookArg);
    } catch {
      ok = false;
    }
    if (!ok || !bookIds.includes(bookArg)) {
      console.log(`PROBLEM: unknown book ${bookArg}`);
      process.exit(1);
    }
    selected = [bookArg];
  }

  if (selected.length === 0) {
    console.log("No book folder is present; nothing to check.");
    process.exit(0);
  }
  let failed = 0;
  for (const id of selected) failed += checkCatalogBook(id);

  let orderProblems = 0;
  const ordersDir = join(root, "orders");
  if (bookArg === null && existsSync(ordersDir)) {
    for (const d of readdirSync(ordersDir).sort()) {
      if (existsSync(join(ordersDir, d, "book.json"))) orderProblems += checkOrder(d) ? 1 : 0;
    }
  }
  process.exit(failed || orderProblems ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
