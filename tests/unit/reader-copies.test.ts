import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const rc = (await import("../../scripts/family/reader-copies.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
const { migrateMasters, pendingMigration, makeReaderCopies } = rc;
const { orderPaths, READER_MAX_BYTES } = order;

let root: string;
let paths: any;
const quiet = () => {};

async function noise(w: number, h: number, format: "png" | "jpeg", seed = 1) {
  const data = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    data[i] = s >>> 24;
  }
  const img = sharp(data, { raw: { width: w, height: h, channels: 3 } });
  return format === "png" ? img.png({ compressionLevel: 1 }).toBuffer() : img.jpeg({ quality: 95 }).toBuffer();
}
const put = (dir: string, name: string, data: Buffer) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), data);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "reader-copies-"));
  paths = orderPaths(root, "t1");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("migrateMasters", () => {
  it("moves unrecorded pictures into the masters and writes reader copies at once", async () => {
    const big = await noise(1024, 1536, "jpeg");
    put(paths.imagesDir, "p1.jpg", big);
    put(paths.coloringDir, "p1.jpg", big);
    const r = await migrateMasters(paths, { log: quiet });
    expect(r.moved).toEqual(["images/p1.jpg", "coloring/p1.jpg"]);
    expect(r.copies).toEqual({ "images/p1.jpg": "p1.jpg", "coloring/p1.jpg": "p1.png" });
    expect(readFileSync(join(paths.masterImagesDir, "p1.jpg")).equals(big)).toBe(true);
    expect(statSync(join(paths.imagesDir, "p1.jpg")).size).toBeLessThanOrEqual(READER_MAX_BYTES);
    expect(existsSync(join(paths.coloringDir, "p1.png"))).toBe(true);
    const rec = JSON.parse(readFileSync(paths.readerCopiesFile, "utf8"));
    expect(rec.version).toBe(1);
    expect(Object.keys(rec.files).sort()).toEqual(["coloring/p1.png", "images/p1.jpg"]);
  }, 60000);

  it("is idempotent and skips recorded copies", async () => {
    put(paths.imagesDir, "p1.jpg", await noise(1024, 1536, "jpeg"));
    await migrateMasters(paths, { log: quiet });
    const copy = join(paths.imagesDir, "p1.jpg");
    const before = readFileSync(copy);
    const again = await migrateMasters(paths, { log: quiet });
    expect(again.moved).toEqual([]);
    expect(readFileSync(copy).equals(before)).toBe(true);
    expect(pendingMigration(paths)).toEqual([]);
  }, 60000);

  it("never overwrites an existing master", async () => {
    const mine = await noise(64, 64, "jpeg", 7);
    const theirs = await noise(64, 64, "jpeg", 9);
    put(paths.masterImagesDir, "p1.jpg", mine);
    put(paths.imagesDir, "p1.jpg", theirs);
    const r = await migrateMasters(paths, { log: quiet });
    expect(r.moved).toEqual([]);
    expect(readFileSync(join(paths.masterImagesDir, "p1.jpg")).equals(mine)).toBe(true);
    expect(readFileSync(join(paths.imagesDir, "p1.jpg")).equals(theirs)).toBe(true);
  });

  it("returns nothing for missing public folders", async () => {
    expect((await migrateMasters(paths, { log: quiet })).moved).toEqual([]);
    expect(existsSync(paths.readerCopiesFile)).toBe(false);
  });

  it("pendingMigration lists what migrate moves and writes nothing", async () => {
    put(paths.imagesDir, "a.jpg", await noise(64, 64, "jpeg"));
    put(paths.coloringDir, "b.png", await noise(64, 64, "png"));
    const snap = () =>
      [paths.imagesDir, paths.coloringDir, paths.workDir].map((d) => (existsSync(d) ? readdirSync(d) : null));
    const before = JSON.stringify(snap());
    const pending = pendingMigration(paths);
    expect(JSON.stringify(snap())).toBe(before);
    expect(existsSync(paths.workDir)).toBe(false);
    const r = await migrateMasters(paths, { log: quiet });
    expect(r.moved).toEqual(pending);
    expect(pending).toEqual(["images/a.jpg", "coloring/b.png"]);
  });
});

describe("migrateMasters collisions and failures", () => {
  it("keeps an unmoved picture that is another picture's reader-copy name", async () => {
    const jpg = await noise(64, 64, "jpeg", 3);
    const png = await noise(64, 64, "png", 4);
    put(paths.coloringDir, "coloring-14.jpg", jpg);
    put(paths.coloringDir, "coloring-14.png", png);
    const pending = pendingMigration(paths);
    const r = await migrateMasters(paths, { log: quiet });
    expect(pending).toEqual(["coloring/coloring-14.jpg", "coloring/coloring-14.png"]);
    expect(r.moved).toEqual(pending);
    expect(readFileSync(join(paths.masterColoringDir, "coloring-14.jpg")).equals(jpg)).toBe(true);
    expect(readFileSync(join(paths.masterColoringDir, "coloring-14.png")).equals(png)).toBe(true);
    expect(pendingMigration(paths)).toEqual([]);
  });

  it("throws before moving anything when a copy cannot be made", async () => {
    put(paths.imagesDir, "p1.jpg", await noise(200, 200, "jpeg"));
    const before = readFileSync(join(paths.imagesDir, "p1.jpg"));
    await expect(migrateMasters(paths, { log: quiet, maxBytes: 10 })).rejects.toThrow(/p1\.jpg/);
    expect(readFileSync(join(paths.imagesDir, "p1.jpg")).equals(before)).toBe(true);
    expect(existsSync(paths.masterImagesDir) ? readdirSync(paths.masterImagesDir) : []).toEqual([]);
    expect(existsSync(paths.readerCopiesFile)).toBe(false);
  });

  it("refuses a reader copy that would replace an unmoved image picture (master exists)", async () => {
    const masterX = await noise(64, 64, "jpeg", 11);
    const pubJpg = await noise(64, 64, "jpeg", 12);
    const pubPng = await noise(64, 64, "png", 13);
    put(paths.masterImagesDir, "x.jpg", masterX);
    put(paths.imagesDir, "x.jpg", pubJpg);
    put(paths.imagesDir, "x.png", pubPng);
    await expect(migrateMasters(paths, { log: quiet })).rejects.toThrow(/x\.jpg/);
    expect(readFileSync(join(paths.masterImagesDir, "x.jpg")).equals(masterX)).toBe(true);
    expect(readFileSync(join(paths.imagesDir, "x.jpg")).equals(pubJpg)).toBe(true);
    expect(readFileSync(join(paths.imagesDir, "x.png")).equals(pubPng)).toBe(true);
    expect(existsSync(join(paths.masterImagesDir, "x.png"))).toBe(false);
  });

  it("refuses a reader copy that would replace an unmoved coloring picture (master exists)", async () => {
    const masterC = await noise(64, 64, "png", 21);
    const pubPng = await noise(64, 64, "png", 22);
    const pubJpg = await noise(64, 64, "jpeg", 23);
    put(paths.masterColoringDir, "c.png", masterC);
    put(paths.coloringDir, "c.png", pubPng);
    put(paths.coloringDir, "c.jpg", pubJpg);
    await expect(migrateMasters(paths, { log: quiet })).rejects.toThrow(/c\.png/);
    expect(readFileSync(join(paths.masterColoringDir, "c.png")).equals(masterC)).toBe(true);
    expect(readFileSync(join(paths.coloringDir, "c.png")).equals(pubPng)).toBe(true);
    expect(readFileSync(join(paths.coloringDir, "c.jpg")).equals(pubJpg)).toBe(true);
  });
});

describe("migrateMasters refuse-and-report, newest master, floor, malformed record, only", () => {
  it("moves every safe picture, then throws ONE error naming every collision", async () => {
    const safe = await noise(64, 64, "jpeg", 31);
    const pubA = await noise(64, 64, "png", 32);
    const pubB = await noise(64, 64, "png", 33);
    put(paths.masterImagesDir, "a.jpg", await noise(64, 64, "jpeg", 34));
    put(paths.imagesDir, "a.jpg", await noise(64, 64, "jpeg", 35));
    put(paths.imagesDir, "a.png", pubA);
    put(paths.masterImagesDir, "b.jpg", await noise(64, 64, "jpeg", 36));
    put(paths.imagesDir, "b.jpg", await noise(64, 64, "jpeg", 37));
    put(paths.imagesDir, "b.png", pubB);
    put(paths.imagesDir, "z.jpg", safe);
    let err: Error | undefined;
    try {
      await migrateMasters(paths, { log: quiet });
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeDefined();
    expect(err!.message).toMatch(/images\/a\.png: its reader copy a\.jpg would replace an unmoved picture/);
    expect(err!.message).toMatch(/images\/b\.png: its reader copy b\.jpg would replace an unmoved picture/);
    expect(readFileSync(join(paths.masterImagesDir, "z.jpg")).equals(safe)).toBe(true);
    expect(readFileSync(join(paths.imagesDir, "a.png")).equals(pubA)).toBe(true);
    expect(readFileSync(join(paths.imagesDir, "b.png")).equals(pubB)).toBe(true);
    expect(existsSync(join(paths.masterImagesDir, "a.png"))).toBe(false);
    expect(existsSync(join(paths.masterImagesDir, "b.png"))).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(paths.readerCopiesFile, "utf8")).files)).toEqual(["images/z.jpg"]);
  });

  it("makes the copy from the newest of a jpg and png pair, either way round", async () => {
    for (const newer of ["x.jpg", "x.png"]) {
      const other = newer === "x.jpg" ? "x.png" : "x.jpg";
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "reader-copies-"));
      paths = orderPaths(root, "t1");
      put(paths.imagesDir, newer, await noise(64, 64, "png", 41));
      put(paths.imagesDir, other, await noise(64, 64, "png", 42));
      utimesSync(join(paths.imagesDir, other), new Date(2020, 0, 1), new Date(2020, 0, 1));
      utimesSync(join(paths.imagesDir, newer), new Date(2024, 0, 1), new Date(2024, 0, 1));
      const r = await migrateMasters(paths, { log: quiet });
      expect(r.moved.sort()).toEqual(["images/x.jpg", "images/x.png"]);
      expect(JSON.parse(readFileSync(paths.readerCopiesFile, "utf8")).files["images/x.jpg"].master).toBe(newer);
    }
  });

  it("tries exactly 512 px when the 0.85 steps skip it", async () => {
    const big = await noise(600, 600, "png", 5);
    put(paths.masterImagesDir, "w.png", big);
    const full = (await sharp(big).flatten({ background: "#ffffff" }).jpeg({ quality: 40, mozjpeg: true }).toBuffer())
      .length;
    const at512 = (
      await sharp(big)
        .resize({ width: 512 })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 40, mozjpeg: true })
        .toBuffer()
    ).length;
    expect(at512).toBeLessThan(full);
    await makeReaderCopies({ paths, images: { 1: "w.png" }, coloring: {}, log: quiet, maxBytes: at512 });
    expect((await sharp(join(paths.imagesDir, "w.jpg")).metadata()).width).toBe(512);
  });

  it("validates the master name before looking for the file", async () => {
    await expect(makeReaderCopies({ paths, images: { 1: "../evil.png" }, coloring: {}, log: quiet })).rejects.toThrow(
      /invalid master file name/,
    );
  });

  it("a malformed records file: dry run lists, migrate and makeReaderCopies throw naming it", async () => {
    put(paths.imagesDir, "a.jpg", await noise(64, 64, "jpeg"));
    put(paths.masterImagesDir, "m.jpg", await noise(64, 64, "jpeg"));
    for (const bad of ["{not json", JSON.stringify({ version: 1 })]) {
      mkdirSync(paths.workDir, { recursive: true });
      writeFileSync(paths.readerCopiesFile, bad);
      expect(pendingMigration(paths)).toEqual(["images/a.jpg"]);
      await expect(migrateMasters(paths, { log: quiet })).rejects.toThrow(/reader-copies\.json.*fix or delete/);
      await expect(makeReaderCopies({ paths, images: { 1: "m.jpg" }, coloring: {}, log: quiet })).rejects.toThrow(
        /reader-copies\.json.*fix or delete/,
      );
      expect(existsSync(join(paths.imagesDir, "a.jpg"))).toBe(true);
    }
  });

  it("only limits what is listed and moved", async () => {
    put(paths.imagesDir, "a.jpg", await noise(64, 64, "jpeg", 1));
    put(paths.imagesDir, "b.jpg", await noise(64, 64, "jpeg", 2));
    put(paths.coloringDir, "a.png", await noise(64, 64, "png", 3));
    const only = new Set(["images/b.jpg"]);
    expect(pendingMigration(paths, { only })).toEqual(["images/b.jpg"]);
    expect(pendingMigration(paths, { only: null })).toHaveLength(3);
    const r = await migrateMasters(paths, { only, log: quiet });
    expect(r.moved).toEqual(["images/b.jpg"]);
    expect(existsSync(join(paths.masterImagesDir, "b.jpg"))).toBe(true);
    expect(existsSync(join(paths.masterImagesDir, "a.jpg"))).toBe(false);
    expect(existsSync(join(paths.masterColoringDir, "a.png"))).toBe(false);
    expect(pendingMigration(paths)).toEqual(["images/a.jpg", "coloring/a.png"]);
  });
});

describe("makeReaderCopies", () => {
  it("writes copies within budget in the expected formats; a png page master gives a .jpg", async () => {
    put(paths.masterImagesDir, "p1.png", await noise(1024, 1536, "png"));
    put(paths.masterImagesDir, "p2.jpg", await noise(100, 100, "jpeg"));
    put(paths.masterColoringDir, "p1.png", await noise(1024, 1536, "png"));
    const r = await makeReaderCopies({
      paths,
      images: { 1: "p1.png", 2: "p2.jpg" },
      coloring: { 1: "p1.png" },
      log: quiet,
    });
    expect(r).toEqual({ images: { 1: "p1.jpg", 2: "p2.jpg" }, coloring: { 1: "p1.png" } });
    for (const f of [
      join(paths.imagesDir, "p1.jpg"),
      join(paths.imagesDir, "p2.jpg"),
      join(paths.coloringDir, "p1.png"),
    ]) {
      expect(statSync(f).size).toBeLessThanOrEqual(409600);
    }
    expect((await sharp(join(paths.imagesDir, "p1.jpg")).metadata()).format).toBe("jpeg");
    expect((await sharp(join(paths.coloringDir, "p1.png")).metadata()).format).toBe("png");
    expect((await sharp(join(paths.imagesDir, "p2.jpg")).metadata()).width).toBe(100);
  }, 120000);

  it("reuses an unchanged copy without writing, and re-makes it when the master changes", async () => {
    put(paths.masterImagesDir, "p1.jpg", await noise(300, 300, "jpeg", 1));
    const args = { paths, images: { 1: "p1.jpg" }, coloring: {}, log: quiet };
    await makeReaderCopies(args);
    const copy = join(paths.imagesDir, "p1.jpg");
    const old = new Date(2020, 0, 1);
    utimesSync(copy, old, old);
    utimesSync(paths.readerCopiesFile, old, old);
    await makeReaderCopies(args);
    expect(statSync(copy).mtimeMs).toBe(old.getTime());
    expect(statSync(paths.readerCopiesFile).mtimeMs).toBe(old.getTime());
    const first = readFileSync(copy);
    put(paths.masterImagesDir, "p1.jpg", await noise(300, 300, "jpeg", 2));
    await makeReaderCopies(args);
    expect(readFileSync(copy).equals(first)).toBe(false);
    expect(statSync(copy).mtimeMs).toBeGreaterThan(old.getTime());
  });

  it("throws naming the page and file for a missing master", async () => {
    await expect(makeReaderCopies({ paths, images: { 3: "gone.png" }, coloring: {}, log: quiet })).rejects.toThrow(
      /page 3.*gone\.png/,
    );
  });

  it("throws and writes nothing when no encoding fits the budget", async () => {
    put(paths.masterImagesDir, "p1.jpg", await noise(600, 600, "jpeg"));
    await expect(
      makeReaderCopies({ paths, images: { 1: "p1.jpg" }, coloring: {}, log: quiet, maxBytes: 100 }),
    ).rejects.toThrow(/p1\.jpg.*smallest \d+ bytes/);
    expect(existsSync(paths.imagesDir) ? readdirSync(paths.imagesDir) : []).toEqual([]);
    expect(existsSync(paths.readerCopiesFile)).toBe(false);
  }, 60000);
});
