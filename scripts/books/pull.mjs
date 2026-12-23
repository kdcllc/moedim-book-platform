#!/usr/bin/env node
// Fills a book's local folders (book.json, images, coloring, art, reader-copies record) from storage.
// Run from the repository root: npm run book:pull -- --help
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, checkBookId } from "../book-paths.mjs";
import { openBookFiles, openCatalogStore, poolLayout, StoreProblem, VERSION } from "./store.mjs";

const HELP = `Usage: npm run book:pull -- <id> [--version x.y.z] [--to <repo folder>] [--force] [--dry-run]

Fills the local folders of the book (public/books/<id>/ or, for hanukkah, public/ and art/) from storage:
the stored book.json of the version (default: the current version), the pool pictures and the reader-copies record.
A local file that differs is never overwritten unless --force is given; then nothing is written at all.

  --version x.y.z   a stored version (default: the catalog's current version, else the newest stored)
  --to <folder>     the repo folder to fill (default .)
  --force           overwrite changed local files
  --dry-run         say what would be written; write nothing
  --help            this text

Settings (environment): STORE=fs (default, STORE_FS_ROOT) or STORE=azure (STORAGE_BLOB_URL, COSMOS_ENDPOINT, COSMOS_DATABASE).
Exit codes: 0 done, 1 problem, 2 bad arguments.`;

class Usage extends Error {}
class Problem extends Error {}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function parseArgs(argv) {
  const out = { id: undefined, version: undefined, to: ".", force: false, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--force") out.force = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--version" || a === "--to") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Usage(`${a} needs a value`);
      if (a === "--version") out.version = v;
      else out.to = v;
    } else if (a.startsWith("--")) throw new Usage(`unknown argument: ${a}`);
    else if (out.id === undefined) out.id = a;
    else throw new Usage(`unexpected argument: ${a}`);
  }
  if (out.help) return out;
  if (out.id === undefined) throw new Usage("the book id is missing");
  try {
    checkBookId(out.id);
  } catch {
    throw new Usage("the book id is not valid");
  }
  if (out.version !== undefined && !VERSION.test(out.version)) throw new Usage("--version needs x.y.z");
  return out;
}

const versionParts = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

async function currentVersion(files, env, id) {
  const record = await (await openCatalogStore(env)).get(id).catch(() => null);
  if (record && typeof record.version === "string" && VERSION.test(record.version)) return record.version;
  let best;
  for (const p of await files.list(id, "v/")) {
    const m = /^v\/(\d+\.\d+\.\d+)\/book\.json$/.exec(p);
    if (m?.[1] && (!best || newer(m[1], best))) best = m[1];
  }
  return best;
}

export async function run(argv, env = process.env, log = console.log) {
  const args = parseArgs(argv);
  if (args.help) {
    log(HELP);
    return 0;
  }
  const id = args.id;
  const files = await openBookFiles(env);
  const version = args.version ?? (await currentVersion(files, env, id));
  if (!version) throw new Problem(`no stored version of "${id}"`);
  const paths = bookPaths(resolve(args.to), id);
  const layout = poolLayout(paths);

  // What to write: { file, bytes }.
  const bookBytes = await files.get(id, `v/${version}/book.json`);
  if (!bookBytes) throw new Problem(`version ${version} of "${id}" is not stored`);
  const plan = [{ file: paths.bookFile, bytes: bookBytes }];
  for (const f of layout.folders) {
    for (const key of await files.list(id, f.prefix)) {
      const rest = key.slice(f.prefix.length);
      if (rest.includes("/")) continue; // a deeper folder belongs to another group (pool/art/...)
      const bytes = await files.get(id, key);
      if (bytes) plan.push({ file: join(f.dir, rest), bytes });
    }
  }
  const record = await files.get(id, layout.record.key);
  if (record) plan.push({ file: layout.record.file, bytes: record });

  const changed = plan.filter((p) => existsSync(p.file) && sha256(readFileSync(p.file)) !== sha256(p.bytes));
  if (changed.length && !args.force) {
    for (const c of changed.slice(0, 20)) log(`  local file differs: ${c.file}`);
    throw new Problem(`${changed.length} local file(s) differ; use --force to overwrite. Nothing was written.`);
  }
  const todo = plan.filter((p) => !existsSync(p.file) || changed.includes(p));
  log(
    `${id} ${version}: ${args.dryRun ? "would write" : "writing"} ${todo.length} of ${plan.length} files (${plan.length - todo.length} already there).`,
  );
  if (args.dryRun) return 0;
  for (const p of todo) {
    mkdirSync(dirname(p.file), { recursive: true });
    writeFileSync(p.file, p.bytes);
  }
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
      console.error(e instanceof Problem || e instanceof StoreProblem ? e.message : "book pull failed");
      process.exit(1);
    },
  );
}
