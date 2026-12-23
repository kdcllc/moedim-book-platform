// The workspace bridge: rebuilds, in a temporary folder, the layout scripts/family/book.mjs (runFamilyBook) reads,
// and writes the new or changed outputs back to storage.
//
//   area photos  <person>/<n>.<ext>      <-> family-test/<id>/photos/<person>/<n>.<ext>   (hydrate only)
//   area work    <path>                  <-> orders-work/<id>/<path>                       (all but book.pdf)
//   area orders  <path>                  <-> public/orders/<id>/<path>
//   area pdf     book.pdf                <-  orders-work/<id>/book.pdf                     (persist only)
//   family.json                          <-  order.family (consent: true), never persisted
//   the base book (area books, the order's pinned version): its book.json, the pool pictures it names and their masters,
//   written to the bookPaths layout of scripts/book-paths.mjs, in the work folder (local files only: the repo holds no book;
//   `npm run book:pull -- <id>` fills the same folders from storage). Never persisted. Pool files never change, so each is downloaded once per
//   machine into a cache folder and copied from there.
//
// The folder is a stable per-order path (not a random name): the pipeline remembers photo checks by absolute photo
// path, so a new path per run would pay for every check again and could flip modes and redraw sheets and pages.
import { promises as fsp, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadBaseBook } from "../core/book-serve.js";
import { bookPaths, DEFAULT_BOOK_ID } from "../pipeline.js";
import type { FileArea, OrderRecord, Stores } from "../ports.js";

export const WORKSPACE_ROOT = path.join(os.tmpdir(), "familybook-ws");
/** Where downloaded pool files are kept between runs (a file in a pool is never overwritten or deleted). */
const POOL_CACHE_ROOT = path.join(os.tmpdir(), "familybook-pool");

/** At most this many book folders are kept in the cache; the least recently used go first. */
export const MAX_CACHED_BOOKS = 8;
const IN_USE = new Map<string, number>();
const TRASH = ".trash-";

/** Removes the oldest book folders of the cache above the limit, never one a run is reading from now. */
async function pruneCache(cacheRoot: string): Promise<void> {
  let names: string[];
  try {
    names = (await fsp.readdir(cacheRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return;
  }
  // Folders an earlier prune renamed but did not finish removing are not books: remove them now.
  for (const n of names.filter((x) => x.startsWith(TRASH)))
    await fsp.rm(path.join(cacheRoot, n), { recursive: true, force: true });
  names = names.filter((x) => !x.startsWith(TRASH));
  if (names.length <= MAX_CACHED_BOOKS) return;
  const aged = await Promise.all(
    names.map(async (n) => ({ n, t: (await fsp.stat(path.join(cacheRoot, n)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  aged.sort((a, b) => a.t - b.t);
  let left = names.length;
  for (const { n } of aged) {
    if (left <= MAX_CACHED_BOOKS) break;
    const dir = path.join(cacheRoot, n);
    if (IN_USE.has(dir)) continue;
    // No await between the check above and the rename: a hydrate that starts later finds no folder and downloads anew.
    const trash = path.join(cacheRoot, `${TRASH}${Math.random().toString(36).slice(2)}-${n}`);
    try {
      renameSync(dir, trash);
    } catch {
      continue;
    }
    left--;
    await fsp.rm(trash, { recursive: true, force: true });
  }
}

/** The base book cannot be used: a plain message for the family, no retry, no spend. */
export class BaseBookError extends Error {}

/** The stable workspace folder of one order. */
export function workspaceDir(orderId: string, root: string = WORKSPACE_ROOT): string {
  return path.join(root, orderId);
}

interface Stat {
  size: number;
  mtimeMs: number;
}

/** What hydrate wrote (and persist uploaded since), by workspace-relative `/` path: persist uploads only what differs. */
export type Manifest = Map<string, Stat>;

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".html": "text/html",
};

export function contentTypeOf(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** The folder `rel` (a stored `/` path) inside `base`; throws when it would leave `base`. */
function inside(base: string, rel: string): string {
  const target = path.resolve(base, ...rel.split("/"));
  const back = path.relative(base, target);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) throw new Error("a stored file has an unsafe path");
  return target;
}

async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

async function writeStored(stores: Stores, area: FileArea, orderId: string, base: string, rel: string): Promise<void> {
  const got = await stores.files.get(area, orderId, rel);
  if (!got) return;
  const target = inside(base, rel);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, got.bytes);
}

async function walk(dir: string, base = ""): Promise<string[]> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(path.join(dir, e.name), rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

async function record(manifest: Manifest, dir: string, rel: string): Promise<void> {
  const s = await fsp.stat(path.join(dir, ...rel.split("/")));
  manifest.set(rel, { size: s.size, mtimeMs: s.mtimeMs });
}

const PICTURE = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
const GROUPS = ["images", "coloring"] as const;
type Group = (typeof GROUPS)[number];

interface BookLike {
  pages?: Array<{ image?: { file?: unknown }; coloring?: { file?: unknown } }>;
}

/** The pictures a book names, as { group, name } (relative names `images/<name>`, `coloring/<name>`), in page order. */
function namedPictures(book: unknown): Array<{ group: Group; name: string }> {
  const out: Array<{ group: Group; name: string }> = [];
  const seen = new Set<string>();
  for (const page of (book as BookLike).pages ?? []) {
    for (const group of GROUPS) {
      const file = (group === "images" ? page.image : page.coloring)?.file;
      if (typeof file !== "string" || !file.startsWith(`${group}/`)) continue;
      const name = file.slice(group.length + 1);
      if (seen.has(file)) continue;
      seen.add(file);
      out.push({ group, name });
    }
  }
  return out;
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await fsp.stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Writes the order's pinned base book into the workspace: book.json, the pool pictures it names (reader copies) and
 * their masters, and the reader-copies record. Throws BaseBookError, before anything is written, when the version or a
 * picture is not stored.
 */
async function hydrateBase(
  stores: Stores,
  order: OrderRecord,
  dir: string,
  cacheRoot: string,
  log: (m: string) => void,
): Promise<void> {
  const found = await loadBaseBook(stores, order, DEFAULT_BOOK_ID);
  const id = order.baseBook ?? DEFAULT_BOOK_ID;
  if (!found) {
    throw new BaseBookError(
      order.baseBookVersion !== undefined
        ? `The book "${id}" version ${order.baseBookVersion} is no longer stored, so this order cannot be worked on.`
        : `The book "${id}" has no stored version, so this order cannot be worked on.`,
    );
  }
  if (order.baseBookVersion === undefined) {
    log(`Order has no pinned base book version; using ${id} ${found.version} (design rule 9).`);
  }

  const pictures = namedPictures(found.book);
  const listed = new Set((await stores.files.list("books", id, "pool/")).map((f) => f.path));
  const cache = (rel: string): string => inside(path.join(cacheRoot, id), rel);
  const available = async (rel: string): Promise<boolean> => listed.has(rel) || (await exists(cache(rel)));

  const missing: string[] = [];
  for (const p of pictures) {
    if (!PICTURE.test(p.name) || !(await available(`pool/${p.group}/${p.name}`))) missing.push(`${p.group}/${p.name}`);
  }
  if (missing.length) {
    const shown = missing.slice(0, 3).join(", ") + (missing.length > 3 ? ` and ${missing.length - 3} more` : "");
    throw new BaseBookError(
      `The book "${id}" version ${found.version} is missing ${missing.length} picture(s) in storage (${shown}), so this order was not started.`,
    );
  }

  // The pool's record names each reader copy's full-size master (used by the print PDF and the family pages).
  const recordBytes = (await stores.files.get("books", id, "pool/reader-copies.json"))?.bytes ?? null;
  let record: { files?: Record<string, { master?: unknown }> } = {};
  if (recordBytes) {
    try {
      record = JSON.parse(new TextDecoder().decode(recordBytes));
    } catch {
      record = {};
    }
  }

  /** Brings one pool file into `to`: from the cache, else downloaded once. False when it is not stored. */
  async function fetchInto(rel: string, to: string): Promise<boolean> {
    const cached = cache(rel);
    // A second process sharing the cache may remove a file between the check and the copy: download it once more.
    for (let attempt = 0; ; attempt++) {
      if (!(await exists(cached))) {
        const got = await stores.files.get("books", id, rel);
        if (!got) return false;
        await fsp.mkdir(path.dirname(cached), { recursive: true });
        const tmp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
          await fsp.writeFile(tmp, got.bytes);
          await fsp.rename(tmp, cached);
        } catch (e) {
          await fsp.rm(tmp, { force: true });
          throw e;
        }
      }
      await fsp.mkdir(path.dirname(to), { recursive: true });
      try {
        await fsp.copyFile(cached, to);
        return true;
      } catch (e) {
        if (attempt > 0 || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  }

  const paths = bookPaths(dir, id);
  const folders = {
    images: { reader: paths.imagesDir, master: paths.artImagesDir },
    coloring: { reader: paths.coloringDir, master: paths.artColoringDir },
  };
  await fsp.mkdir(path.dirname(paths.bookFile), { recursive: true });
  await fsp.writeFile(paths.bookFile, `${JSON.stringify(found.book, null, 2)}\n`);
  let masterGone = 0;
  await forEachLimited(pictures, 6, async (p) => {
    const rel = `${p.group}/${p.name}`;
    if (!(await fetchInto(`pool/${rel}`, path.join(folders[p.group].reader, p.name)))) {
      throw new BaseBookError(
        `The book "${id}" is missing the picture ${rel} in storage, so this order was not started.`,
      );
    }
    const master = record.files?.[rel]?.master;
    if (typeof master !== "string" || !PICTURE.test(master)) return;
    if (listed.has(`pool/art/${p.group}/${master}`)) {
      await fetchInto(`pool/art/${p.group}/${master}`, path.join(folders[p.group].master, master));
    } else masterGone++;
  });
  if (masterGone) log("A full-size picture of the base book is not stored; the print uses its reader copy.");
  if (recordBytes) {
    await fsp.mkdir(path.dirname(paths.readerCopiesFile), { recursive: true });
    await fsp.writeFile(paths.readerCopiesFile, recordBytes);
  }
}

/**
 * Empties `dir` and rebuilds the workspace for `order` from storage. Returns the manifest of the stored files it wrote.
 * opts.cacheDir: where downloaded pool files are kept between runs (default POOL_CACHE_ROOT); opts.log: the run log.
 */
export async function hydrate(
  stores: Stores,
  order: OrderRecord,
  dir: string,
  opts: { cacheDir?: string; log?: (m: string) => void } = {},
): Promise<Manifest> {
  const id = order.id;
  if (!order.family) throw new Error("the family is not saved yet");
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });

  // The pinned base book and its pictures, in the layout of scripts/book-paths.mjs (local, git-ignored folders; the repo holds no book).
  const base = order.baseBook ?? DEFAULT_BOOK_ID;
  const cacheRoot = opts.cacheDir ?? POOL_CACHE_ROOT;
  const bookCache = path.join(cacheRoot, base);
  IN_USE.set(bookCache, (IN_USE.get(bookCache) ?? 0) + 1);
  try {
    await hydrateBase(stores, order, dir, cacheRoot, opts.log ?? (() => undefined));
    const now = new Date();
    await fsp.utimes(bookCache, now, now).catch(() => undefined);
  } finally {
    const n = (IN_USE.get(bookCache) ?? 1) - 1;
    if (n > 0) IN_USE.set(bookCache, n);
    else IN_USE.delete(bookCache);
  }
  await pruneCache(cacheRoot).catch(() => undefined);

  // family.json holds the order's family only (descriptions come through the work area's descriptions.json).
  const family: Record<string, unknown> = { consent: true, people: order.family.people };
  if (order.family.titleLine) family.titleLine = order.family.titleLine;
  if (order.family.dedication) family.dedication = order.family.dedication;
  if (base !== DEFAULT_BOOK_ID) family.baseBook = base;
  const famDir = path.join(dir, "family-test", id);
  await fsp.mkdir(famDir, { recursive: true });
  await fsp.writeFile(path.join(famDir, "family.json"), JSON.stringify(family, null, 2) + "\n");

  const manifest: Manifest = new Map();
  const targets: Array<{ area: FileArea; base: string; relBase: string }> = [
    { area: "photos", base: path.join(famDir, "photos"), relBase: "" },
    { area: "work", base: path.join(dir, "orders-work", id), relBase: `orders-work/${id}` },
    { area: "orders", base: path.join(dir, "public", "orders", id), relBase: `public/orders/${id}` },
  ];
  for (const t of targets) {
    const files = await stores.files.list(t.area, id);
    await fsp.mkdir(t.base, { recursive: true });
    await forEachLimited(files, 6, async (f) => {
      await writeStored(stores, t.area, id, t.base, f.path);
      if (t.relBase) await record(manifest, dir, `${t.relBase}/${f.path}`);
    });
  }
  // A pdf stored earlier is not brought back: the pipeline builds it again.
  await fsp.mkdir(path.join(dir, "orders-work", id), { recursive: true });
  return manifest;
}

/**
 * Uploads every new or changed file (size or mtime differs from the manifest) and records it in the manifest.
 * Order: work, then orders (the files route serves a master only when strictly newer than its reader copy), then pdf.
 * Returns the number of files uploaded. Never uploads the foundation links, family.json or photos.
 */
export async function persist(stores: Stores, orderId: string, dir: string, manifest: Manifest): Promise<number> {
  const workRel = `orders-work/${orderId}`;
  const ordersRel = `public/orders/${orderId}`;
  let uploaded = 0;

  async function upload(area: FileArea, rel: string, storedPath: string): Promise<void> {
    if (!storedPath.split("/").every((s) => SEGMENT.test(s)) || storedPath.endsWith(".tmp")) return;
    const abs = path.join(dir, ...rel.split("/"));
    let before;
    try {
      before = await fsp.stat(abs);
    } catch {
      return; // gone since the walk (a temporary file)
    }
    const known = manifest.get(rel);
    if (known && known.size === before.size && known.mtimeMs === before.mtimeMs) return;
    const bytes = await fsp.readFile(abs);
    await stores.files.put(area, orderId, storedPath, bytes, contentTypeOf(abs));
    // The stat taken BEFORE the read: a file written while it was read differs next time and is sent again.
    manifest.set(rel, { size: before.size, mtimeMs: before.mtimeMs });
    uploaded++;
  }

  const workFiles = (await walk(path.join(dir, ...workRel.split("/")))).filter((f) => f !== "book.pdf");
  for (const f of workFiles) await upload("work", `${workRel}/${f}`, f);
  for (const f of await walk(path.join(dir, ...ordersRel.split("/")))) await upload("orders", `${ordersRel}/${f}`, f);
  await upload("pdf", `${workRel}/book.pdf`, "book.pdf");
  return uploaded;
}
