// The workspace bridge: rebuilds, in a temporary folder, the layout scripts/family/book.mjs (runFamilyBook) reads,
// and writes the new or changed outputs back to storage.
//
//   area photos  <person>/<n>.<ext>      <-> family-test/<id>/photos/<person>/<n>.<ext>   (hydrate only)
//   area work    <path>                  <-> orders-work/<id>/<path>                       (all but book.pdf)
//   area orders  <path>                  <-> public/orders/<id>/<path>
//   area pdf     book.pdf                <-  orders-work/<id>/book.pdf                     (persist only)
//   family.json                          <-  order.family (consent: true), never persisted
//   the base book's book file, pictures, art masters and reader-copies file (public/book/book.json, public/images, public/coloring, art/images, art/coloring, art/reader-copies.json for Hanukkah; public/books/<id>/... for another book)
//                                         <-  the repo's base book and pictures (read-only links, never persisted)
//
// The folder is a stable per-order path (not a random name): the pipeline remembers photo checks by absolute photo
// path, so a new path per run would pay for every check again and could flip modes and redraw sheets and pages.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, DEFAULT_BOOK_ID } from "../pipeline.js";
import type { FileArea, OrderRecord, Stores } from "../ports.js";

/** Default repo root: this file is api/src/workflow or api/dist/workflow, three levels below it. */
export function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
}

export const WORKSPACE_ROOT = path.join(os.tmpdir(), "familybook-ws");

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

/** A read-only link to a foundation folder or file; copies when links are unavailable. */
async function link(from: string, to: string): Promise<void> {
  try {
    await fsp.stat(from);
  } catch {
    return; // that foundation path does not exist in this checkout: nothing to link
  }
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.symlink(from, to);
  } catch {
    await fsp.cp(from, to, { recursive: true });
  }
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

/**
 * Empties `dir` and rebuilds the workspace for `order` from storage. Returns the manifest of the stored files it wrote.
 * opts.repoRoot: where the foundation book and pictures are (default: this checkout).
 */
export async function hydrate(
  stores: Stores,
  order: OrderRecord,
  dir: string,
  opts: { repoRoot?: string } = {},
): Promise<Manifest> {
  const id = order.id;
  const repo = opts.repoRoot ?? defaultRepoRoot();
  if (!order.family) throw new Error("the family is not saved yet");
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });

  // The base book (a copy: the pipeline never writes it) and its pictures (read-only links). Every catalog book has
  // the same layout under the workspace as under the repo (Hanukkah: public/book, public/images, art/images ...).
  const base = order.baseBook ?? DEFAULT_BOOK_ID;
  const from = bookPaths(repo, base);
  const to = bookPaths(dir, base);
  await fsp.mkdir(path.dirname(to.bookFile), { recursive: true });
  await fsp.copyFile(from.bookFile, to.bookFile);
  await link(from.imagesDir, to.imagesDir);
  await link(from.coloringDir, to.coloringDir);
  await link(from.artImagesDir, to.artImagesDir);
  await link(from.artColoringDir, to.artColoringDir);
  await link(from.readerCopiesFile, to.readerCopiesFile);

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
