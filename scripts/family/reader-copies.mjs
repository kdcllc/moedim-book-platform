// Picture masters and reader copies. Full-size pictures live in <workDir>/images|coloring (masters);
// the reader gets copies of at most READER_MAX_BYTES in public/orders/<id>/images|coloring, recorded in
// <workDir>/reader-copies.json so unchanged masters are not processed again.
// Reads and writes only paths.workDir, paths.imagesDir and paths.coloringDir.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import sharp from "sharp";
import { READER_MAX_BYTES, readerFileName } from "./order.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const QUALITIES = [82, 76, 70, 64, 58, 52, 46, 40];
const COLOURS = [16, 8, 4];
const MIN_WIDTH = 512;

const KINDS = {
  images: { kind: "image", dir: (p) => p.imagesDir, masters: (p) => p.masterImagesDir },
  coloring: { kind: "coloring", dir: (p) => p.coloringDir, masters: (p) => p.masterColoringDir },
};

/** The reader-copies records. A file that is not valid JSON or has no "files" object throws when strict;
 * otherwise (dry runs) it counts as empty. */
function loadRecords(paths, { strict = true } = {}) {
  if (!existsSync(paths.readerCopiesFile)) return { version: 1, files: {} };
  const bad = (why) => new Error(`${paths.readerCopiesFile} ${why}; fix or delete it`);
  let data;
  try {
    data = JSON.parse(readFileSync(paths.readerCopiesFile, "utf8"));
  } catch {
    if (strict) throw bad("is not valid JSON");
    return { version: 1, files: {} };
  }
  if (!data || typeof data.files !== "object" || !data.files || Array.isArray(data.files)) {
    if (strict) throw bad('has no "files" object');
    return { version: 1, files: {} };
  }
  return { version: 1, files: data.files };
}

function atomicWrite(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function saveRecords(paths, records) {
  atomicWrite(paths.readerCopiesFile, JSON.stringify(records, null, 2) + "\n");
}

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();
}

/** The first encoding of the master at or under maxBytes; throws naming the master and its smallest size. */
async function encode(kind, masterFile, masterName, maxBytes) {
  const input = readFileSync(masterFile);
  const meta = await sharp(input).metadata();
  const width0 = meta.width ?? MIN_WIDTH;
  const widths = [width0];
  for (let w = Math.round(width0 * 0.85); w >= MIN_WIDTH; w = Math.round(w * 0.85)) widths.push(w);
  if (widths[widths.length - 1] > MIN_WIDTH) widths.push(MIN_WIDTH);
  let smallest = Infinity;
  for (const w of widths) {
    const settings = kind === "image" ? QUALITIES : COLOURS;
    for (const s of settings) {
      let pipe = sharp(input).rotate();
      if (w !== width0) pipe = pipe.resize({ width: w });
      pipe =
        kind === "image"
          ? pipe.flatten({ background: "#ffffff" }).jpeg({ quality: s, mozjpeg: true })
          : pipe.grayscale().png({ palette: true, colours: s });
      const buf = await pipe.toBuffer();
      if (buf.length <= maxBytes) return buf;
      smallest = Math.min(smallest, buf.length);
    }
  }
  throw new Error(`reader copy of ${masterName} does not fit ${maxBytes} bytes (smallest ${smallest} bytes)`);
}

/** Make (or reuse) one reader copy. Returns the reader file name. */
async function ensureCopy({ paths, records, group, master, maxBytes, log, label, encoded = null }) {
  const g = KINDS[group];
  const readerName = readerFileName(g.kind, master);
  const masterFile = join(g.masters(paths), master);
  if (!existsSync(masterFile)) throw new Error(`${label}: master picture ${master} not found in ${g.masters(paths)}`);
  const key = `${group}/${readerName}`;
  const readerFile = join(g.dir(paths), readerName);
  const masterSha = sha256(readFileSync(masterFile));
  const rec = records.files[key];
  if (
    rec &&
    rec.masterSha === masterSha &&
    existsSync(readerFile) &&
    sha256(readFileSync(readerFile)) === rec.readerSha
  )
    return readerName;
  const buf = encoded ?? (await encode(g.kind, masterFile, master, maxBytes));
  atomicWrite(readerFile, buf);
  records.files[key] = { master, masterSha, readerSha: sha256(buf), bytes: buf.length };
  saveRecords(paths, records);
  log(`reader copy ${key}: ${buf.length} bytes`);
  return readerName;
}

/** What migrateMasters would move: "images/<name>" / "coloring/<name>" files that are not recorded reader copies and have no master yet. Writes nothing.
 * `only` (a Set of such keys) limits the list; null means every file. A malformed records file counts as empty. */
export function pendingMigration(paths, { only = null } = {}) {
  const records = loadRecords(paths, { strict: false });
  const out = [];
  for (const [group, g] of Object.entries(KINDS)) {
    for (const name of listFiles(g.dir(paths))) {
      if (records.files[`${group}/${name}`]) continue;
      if (existsSync(join(g.masters(paths), name))) continue;
      if (only && !only.has(`${group}/${name}`)) continue;
      out.push(`${group}/${name}`);
    }
  }
  return out;
}

/** Move unrecorded full-size pictures into the masters folders and write their reader copies at once.
 * Every copy is encoded from the public file before anything moves, so a copy that cannot be made throws with nothing moved.
 * A picture whose reader copy would replace another unmoved picture (same reader name, that picture not moving in this run)
 * is refused: every other picture is still moved, then ONE Error lists every refused picture and nothing refused is touched.
 * When several pictures share a reader name (x.jpg and x.png), the copy is made from the newest one (ties: the one sorted last).
 * `only` (a Set of "images/<name>" / "coloring/<name>" keys) limits the run; null means every file. */
export async function migrateMasters(paths, { only = null, log = console.log, maxBytes = READER_MAX_BYTES } = {}) {
  const records = loadRecords(paths);
  const pending = pendingMigration(paths, { only });
  const parts = (id) => [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
  const selected = new Set(pending);
  const collisions = [];
  const safe = [];
  for (const id of pending) {
    const [group, name] = parts(id);
    const g = KINDS[group];
    const readerName = readerFileName(g.kind, name);
    if (
      readerName !== name &&
      existsSync(join(g.dir(paths), readerName)) &&
      !selected.has(`${group}/${readerName}`) &&
      !records.files[`${group}/${readerName}`]
    ) {
      collisions.push(`${id}: its reader copy ${readerName} would replace an unmoved picture in ${g.dir(paths)}`);
    } else safe.push(id);
  }
  // The master of each reader name: the newest public file, ties the one sorted last.
  const winners = new Map();
  for (const id of safe) {
    const [group, name] = parts(id);
    const g = KINDS[group];
    const readerId = `${group}/${readerFileName(g.kind, name)}`;
    const mtime = statSync(join(g.dir(paths), name)).mtimeMs;
    const best = winners.get(readerId);
    if (!best || mtime >= best.mtime) winners.set(readerId, { id, name, group, mtime });
  }
  const encoded = new Map();
  for (const w of winners.values())
    encoded.set(w.id, await encode(KINDS[w.group].kind, join(KINDS[w.group].dir(paths), w.name), w.name, maxBytes));
  for (const id of safe) {
    const [group, name] = parts(id);
    const g = KINDS[group];
    mkdirSync(g.masters(paths), { recursive: true });
    renameSync(join(g.dir(paths), name), join(g.masters(paths), name));
    log(`moved ${id} to the masters folder`);
  }
  const copies = {};
  for (const id of safe) {
    const [group, name] = parts(id);
    const readerId = `${group}/${readerFileName(KINDS[group].kind, name)}`;
    const w = winners.get(readerId);
    copies[id] = await ensureCopy({
      paths,
      records,
      group,
      master: w.name,
      maxBytes,
      log,
      label: w.id,
      encoded: encoded.get(w.id),
    });
  }
  if (collisions.length) throw new Error(`${collisions.length} picture(s) not moved:\n${collisions.join("\n")}`);
  return { moved: safe, copies };
}

/** Write the reader copies for page number -> master file name maps. Returns the reader names by page number. */
export async function makeReaderCopies({
  paths,
  images = {},
  coloring = {},
  log = console.log,
  maxBytes = READER_MAX_BYTES,
}) {
  const records = loadRecords(paths);
  const result = { images: {}, coloring: {} };
  for (const [group, map] of [
    ["images", images],
    ["coloring", coloring],
  ]) {
    for (const [n, master] of Object.entries(map)) {
      result[group][n] = await ensureCopy({
        paths,
        records,
        group,
        master,
        maxBytes,
        log,
        label: `page ${n} ${group}`,
      });
    }
  }
  return result;
}
