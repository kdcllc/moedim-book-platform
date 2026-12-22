#!/usr/bin/env node
// Fills the catalog store with an entry for every book present. Safe to repeat: a missing entry is created,
// an existing one only gets its `version` refreshed from book.json (admin edits are kept).
// Run from the repository root: npm run catalog:seed -- --help
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, builtInCatalogEntry, checkBookId, DEFAULT_BOOK_ID, listBooks } from "../book-paths.mjs";

const HELP = `Usage: npm run catalog:seed -- [--book <id>] [--dry-run] [--help]

Creates the catalog entry of every book present (public/book and public/books/<id>); an entry that is already
there only gets its version updated from book.json, every other field is kept. A second run changes nothing.

  --book <id>   seed only that book (default: every book present)
  --dry-run     print what would be created or updated; write nothing
  --help        this text

Settings (environment):
  STORE=fs        (default) writes catalog/<id>.json under STORE_FS_ROOT (default .api-data)
  STORE=azure     writes to the Cosmos container "catalog" of COSMOS_DATABASE (default familybook) at
                  COSMOS_ENDPOINT, signing in with Entra (DefaultAzureCredential); the container must exist

Exit codes: 0 done, 1 problem, 2 bad arguments.`;

class Usage extends Error {}
class Problem extends Error {}

function parseArgs(argv) {
  const out = { dryRun: false, help: false, book: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--book") {
      const v = argv[++i];
      if (v === undefined) throw new Usage("--book needs an id");
      try {
        out.book = checkBookId(v);
      } catch {
        throw new Usage("--book needs a valid book id");
      }
    } else throw new Usage(`unknown argument: ${a}`);
  }
  return out;
}

const bookUrl = (id) => (id === DEFAULT_BOOK_ID ? "/book/book.json" : `/books/${id}/book.json`);

function readBook(repoRoot, id) {
  try {
    return JSON.parse(readFileSync(bookPaths(repoRoot, id).bookFile, "utf8"));
  } catch {
    throw new Problem(`cannot read the book file of "${id}"`);
  }
}

// Same values as the contract (src/create/api-types.ts); tests/unit/catalog-seed.test.ts pins them equal.
export const LIMITS = { title: 120, subtitle: 200, ages: 40 };
export const CATALOG_VERSION = /^\d+\.\d+\.\d+$/;
export const CATALOG_LANGUAGE = /^[a-z]{2}(-[A-Z]{2})?$/;

/** Trimmed and cut to `max`; undefined when not text or empty. */
function clip(value, max) {
  if (typeof value !== "string") return undefined;
  const t = value.trim().slice(0, max).trim();
  return t || undefined;
}

/** The entry for a book that has none yet. */
function newEntry(repoRoot, id, index, now) {
  if (id === DEFAULT_BOOK_ID) return { ...builtInCatalogEntry(repoRoot), updatedAt: now };
  const book = readBook(repoRoot, id);
  const entry = { id, title: clip(book.title, LIMITS.title) ?? id };
  const subtitle = clip(book.subtitle, LIMITS.subtitle);
  if (subtitle) entry.subtitle = subtitle;
  const ages = clip(book.ages, LIMITS.ages);
  if (ages) entry.ages = ages;
  entry.language = typeof book.language === "string" && CATALOG_LANGUAGE.test(book.language) ? book.language : "en";
  entry.version = typeof book.version === "string" && CATALOG_VERSION.test(book.version) ? book.version : "0.0.0";
  const cover = book.pages?.[0]?.image?.file;
  if (typeof cover === "string" && cover) entry.coverImage = `/books/${id}/${cover}`;
  entry.status = "draft";
  entry.sortOrder = index * 10;
  entry.personalizable = false;
  entry.bundle = { kind: "static", bookUrl: bookUrl(id) };
  entry.updatedAt = now;
  return entry;
}

function currentVersion(repoRoot, id) {
  const v = readBook(repoRoot, id).version;
  return typeof v === "string" && CATALOG_VERSION.test(v) ? v : undefined;
}

function fsStore(env) {
  const dir = join(resolve(process.cwd(), env.STORE_FS_ROOT || ".api-data"), "catalog");
  const file = (id) => join(dir, `${checkBookId(id)}.json`);
  const write = (r) => {
    mkdirSync(dir, { recursive: true });
    const saved = { ...r, etag: randomUUID() };
    const tmp = `${file(r.id)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(saved));
    renameSync(tmp, file(r.id));
  };
  return {
    async get(id) {
      try {
        return JSON.parse(readFileSync(file(id), "utf8"));
      } catch (e) {
        if (e?.code === "ENOENT") return null;
        throw e;
      }
    },
    create: async (r) => write(r),
    update: async (r) => write(r),
  };
}

async function azureStore(env) {
  const endpoint = env.COSMOS_ENDPOINT;
  if (!endpoint) throw new Problem("COSMOS_ENDPOINT is not set");
  const apiRequire = createRequire(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "api", "package.json"));
  let CosmosClient;
  let DefaultAzureCredential;
  try {
    ({ CosmosClient } = apiRequire("@azure/cosmos"));
    ({ DefaultAzureCredential } = apiRequire("@azure/identity"));
  } catch {
    throw new Problem("the api/ packages are missing; run npm run api:install");
  }
  const db = new CosmosClient({ endpoint, aadCredentials: new DefaultAzureCredential() }).database(
    env.COSMOS_DATABASE || "familybook",
  );
  const container = db.container("catalog");
  try {
    await container.read();
  } catch (e) {
    if (e?.code === 404) throw new Problem('the Cosmos container "catalog" does not exist');
    throw new Problem("cannot reach the Cosmos catalog container");
  }
  const strip = (doc) => {
    const { _rid, _self, _attachments, _ts, _etag, ...rest } = doc;
    return rest;
  };
  return {
    async get(id) {
      const { resource } = await container.item(checkBookId(id), id).read();
      return resource ? strip(resource) : null;
    },
    create: async (r) => {
      await container.items.create(r);
    },
    update: async (r) => {
      await container.items.upsert(r);
    },
  };
}

export async function run(argv, env = process.env, log = console.log) {
  const args = parseArgs(argv);
  if (args.help) {
    log(HELP);
    return 0;
  }
  const repoRoot = process.cwd();
  const all = listBooks(repoRoot);
  let ids = all;
  if (args.book) {
    if (!all.includes(args.book)) throw new Problem(`no book "${args.book}" is present`);
    ids = [args.book];
  }
  const kind = env.STORE || "fs";
  if (kind !== "fs" && kind !== "azure") throw new Usage("STORE must be fs or azure");
  const store = kind === "fs" ? fsStore(env) : await azureStore(env);

  const now = new Date().toISOString();
  let created = 0;
  let updated = 0;
  let same = 0;
  for (const id of ids) {
    const existing = await store.get(id);
    if (!existing) {
      const entry = newEntry(repoRoot, id, all.indexOf(id), now);
      log(`${args.dryRun ? "would create" : "create"} ${id} (${entry.status})`);
      if (!args.dryRun) await store.create(entry);
      created++;
      continue;
    }
    const version = currentVersion(repoRoot, id);
    if (version && existing.version !== version) {
      log(`${args.dryRun ? "would update" : "update"} ${id} version ${existing.version} -> ${version}`);
      if (!args.dryRun) await store.update({ ...existing, version });
      updated++;
    } else {
      log(`unchanged ${id}`);
      same++;
    }
  }
  log(
    created + updated === 0
      ? `Nothing to change (${same} up to date).`
      : `${args.dryRun ? "Dry run: " : ""}${created} created, ${updated} updated, ${same} unchanged.`,
  );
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
      console.error(e instanceof Problem ? e.message : "catalog seed failed");
      process.exit(1);
    },
  );
}
