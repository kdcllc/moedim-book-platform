#!/usr/bin/env node
// Moves a book from a repo folder into storage: pictures to the pool, then v/<version>/book.json, then the catalog entry.
// Run from the repository root: npm run book:import -- --help
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, checkBookId } from "../book-paths.mjs";
import { BOOK_PICTURE_NAME, openBookFiles, openCatalogStore, poolLayout, StoreProblem, VERSION } from "./store.mjs";

const HELP = `Usage: npm run book:import -- --book <id> --from <repo folder> [options]

Uploads the pictures of a book (images/, coloring/ and the art folders, used by book.json or not) and the
reader-copies record to the pool, then v/<version>/book.json, then the catalog entry (kind "stored").
Repeatable: a file already stored with the same bytes is skipped; a different file under the same name stops
the import before anything is written.

  --book <id>              the book (required)
  --from <folder>          the repo folder holding the book (default .)
  --dry-run                list what would be uploaded; write nothing
  --verify                 read everything back and compare SHA-256 values and counts
  --no-catalog             stop before the catalog entry
  --publish                write the catalog entry as published (a new record, or an existing draft); without it a new
                           record is a draft and an existing status is kept. Not with --no-catalog or --restore-catalog;
                           with --dry-run it only says what it would do
  --catalog-only           verify the stored version again, save the old record, switch a static record to stored
  --backup <file>          where the old record goes (default orders-work/catalog-backup-<id>.json)
  --restore-catalog <file> put the old catalog record back
  --help                   this text

Settings (environment): STORE=fs (default, STORE_FS_ROOT) or STORE=azure (STORAGE_BLOB_URL, COSMOS_ENDPOINT, COSMOS_DATABASE).
Exit codes: 0 done, 1 problem, 2 bad arguments.`;

class Usage extends Error {}
class Problem extends Error {}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const contentType = (name) =>
  name.endsWith(".png") ? "image/png" : name.endsWith(".json") ? "application/json" : "image/jpeg";
const bookUrl = (id) => `/api/books/${id}/book.json`;

function parseArgs(argv) {
  const out = {
    book: undefined,
    from: ".",
    dryRun: false,
    verify: false,
    noCatalog: false,
    catalogOnly: false,
    publish: false,
    backup: undefined,
    restore: undefined,
    help: false,
  };
  const value = (i, flag) => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) throw new Usage(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--verify") out.verify = true;
    else if (a === "--no-catalog") out.noCatalog = true;
    else if (a === "--publish") out.publish = true;
    else if (a === "--catalog-only") out.catalogOnly = true;
    else if (a === "--book") out.book = value(++i, a);
    else if (a === "--from") out.from = value(++i, a);
    else if (a === "--backup") out.backup = value(++i, a);
    else if (a === "--restore-catalog") out.restore = value(++i, a);
    else throw new Usage(`unknown argument: ${a}`);
  }
  if (out.help) return out;
  if (out.book === undefined) throw new Usage("--book needs an id");
  try {
    checkBookId(out.book);
  } catch {
    throw new Usage("--book needs a valid book id");
  }
  if ([out.noCatalog, out.catalogOnly, out.restore !== undefined].filter(Boolean).length > 1)
    throw new Usage("use only one of --no-catalog, --catalog-only and --restore-catalog");
  if (out.publish && (out.noCatalog || out.restore !== undefined))
    throw new Usage("--publish writes the catalog entry; it cannot go with --no-catalog or --restore-catalog");
  if (out.backup !== undefined && (out.noCatalog || out.restore !== undefined))
    throw new Usage("--backup goes with --catalog-only or a plain import");
  return out;
}

function readBook(file) {
  let raw;
  try {
    raw = readFileSync(file);
  } catch {
    throw new Problem("cannot read the book file");
  }
  let book;
  try {
    book = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Problem("the book file is not valid JSON");
  }
  if (typeof book.version !== "string" || !VERSION.test(book.version))
    throw new Problem('book.json needs a "version" like 1.0.0');
  return { raw, book };
}

/** Every file to store: { key, bytes, type, group, name }; pictures are named by BOOK_PICTURE_NAME, others are skipped. */
function collect(paths) {
  const layout = poolLayout(paths);
  const files = [];
  for (const f of layout.folders) {
    let names = [];
    try {
      names = readdirSync(f.dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (!BOOK_PICTURE_NAME.test(name)) continue;
      files.push({
        key: f.prefix + name,
        bytes: readFileSync(join(f.dir, name)),
        type: contentType(name),
        group: f.group,
        name,
      });
    }
  }
  if (existsSync(layout.record.file))
    files.push({
      key: layout.record.key,
      bytes: readFileSync(layout.record.file),
      type: "application/json",
      group: "record",
      name: "",
    });
  return files;
}

function usedFiles(book) {
  const used = new Set();
  for (const p of book.pages ?? [])
    for (const f of [p.image?.file, p.coloring?.file]) if (typeof f === "string") used.add(f);
  return used;
}

const clip = (v, max) => (typeof v === "string" ? v.trim().slice(0, max).trim() || undefined : undefined);

/** The catalog record of a stored book: an existing one keeps title, order, status and personalizable. */
function catalogRecord(id, book, existing, now, publish = false) {
  const cover = book.pages?.[0]?.image?.file;
  const base = existing ?? {
    id,
    title: clip(book.title, 120) ?? id,
    ...(clip(book.subtitle, 200) ? { subtitle: clip(book.subtitle, 200) } : {}),
    ...(clip(book.ages, 40) ? { ages: clip(book.ages, 40) } : {}),
    language: typeof book.language === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(book.language) ? book.language : "en",
    status: "draft",
    sortOrder: 0,
    personalizable: false,
  };
  const rec = {
    ...base,
    ...(publish && base.status === "draft" ? { status: "published" } : {}),
    version: book.version,
    bundle: { kind: "stored", bookUrl: bookUrl(id) },
    updatedAt: now,
  };
  if (typeof cover === "string" && cover) rec.coverImage = `/api/books/${id}/${cover}`;
  return rec;
}

/** Reads everything back and compares it with what was meant to be stored. Returns the differences. */
async function verifyStored(files, id, expected) {
  const bad = [];
  let same = 0;
  for (const e of expected) {
    const got = await files.get(id, e.key);
    if (!got) bad.push(`missing: ${e.key}`);
    else if (sha256(got) !== sha256(e.bytes)) bad.push(`differs: ${e.key}`);
    else same++;
  }
  return { bad, same };
}

async function writeBackup(file, record) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
}

export async function run(argv, env = process.env, log = console.log, stores = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log(HELP);
    return 0;
  }
  const id = args.book;
  const now = new Date().toISOString();

  if (args.restore !== undefined) {
    let old;
    try {
      old = JSON.parse(readFileSync(args.restore, "utf8"));
    } catch {
      throw new Problem("cannot read the backup file");
    }
    if (!old || old.id !== id) throw new Problem(`the backup file is not the record of "${id}"`);
    if (args.dryRun) log(`would restore the catalog record of ${id}`);
    else {
      await (stores.catalog ?? (await openCatalogStore(env))).put(old);
      log(`Restored the catalog record of ${id}.`);
    }
    return 0;
  }

  const paths = bookPaths(resolve(args.from), id);
  const { raw, book } = readBook(paths.bookFile);
  const version = book.version;
  const items = collect(paths);
  const bookKey = `v/${version}/book.json`;
  const expected = [...items, { key: bookKey, bytes: raw, type: "application/json", group: "book", name: "" }];
  const used = usedFiles(book);
  const count = (group, folder) => {
    const mine = items.filter((i) => i.group === group);
    return { all: mine.length, used: mine.filter((i) => used.has(`${folder}/${i.name}`)).length };
  };
  const pics = count("images", "images");
  const colors = count("coloring", "coloring");
  const masters = items.filter((i) => i.group === "art").length;
  log(
    `${id} ${version}: ${pics.all} pictures (${pics.used} in use), ${colors.all} coloring pages (${colors.used} in use), ${masters} masters.`,
  );

  const files = stores.files ?? (await openBookFiles(env));

  if (args.catalogOnly) {
    const { bad, same } = await verifyStored(files, id, expected);
    if (bad.length) {
      for (const b of bad.slice(0, 20)) log(`  ${b}`);
      throw new Problem(`the stored version differs from ${args.from}: ${bad.length} of ${expected.length} files`);
    }
    log(`Verified ${same} of ${expected.length} stored files.`);
    const catalog = stores.catalog ?? (await openCatalogStore(env));
    const old = await catalog.get(id);
    if (!old) throw new Problem(`there is no catalog record for "${id}" to switch`);
    if (old.bundle?.kind === "stored" && !(args.publish && old.status === "draft")) {
      log(`${id} is already stored; nothing to switch.`);
      return 0;
    }
    const backup = args.backup ?? join("orders-work", `catalog-backup-${id}.json`);
    const next = catalogRecord(id, book, old, now, args.publish);
    if (args.dryRun) {
      log(
        `would save the old record to ${backup} and switch ${id} to stored${next.status === "published" ? " and published" : ""}`,
      );
      return 0;
    }
    await writeBackup(backup, old);
    await catalog.put(next);
    log(`Saved the old record to ${backup}. Switched ${id} to stored.`);
    return 0;
  }

  // Preflight: a different file under the same name stops everything before the first write.
  const toWrite = [];
  const conflicts = [];
  for (const e of expected) {
    const got = await files.get(id, e.key);
    if (!got) toWrite.push(e);
    else if (sha256(got) !== sha256(e.bytes)) conflicts.push(e.key);
  }
  if (conflicts.length) {
    for (const c of conflicts.slice(0, 20)) log(`  different file already stored: ${c}`);
    throw new Problem(`${conflicts.length} stored file(s) differ from ${args.from}; nothing was changed`);
  }
  log(
    `${args.dryRun ? "Would upload" : "Uploading"} ${toWrite.length} of ${expected.length} files (${expected.length - toWrite.length} already stored).`,
  );
  if (args.dryRun) {
    for (const e of toWrite) log(`  would upload ${e.key}`);
    if (args.publish) {
      const catalog = stores.catalog ?? (await openCatalogStore(env));
      const next = catalogRecord(id, book, await catalog.get(id), now, true);
      log(`would write the catalog entry of ${id} as ${next.status}`);
    }
    return 0;
  }
  // Pool pictures and the record first, then the version file.
  for (const e of toWrite.filter((x) => x.key !== bookKey)) await files.put(id, e.key, e.bytes, e.type);
  for (const e of toWrite.filter((x) => x.key === bookKey)) await files.put(id, e.key, e.bytes, e.type);

  if (args.verify) {
    const { bad, same } = await verifyStored(files, id, expected);
    if (bad.length) {
      for (const b of bad.slice(0, 20)) log(`  ${b}`);
      throw new Problem(`verify failed: ${bad.length} of ${expected.length} files differ`);
    }
    log(`Verified ${same} of ${expected.length} files.`);
  }

  if (args.noCatalog) {
    log("Stopped before the catalog entry (--no-catalog).");
    return 0;
  }
  const catalog = stores.catalog ?? (await openCatalogStore(env));
  const old = await catalog.get(id);
  if (old && old.bundle?.kind !== "stored") {
    // The record is about to change: keep the old one, as --catalog-only does.
    const backup = args.backup ?? join("orders-work", `catalog-backup-${id}.json`);
    await writeBackup(backup, old);
    log(`Saved the old record to ${backup}.`);
  }
  const written = catalogRecord(id, book, old, now, args.publish);
  await catalog.put(written);
  log(`Catalog entry of ${id}: ${old ? "updated" : "created"} (stored, ${written.status}).`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      if (e instanceof Usage) {
        console.error(`${e.message}\nRun with --help for usage.`);
        process.exit(2);
      }
      console.error(e instanceof Problem || e instanceof StoreProblem ? e.message : "book import failed");
      process.exit(1);
    },
  );
}
