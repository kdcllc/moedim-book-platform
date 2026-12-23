#!/usr/bin/env node
// Keeps the foundation book's full-size pictures in art/ and gives the reader copies of at most
// 400 KB in public/ (same file names, so book.json does not change).
//
// Usage: node scripts/art-copies.mjs [--root <dir>] [--book <id>] [--dry-run]     (npm run art:copies)
//   --book <id>   another catalog book (default hanukkah): its local folders (scripts/book-paths.mjs; `npm run book:pull -- <id>` fills them, the repo holds no book)
//   art/images, art/coloring   full-size pictures (local, never deployed)
//   public/images, public/coloring   reader copies (what the app serves)
//   art/reader-copies.json     which copy was made from which full-size picture
//
// Only pictures that a page of the book's local book.json uses are touched; other files in public/ stay as they are.
// A picture a page uses but that is not made yet is listed and skipped. A public picture that is not the
// recorded copy (for example a new full-size picture dropped in by hand) becomes the new full-size
// picture in art/, and its copy is made again.
// Exit: 0 done, 1 a picture failed, 2 bad command line.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, checkBookId, DEFAULT_BOOK_ID } from "./book-paths.mjs";
import { READER_MAX_BYTES, readerFileName } from "./family/order.mjs";
import { makeReaderCopies, migrateMasters } from "./family/reader-copies.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** The folders art-copies works in; the shape reader-copies.mjs expects. Hanukkah (the default) keeps its original folders. */
export function artPaths(repoRoot, bookId = DEFAULT_BOOK_ID) {
  const b = bookPaths(repoRoot, bookId);
  return {
    imagesDir: b.imagesDir,
    coloringDir: b.coloringDir,
    masterImagesDir: b.artImagesDir,
    masterColoringDir: b.artColoringDir,
    readerCopiesFile: b.readerCopiesFile,
    workDir: b.artDir,
  };
}

const GROUPS = {
  images: { kind: "image", dir: (p) => p.imagesDir, masters: (p) => p.masterImagesDir },
  coloring: { kind: "coloring", dir: (p) => p.coloringDir, masters: (p) => p.masterColoringDir },
};

function recordedFiles(paths) {
  try {
    const data = JSON.parse(readFileSync(paths.readerCopiesFile, "utf8"));
    return data && typeof data.files === "object" && data.files && !Array.isArray(data.files) ? data.files : {};
  } catch {
    return {};
  }
}

/** Every "images/<f>" and "coloring/<f>" that a page of the book uses, in page order. */
function referencedPictures(book) {
  const out = [];
  for (const p of book.pages ?? []) {
    for (const f of [p.image?.file, p.coloring?.file]) if (typeof f === "string" && f && !out.includes(f)) out.push(f);
  }
  return out;
}

/** The reader copy that would be made from <masterDir>/<name>, without touching the real folders (the bytes, or throws). */
async function trialCopy(paths, group, masterDir, name, maxBytes) {
  const scratch = mkdtempSync(join(tmpdir(), "art-copies-"));
  try {
    const trial = {
      imagesDir: join(scratch, "images"),
      coloringDir: join(scratch, "coloring"),
      masterImagesDir: group === "images" ? masterDir : paths.masterImagesDir,
      masterColoringDir: group === "coloring" ? masterDir : paths.masterColoringDir,
      readerCopiesFile: join(scratch, "reader-copies.json"),
      workDir: scratch,
    };
    const names = await makeReaderCopies({ paths: trial, [group]: { 1: name }, log: () => {}, maxBytes });
    return readFileSync(join(group === "images" ? trial.imagesDir : trial.coloringDir, names[group][1]));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** What to do with one referenced picture: "not-made", "copy" (make or check its copy from the master),
 * "migrate" (public file with no master yet) or "replace" (the public file is a new full-size picture). */
async function classify(paths, group, name, maxBytes) {
  const g = GROUPS[group];
  const pub = join(g.dir(paths), name);
  const master = join(g.masters(paths), name);
  const pubExists = existsSync(pub);
  const masterExists = existsSync(master);
  if (!pubExists) return masterExists ? "copy" : "not-made";
  const rec = recordedFiles(paths)[`${group}/${name}`];
  const pubSha = sha256(readFileSync(pub));
  if (!masterExists) return rec ? (pubSha === rec.readerSha ? "copy" : "replace") : "migrate";
  if (pubSha === sha256(readFileSync(master))) return "copy";
  if (rec) return pubSha === rec.readerSha ? "copy" : "replace";
  // No record: the public file may be an older copy of this master.
  const fresh = await trialCopy(paths, group, g.masters(paths), name, maxBytes);
  return sha256(fresh) === pubSha ? "copy" : "replace";
}

/** Make the reader copies for the book's pictures in <repoRoot>/public from the full-size pictures in <repoRoot>/art.
 * Returns { moved, replaced, copied, notMade, errors }; errors are strings that start with "<dir>/<file>". */
export async function runArtCopies({
  repoRoot,
  bookId = DEFAULT_BOOK_ID,
  dryRun = false,
  log = console.log,
  maxBytes = READER_MAX_BYTES,
} = {}) {
  const paths = artPaths(repoRoot, bookId);
  const bookFile = bookPaths(repoRoot, bookId).bookFile;
  if (!existsSync(bookFile)) throw new Error(`Cannot find ${bookFile}`);
  const referenced = referencedPictures(JSON.parse(readFileSync(bookFile, "utf8")));
  const result = { moved: [], replaced: [], copied: [], notMade: [], errors: [] };

  for (const key of referenced) {
    const slash = key.indexOf("/");
    const group = key.slice(0, slash);
    const name = key.slice(slash + 1);
    const g = GROUPS[group];
    try {
      if (!g || !name || /[\\/]/.test(name) || name.includes(".."))
        throw new Error("is not a picture file in images/ or coloring/");
      const readerName = readerFileName(g.kind, name);
      if (readerName !== name)
        throw new Error(
          `its reader copy would be named ${readerName}; use a ${g.kind === "image" ? ".jpg" : ".png"} file name in book.json`,
        );
      const action = await classify(paths, group, name, maxBytes);
      if (action === "not-made") {
        result.notMade.push(key);
        log(`not made yet: ${key}`);
      } else if (action === "replace") {
        log(`${dryRun ? "would replace" : "replacing"} the full-size picture ${key}: the public file is a new picture`);
        if (!dryRun) {
          await trialCopy(paths, group, g.dir(paths), name, maxBytes); // throws before anything moves when no copy fits
          mkdirSync(g.masters(paths), { recursive: true });
          renameSync(join(g.dir(paths), name), join(g.masters(paths), name));
          log(`moved ${key} to the masters folder`);
          await makeReaderCopies({ paths, [group]: { 1: name }, log, maxBytes });
        }
        result.replaced.push(key);
      } else if (action === "migrate") {
        if (dryRun) log(`would move ${key} to the masters folder and make its reader copy`);
        else await migrateMasters(paths, { only: new Set([key]), log, maxBytes });
        result.moved.push(key);
      } else {
        if (!dryRun) await makeReaderCopies({ paths, [group]: { 1: name }, log, maxBytes });
        result.copied.push(key);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      result.errors.push(msg.startsWith(key) ? msg : `${key}: ${msg}`);
    }
  }
  return result;
}

// ---------------------------------------------------------------- command line
function help() {
  console.log(
    "Usage: node scripts/art-copies.mjs [--root <dir>] [--book <id>] [--dry-run]\n" +
      "Moves new full-size pictures of the book into art/ and makes the reader copies (400 KB or less) in public/.\n" +
      "  --root <dir>  the project folder (default: this repository)\n" +
      "  --book <id>   the catalog book (default: hanukkah)\n" +
      "  --dry-run     print what would happen, write nothing\n" +
      "  -h, --help    this text",
  );
}

async function main(argv) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let bookId = DEFAULT_BOOK_ID;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      help();
      return 0;
    }
    if (a === "--dry-run") dryRun = true;
    else if (a === "--book") {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
        console.error("--book needs a book id");
        return 2;
      }
      bookId = argv[++i];
      try {
        checkBookId(bookId);
      } catch (e) {
        console.error(e.message);
        return 2;
      }
    } else if (a === "--root") {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
        console.error("--root needs a folder");
        return 2;
      }
      root = resolve(argv[++i]);
    } else {
      console.error(`Unknown option ${a}. Try --help.`);
      return 2;
    }
  }
  const bookFile = bookPaths(root, bookId).bookFile;
  if (!existsSync(bookFile)) {
    console.error(`Cannot find ${bookFile.slice(root.length + 1)} in ${root}`);
    return 2;
  }
  let result;
  try {
    result = await runArtCopies({ repoRoot: root, bookId, dryRun });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  for (const m of result.errors) console.error(`FAILED ${m}`);
  console.log(
    `${dryRun ? "Dry run: nothing written. " : ""}${result.moved.length} moved, ${result.replaced.length} replaced, ${result.copied.length} checked, ${result.notMade.length} not made yet, ${result.errors.length} failed.`,
  );
  return result.errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    },
  );
}
