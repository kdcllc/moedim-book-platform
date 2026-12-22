// npm run book-pdf -- [--book <id> | --order <id>] [--out <file>] [--print-dir <folder>]
// Turns the foundation book or an order book into one print-ready PDF (8.75 x 8.75 in, 300 ppi pictures).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { artPaths } from "../art-copies.mjs";
import { bookPaths, checkBookId, DEFAULT_BOOK_ID } from "../book-paths.mjs";
import { orderPaths } from "../family/order.mjs";
import { describePage, PICTURE_BOXES, planPages } from "./layout.mjs";
import { renderPdf } from "./render.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "..", "..");
export const TARGET_PPI = 300;
export const JPEG_QUALITY = 85;
export const COLORING_COLOURS = 16;
export const MAX_PDF_BYTES = 40 * 1024 * 1024;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const USAGE =
  "Usage: node scripts/pdf/book-pdf.mjs [--book <id> | --order <id>] [--out <file>] [--print-dir <folder>] [-h|--help]";

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * resolvePicture(file, kind, pageNumber) -> { path, warning }. kind is "image" or "coloring".
 * A picture resolves to its full-size master when a reader-copies.json names one (foundation files: art/;
 * an order's own files: orders-work/<id>/), else to the public reader copy (with a warning).
 */
export function makePictureResolver({ repoRoot, orderId = null, bookId = DEFAULT_BOOK_ID }) {
  const publicDir = join(repoRoot, "public");
  const basePublicDir = bookPaths(repoRoot, bookId).publicDir;
  const art = artPaths(repoRoot, bookId);
  const load = (f) => {
    if (!existsSync(f)) return null;
    try {
      return readJson(f).files ?? {};
    } catch {
      return null;
    }
  };
  const artRecords = load(art.readerCopiesFile);
  let paths = null;
  let orderRecords = null;
  if (orderId) {
    paths = orderPaths(repoRoot, orderId);
    orderRecords = load(paths.readerCopiesFile);
  }
  const pickMaster = (records, key, masterDir) => {
    const master = records?.[key]?.master;
    return typeof master === "string" && master && !/[\\/]/.test(master) && existsSync(join(masterDir, master))
      ? join(masterDir, master)
      : null;
  };
  return function resolvePicture(file, kind, pageNumber) {
    const label = `page ${pageNumber}`;
    if (typeof file !== "string" || !file || file.includes("..") || file.includes("\\") || file.startsWith("/")) {
      throw new Error(`${label}: invalid picture file "${file}"`);
    }
    const dirName = kind === "coloring" ? "coloring" : "images";
    const own = orderId ? `orders/${orderId}/${dirName}/` : null;
    let path;
    let warning = null;
    if (own && file.startsWith(own)) {
      const master = pickMaster(
        orderRecords,
        `${dirName}/${file.slice(own.length)}`,
        kind === "coloring" ? paths.masterColoringDir : paths.masterImagesDir,
      );
      path = master ?? join(publicDir, file);
      if (!master) warning = `${label}: no full-size master; the reader copy is printed`;
    } else if (file.startsWith(`${dirName}/`)) {
      const master = pickMaster(artRecords, file, kind === "coloring" ? art.masterColoringDir : art.masterImagesDir);
      path = master ?? join(basePublicDir, file);
      if (!master) warning = `${label}: no full-size master; the reader copy is printed`;
    } else {
      throw new Error(
        `${label}: picture "${file}" is not a ${dirName}/ file${orderId ? ` or one of order ${orderId}` : ""}`,
      );
    }
    if (!existsSync(path)) throw new Error(`${label}: picture file ${file} not found (looked at ${path})`);
    return { path, warning };
  };
}

/** Pixel size of a picture printed at widthIn x heightIn: at least TARGET_PPI on both axes, source aspect kept within 1 px. */
export function printPixelSize(srcW, srcH, widthIn, heightIn) {
  const pxW = Math.ceil(widthIn * TARGET_PPI) + 2;
  let pxH = Math.round((pxW * srcH) / srcW);
  if (pxH < Math.ceil(heightIn * TARGET_PPI)) pxH = Math.ceil(heightIn * TARGET_PPI);
  return { pxW, pxH };
}

/** Resizes a picture so that it has at least 300 ppi at its placed size. Cached by source sha256 and size. */
async function preparePicture({ source, kind, box, printDir }) {
  const bytes = readFileSync(source);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const meta = await sharp(bytes).metadata();
  if (!meta.width || !meta.height) throw new Error(`cannot read the size of ${source}`);
  const scale = Math.min(box.w / meta.width, box.h / meta.height);
  const widthIn = meta.width * scale;
  const heightIn = meta.height * scale;
  const { pxW, pxH } = printPixelSize(meta.width, meta.height, widthIn, heightIn);
  const ext = kind === "coloring" ? "png" : "jpg";
  const name = `${sha.slice(0, 16)}-${pxW}x${pxH}.${ext}`;
  const target = join(printDir, "pictures", name);
  if (!existsSync(target)) {
    mkdirSync(dirname(target), { recursive: true });
    let pipe = sharp(bytes).rotate().resize(pxW, pxH, { kernel: "lanczos3" });
    pipe =
      kind === "coloring"
        ? pipe.grayscale().png({ palette: true, colours: COLORING_COLOURS, compressionLevel: 9 })
        : pipe.jpeg({ quality: JPEG_QUALITY, mozjpeg: true });
    const tmp = `${target}.tmp-${process.pid}`;
    await pipe.toFile(tmp);
    renameSync(tmp, target);
  }
  // the page HTML sits in printDir; the picture is referenced relative to it
  return { name, src: `pictures/${name}`, widthIn: Number(widthIn.toFixed(4)), heightIn: Number(heightIn.toFixed(4)) };
}

export async function buildBookPdf({
  repoRoot,
  orderId = null,
  bookId = null,
  outFile = null,
  printDir = null,
  log = console.log,
} = {}) {
  if (!repoRoot) throw new Error("repoRoot is required");
  if (orderId !== null && orderId !== undefined && bookId !== null && bookId !== undefined)
    throw new Error("--book and --order cannot be used together (an order uses its own base book)");
  let bookFile;
  let defaultOut;
  let defaultPrint;
  let baseBook = DEFAULT_BOOK_ID;
  if (orderId === null || orderId === undefined) {
    orderId = null;
    baseBook = checkBookId(bookId ?? DEFAULT_BOOK_ID);
    const bp = bookPaths(repoRoot, baseBook);
    bookFile = bp.bookFile;
    defaultOut = bp.pdfFile;
    defaultPrint = join(repoRoot, "pdf", `print-${baseBook === DEFAULT_BOOK_ID ? "foundation" : baseBook}`);
  } else {
    if (typeof orderId !== "string" || !ORDER_ID.test(orderId))
      throw new Error(`invalid order id "${orderId}" (use ^[a-z0-9][a-z0-9-]{0,39}$)`);
    const p = orderPaths(repoRoot, orderId);
    bookFile = p.bookFile;
    defaultOut = p.pdfFile;
    defaultPrint = p.printDir;
    if (!existsSync(bookFile)) throw new Error(`order book not found: ${bookFile} (run npm run family-book first)`);
  }
  if (!existsSync(bookFile)) throw new Error(`book not found: ${bookFile}`);
  const book = readJson(bookFile);
  if (orderId) {
    const declared = book.personalization?.baseBook;
    if (declared !== undefined) baseBook = checkBookId(declared);
  }
  const file = resolve(outFile ?? defaultOut);
  const dir = resolve(printDir ?? defaultPrint);

  const pages = planPages(book);
  const resolvePicture = makePictureResolver({ repoRoot, orderId, bookId: baseBook });
  const warnings = [];
  const used = new Set();
  for (let i = 0; i < pages.length; i++) {
    const desc = pages[i];
    if (!desc.picture) continue;
    const { file: pfile, kind, number } = desc.picture;
    const { path, warning } = resolvePicture(pfile, kind, number);
    if (warning && !warnings.includes(warning)) warnings.push(warning);
    const box = PICTURE_BOXES[desc.kind];
    try {
      const prepared = await preparePicture({ source: path, kind, box, printDir: dir });
      used.add(prepared.name);
      Object.assign(desc.picture, prepared);
    } catch (e) {
      throw new Error(`${describePage(desc, i)}: ${e.message}`);
    }
  }
  log(`rendering ${pages.length} pages ...`);
  const out = await renderPdf({ pages, printDir: dir, outFile: file, log });
  // the build worked: drop print-cache pictures this PDF did not use
  const cacheDir = join(dir, "pictures");
  if (existsSync(cacheDir)) {
    // only the builder's own cache files: <16 hex>-<w>x<h>.jpg|png and their .tmp-<pid> files; never folders or other files
    const OWN = /^[0-9a-f]{16}-\d+x\d+\.(jpg|png)(\.tmp-\d+)?$/;
    for (const e of readdirSync(cacheDir, { withFileTypes: true })) {
      if (e.isFile() && !used.has(e.name) && OWN.test(e.name)) rmSync(join(cacheDir, e.name), { force: true });
    }
  }
  return {
    file: out.file,
    pages: pages.length,
    bytes: out.bytes,
    warnings,
    coverPictureHeightIn: out.coverPictureHeightIn,
  };
}

function parseArgs(argv) {
  const opts = { orderId: null, bookId: null, outFile: null, printDir: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      return v;
    };
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--order") opts.orderId = value();
    else if (a === "--book") opts.bookId = value();
    else if (a === "--out") opts.outFile = value();
    else if (a === "--print-dir") opts.printDir = value();
    else throw new UsageError(`unknown option ${a}`);
  }
  if (opts.bookId !== null && !ORDER_ID.test(opts.bookId)) throw new UsageError(`invalid book id "${opts.bookId}"`);
  if (opts.bookId !== null && opts.orderId !== null) throw new UsageError("--book and --order cannot be used together");
  if (opts.orderId !== null && !ORDER_ID.test(opts.orderId)) throw new UsageError(`invalid order id "${opts.orderId}"`);
  return opts;
}

class UsageError extends Error {}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(
      `${USAGE}\n\nBuilds an 8.75 x 8.75 in print PDF (8.5 in trim plus 0.125 in bleed).\nDefault: the foundation book to pdf/foundation.pdf; --book <id> builds another catalog book to pdf/<id>.pdf; with --order, public/orders/<id>/book.json to orders-work/<id>/book.pdf.`,
    );
    return 0;
  }
  try {
    const r = await buildBookPdf({ repoRoot: REPO_ROOT, ...opts });
    console.log(`file: ${r.file}\npages: ${r.pages}\nsize: ${(r.bytes / 1048576).toFixed(1)} MB`);
    for (const w of r.warnings) console.log(`warning: ${w}`);
    return 0;
  } catch (e) {
    console.error(`book-pdf failed: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
