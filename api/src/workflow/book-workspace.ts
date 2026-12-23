// The scratch folder of one book run: only the files a stage needs come from storage (area "books"), and every new or
// changed file under draft/ goes back. Same layout as the storage area (docs/family-book/book-engine.md).
import { type Dirent, promises as fsp, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BookProjectRecord, CostEntry, Stores } from "../ports.js";
import { mapCallLine } from "./costs.js";

export const BOOK_WORKSPACE_ROOT = path.join(os.tmpdir(), "bookengine-ws");
export const REDONE_FILE = "draft/redone.json";
const SKIP = new Set(["draft/ledger.json", "draft/calls.jsonl"]);

export const bookWorkspaceDir = (bookId: string, root: string = BOOK_WORKSPACE_ROOT): string => path.join(root, bookId);

/** The cost entries of a book are kept under this id; they never count toward a person's allowance. */
export const bookCostId = (bookId: string): string => `book-${bookId}`;

export type BookManifest = Map<string, { size: number; mtimeMs: number }>;

/** The stored paths a stage reads (not the files it makes). */
export function neededFiles(project: BookProjectRecord, stage: string): string[] {
  const out = [REDONE_FILE];
  const sheets = project.cast.flatMap((c) => (c.sheet ? [`draft/sheets/${c.sheet}`] : []));
  if (stage === "sheets" || stage === "pictures") out.push(...sheets);
  for (const p of project.pages) {
    if (stage === "pictures" && p.image?.file) out.push(`draft/images/${p.image.file}`);
    if (stage === "coloring" && p.image?.file) {
      out.push(`draft/images/${p.image.file}`, `draft/art/images/${p.image.file.replace(/\.[^.]+$/, ".png")}`);
      if (p.coloring?.file) out.push(`draft/coloring/${p.coloring.file}`);
    }
  }
  return out;
}

async function stamp(manifest: BookManifest, dir: string, rel: string): Promise<void> {
  const st = await fsp.stat(path.join(dir, ...rel.split("/")));
  manifest.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
}

/** Empties `dir` and copies the needed files that exist in storage. */
export async function hydrateBook(
  stores: Stores,
  project: BookProjectRecord,
  dir: string,
  stage: string,
): Promise<BookManifest> {
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(path.join(dir, "draft"), { recursive: true });
  const manifest: BookManifest = new Map();
  for (const rel of new Set(neededFiles(project, stage))) {
    const got = await stores.files.get("books", project.id, rel);
    if (!got) continue;
    const abs = path.join(dir, ...rel.split("/"));
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, got.bytes);
    await stamp(manifest, dir, rel);
  }
  return manifest;
}

async function walk(dir: string, base = ""): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(path.join(dir, base), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(dir, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };

/** Uploads every new or changed file under draft/. Returns how many. */
export async function persistBook(
  stores: Stores,
  bookId: string,
  dir: string,
  manifest: BookManifest,
): Promise<number> {
  let n = 0;
  for (const rel of await walk(dir, "draft")) {
    if (SKIP.has(rel) || rel.endsWith(".tmp")) continue;
    const abs = path.join(dir, ...rel.split("/"));
    let st: Stats;
    try {
      st = await fsp.stat(abs);
    } catch {
      continue;
    }
    const known = manifest.get(rel);
    if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) continue;
    const bytes = await fsp.readFile(abs);
    await stores.files.put("books", bookId, rel, bytes, TYPES[path.extname(rel)] ?? "application/octet-stream");
    manifest.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
    n++;
  }
  return n;
}

/**
 * Copies calls.jsonl lines not yet copied into the cost log (the failed ones too). `state.done` counts the lines
 * already copied by this attempt and moves only after the entry is stored, so no line is stored twice.
 */
export async function copyBookCosts(
  stores: Stores,
  bookId: string,
  dir: string,
  state: { done: number },
): Promise<number> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(dir, "draft", "calls.jsonl"), "utf8");
  } catch {
    return 0;
  }
  const lines = text.split("\n");
  lines.pop(); // empty, or a line still being written
  let added = 0;
  for (; state.done < lines.length; state.done++) {
    let entry: CostEntry | null = null;
    try {
      entry = mapCallLine(bookCostId(bookId), JSON.parse(lines[state.done]));
    } catch {
      entry = null;
    }
    if (entry) {
      await stores.costs.add(entry);
      added++;
    }
  }
  return added;
}

export async function bookSpent(stores: Stores, bookId: string): Promise<number> {
  const entries = await stores.costs.listByOrder(bookCostId(bookId));
  return entries.reduce((n, e) => n + (Number(e.usd) || 0), 0);
}
