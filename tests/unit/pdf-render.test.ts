import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const bp = (await import("../../scripts/pdf/book-pdf.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const render = (await import("../../scripts/pdf/render.mjs")) as Record<string, any>;
const { buildBookPdf, makePictureResolver, printPixelSize, JPEG_QUALITY, COLORING_COLOURS, MAX_PDF_BYTES, TARGET_PPI } =
  bp;
const { fontFaceCss } = render;

const CHECK = join(process.cwd(), "scripts/pdf/check-pdf.mjs");
const T = 120_000;
let chromiumOk = false;
let skipReason = "";
const popplerOk = spawnSync("pdfinfo", ["-v"]).error === undefined;
const tmp: string[] = [];
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "pdf-render-"));
  tmp.push(d);
  return d;
};

beforeAll(async () => {
  try {
    const b = await chromium.launch();
    await b.close();
    chromiumOk = true;
  } catch (e: any) {
    skipReason = `Chromium cannot launch: ${e.message}`;
  }
});
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

async function pic(file: string, w: number, h: number, format: "jpeg" | "png") {
  const img = sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 120, b: 60 } } });
  mkdirSync(join(file, ".."), { recursive: true });
  await (format === "jpeg" ? img.jpeg() : img.png()).toFile(file);
}

function fixtureBook(extra: any = {}) {
  const page = (n: number, text: string[]) => ({
    number: n,
    title: `Title ${n}`,
    text,
    questions: n === 2 ? ["Why?"] : [],
    references: [],
    image: { file: `images/p0${n}.jpg`, alt: "alt" },
    ...(n ? { coloring: { file: `coloring/p0${n}.png` } } : {}),
  });
  return {
    title: "Fixture Book",
    subtitle: "A test",
    version: "1.0.0",
    publisher: { name: "pub", url: "https://example.com" },
    showPageTitles: true,
    glossary: [{ term: "Kislev", definition: "A month." }],
    pages: [page(0, []), page(1, ["Hello world."]), page(2, ["Second page."])],
    ...extra,
  };
}

async function makeRoot(book: any, orderId: string | null = null) {
  const root = mk();
  const pub = join(root, "public");
  for (const n of [0, 1, 2]) {
    await pic(join(pub, "images", `p0${n}.jpg`), 400, 600, "jpeg");
    await pic(join(pub, "coloring", `p0${n}.png`), 400, 600, "png");
  }
  mkdirSync(join(pub, "book"), { recursive: true });
  writeFileSync(join(pub, "book", "book.json"), JSON.stringify(book));
  if (orderId) {
    mkdirSync(join(pub, "orders", orderId), { recursive: true });
    writeFileSync(join(pub, "orders", orderId, "book.json"), JSON.stringify(book));
  }
  return root;
}

const runCheck = (file: string, env: NodeJS.ProcessEnv = process.env) =>
  spawnSync(process.execPath, [CHECK, file], { encoding: "utf8", env });

describe("buildBookPdf", () => {
  it(
    "renders a small fixture book to a PDF that check-pdf accepts",
    async (ctx) => {
      if (!chromiumOk) return ctx.skip(skipReason || "poppler not installed");
      const root = await makeRoot(fixtureBook());
      const r = await buildBookPdf({ repoRoot: root, log: () => {} });
      expect(r.pages).toBe(12);
      expect(readFileSync(r.file).subarray(0, 4).toString()).toBe("%PDF");
      expect(r.file).toBe(join(root, "pdf", "foundation.pdf"));
      if (popplerOk) {
        const c = runCheck(r.file);
        expect(c.stdout).toContain("fonts: OK");
        expect(c.status).toBe(0);
      }
    },
    T,
  );

  it(
    "throws naming the page when a text page overflows even at 12 pt",
    async (ctx) => {
      if (!chromiumOk) return ctx.skip(skipReason || "poppler not installed");
      const long = Array.from({ length: 60 }, () =>
        "Many words fill this paragraph until it cannot fit on one page at all. ".repeat(4),
      );
      const book = fixtureBook();
      book.pages[1].text = long;
      const root = await makeRoot(book);
      await expect(buildBookPdf({ repoRoot: root, log: () => {} })).rejects.toThrow(/text page 1.*overflows/);
    },
    T,
  );

  it("rejects an invalid order id and a missing order book", async () => {
    const root = mk();
    await expect(buildBookPdf({ repoRoot: root, orderId: "../x", log: () => {} })).rejects.toThrow(/invalid order id/);
    await expect(buildBookPdf({ repoRoot: root, orderId: "nope", log: () => {} })).rejects.toThrow(
      /order book not found/,
    );
  });

  it(
    "prints the reader copy and warns when an order picture has no master record",
    async (ctx) => {
      if (!chromiumOk) return ctx.skip(skipReason || "poppler not installed");
      const book: any = fixtureBook();
      for (const p of book.pages) {
        p.image.file = `orders/o1/images/p0${p.number}.jpg`;
        if (p.coloring) p.coloring.file = `orders/o1/coloring/p0${p.number}.png`;
      }
      const root = await makeRoot(book, "o1");
      for (const n of [0, 1, 2]) {
        await pic(join(root, "public/orders/o1/images", `p0${n}.jpg`), 400, 600, "jpeg");
        await pic(join(root, "public/orders/o1/coloring", `p0${n}.png`), 400, 600, "png");
      }
      const r = await buildBookPdf({ repoRoot: root, orderId: "o1", log: () => {}, printDir: join(root, "print") });
      expect(r.warnings).toContain("page 1: no full-size master; the reader copy is printed");
      expect(r.file).toBe(join(root, "orders-work", "o1", "book.pdf"));
    },
    T,
  );
});

describe("makePictureResolver", () => {
  it("prefers the recorded master and warns when there is none", async () => {
    const root = mk();
    const work = join(root, "orders-work", "o1");
    await pic(join(work, "images", "p01-master.png"), 800, 1200, "png");
    await pic(join(root, "public/orders/o1/images", "p01.jpg"), 100, 150, "jpeg");
    await pic(join(root, "public/orders/o1/images", "p02.jpg"), 100, 150, "jpeg");
    mkdirSync(work, { recursive: true });
    writeFileSync(
      join(work, "reader-copies.json"),
      JSON.stringify({ version: 1, files: { "images/p01.jpg": { master: "p01-master.png" } } }),
    );
    const resolve = makePictureResolver({ repoRoot: root, orderId: "o1" });
    expect(resolve("orders/o1/images/p01.jpg", "image", 1)).toEqual({
      path: join(work, "images", "p01-master.png"),
      warning: null,
    });
    const r2 = resolve("orders/o1/images/p02.jpg", "image", 2);
    expect(r2.path).toBe(join(root, "public/orders/o1/images/p02.jpg"));
    expect(r2.warning).toBe("page 2: no full-size master; the reader copy is printed");
    expect(() => resolve("orders/o1/images/zz.jpg", "image", 3)).toThrow(/page 3.*zz\.jpg/);
    expect(() => resolve("images/../x.jpg", "image", 4)).toThrow(/page 4/);
  });
});

describe("check-pdf", () => {
  async function chromePdf(html: string, opts: any = {}) {
    const b = await chromium.launch();
    try {
      const p = await b.newPage();
      // a file: page, so the Literata font files (file: URLs) load; about:blank would fall back to a system font
      const f = join(mk(), "fixture.html");
      writeFileSync(f, html);
      await p.goto(pathToFileURL(f).href);
      await p.evaluate(() => document.fonts.ready);
      return await p.pdf({ printBackground: true, ...opts });
    } finally {
      await b.close();
    }
  }
  const sq = { width: "8.75in", height: "8.75in", margin: { top: "0", bottom: "0", left: "0", right: "0" } };
  const pages = (n: number, inner = "<p>Literata text</p>") =>
    `<style>${fontFaceCss()} body{font-family:Literata;margin:0} .p{width:8.75in;height:8.75in;break-after:page} .p:last-child{break-after:auto} p{margin:0} @page{size:8.75in 8.75in;margin:0}</style>` +
    Array.from({ length: n }, () => `<div class="p">${inner}</div>`).join("");
  const write = (buf: Buffer) => {
    const f = join(mk(), "x.pdf");
    writeFileSync(f, buf);
    return f;
  };

  /** The check that failed is the only one that failed. */
  const expectOnly = (out: string, check: string) => {
    const failed = out
      .split("\n")
      .filter((l) => l.includes(": PROBLEM"))
      .map((l) => l.split(":")[0]);
    expect(failed).toEqual([check]);
  };

  it(
    "fails a Letter-size PDF on the page size check",
    async (ctx) => {
      if (!chromiumOk || !popplerOk) return ctx.skip(skipReason || "poppler not installed");
      const f = write(await chromePdf(pages(4), { format: "Letter" }));
      const c = runCheck(f);
      expect(c.status).toBe(1);
      expect(c.stdout).toMatch(/page size: PROBLEM/);
      expectOnly(c.stdout, "page size");
    },
    T,
  );

  it(
    "fails a PDF whose page count is not a multiple of 4",
    async (ctx) => {
      if (!chromiumOk || !popplerOk) return ctx.skip(skipReason || "poppler not installed");
      const c = runCheck(write(await chromePdf(pages(3), sq)));
      expect(c.status).toBe(1);
      expect(c.stdout).toMatch(/page count: PROBLEM/);
      expectOnly(c.stdout, "page count");
    },
    T,
  );

  it(
    "fails a PDF that uses a system font",
    async (ctx) => {
      if (!chromiumOk || !popplerOk) return ctx.skip(skipReason || "poppler not installed");
      const html =
        `<style>body{font-family:sans-serif;margin:0} .p{width:8.75in;height:8.75in;break-after:page} .p:last-child{break-after:auto} p{margin:0} @page{size:8.75in 8.75in;margin:0}</style>` +
        Array.from({ length: 4 }, () => `<div class="p"><p>System text</p></div>`).join("");
      const c = runCheck(write(await chromePdf(html, sq)));
      expect(c.status).toBe(1);
      expect(c.stdout).toMatch(/fonts: PROBLEM.*not a Literata/);
      expectOnly(c.stdout, "fonts");
    },
    T,
  );

  it(
    "fails a PDF with an unscaled small image",
    async (ctx) => {
      if (!chromiumOk || !popplerOk) return ctx.skip(skipReason || "poppler not installed");
      const png = (
        await sharp({ create: { width: 100, height: 100, channels: 3, background: "#c80" } })
          .png()
          .toBuffer()
      ).toString("base64");
      const c = runCheck(
        write(
          await chromePdf(
            pages(4, `<p>Literata text</p><img src="data:image/png;base64,${png}" style="width:3in;height:3in">`),
            sq,
          ),
        ),
      );
      expect(c.status).toBe(1);
      expect(c.stdout).toMatch(/image resolution: PROBLEM/);
      expectOnly(c.stdout, "image resolution");
    },
    T,
  );

  it("exits 2 naming the tool when poppler is missing", async () => {
    const empty = mk();
    const f = join(empty, "x.pdf");
    writeFileSync(f, "%PDF-1.4");
    const c = runCheck(f, { ...process.env, PATH: empty });
    expect(c.status).toBe(2);
    expect(c.stdout).toMatch(/pdfinfo is missing/);
  });
});

describe("book-pdf CLI", () => {
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [join(process.cwd(), "scripts/pdf/book-pdf.mjs"), ...args], { encoding: "utf8" });
  it("prints usage for --help (0) and fails usage errors with 2", () => {
    const h = cli("--help");
    expect(h.status).toBe(0);
    expect(h.stdout).toContain("Usage:");
    for (const bad of [["--order", "../x"], ["--bogus"], ["--out"]]) {
      const r = cli(...bad);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Usage:");
    }
  });
});

describe("PDF size and picture settings (B18, B15)", () => {
  it("prints page pictures as mozjpeg quality 85 and coloring pages as 16-level grayscale PNG, at 300 ppi, under 40 MB", () => {
    expect(JPEG_QUALITY).toBe(85);
    expect(COLORING_COLOURS).toBe(16);
    expect(TARGET_PPI).toBe(300);
    expect(MAX_PDF_BYTES).toBe(41943040);
  });

  it("keeps the source aspect ratio within 1 px and 300 ppi on both axes (no fill distortion)", () => {
    for (const [w, h] of [
      [300, 700],
      [400, 600],
      [1024, 1024],
      [1536, 1024],
      [123, 457],
    ] as [number, number][]) {
      const box = 7.5;
      const scale = Math.min(box / w, box / h);
      const widthIn = w * scale;
      const heightIn = h * scale;
      const { pxW, pxH } = printPixelSize(w, h, widthIn, heightIn);
      expect(Math.abs(pxH - (pxW * h) / w)).toBeLessThanOrEqual(1);
      expect(pxW / widthIn).toBeGreaterThanOrEqual(300);
      expect(pxH / heightIn).toBeGreaterThanOrEqual(300);
    }
  });

  it(
    "writes cached pictures with the source aspect ratio, a JPEG for pictures and a 16-colour palette PNG for coloring",
    async () => {
      const root = await makeRoot(fixtureBook());
      await pic(join(root, "public/images/p01.jpg"), 300, 700, "jpeg");
      await pic(join(root, "public/coloring/p01.png"), 300, 700, "png");
      const dir = join(root, "print");
      await buildBookPdf({ repoRoot: root, log: () => {}, printDir: dir });
      const names = readdirSync(join(dir, "pictures"));
      const jpgs = names.filter((n) => n.endsWith(".jpg"));
      const pngs = names.filter((n) => n.endsWith(".png"));
      expect(jpgs.length).toBeGreaterThan(0);
      expect(pngs.length).toBeGreaterThan(0);
      for (const n of names) {
        const m = await sharp(join(dir, "pictures", n)).metadata();
        if (n.endsWith(".png")) {
          expect(m.isPalette).toBe(true);
          const raw = await sharp(join(dir, "pictures", n))
            .raw()
            .toBuffer();
          expect(new Set(raw).size).toBeLessThanOrEqual(16);
        } else {
          expect(m.format).toBe("jpeg");
        }
      }
      const tall = await Promise.all(
        names.map(async (n) => ({ n, m: await sharp(join(dir, "pictures", n)).metadata() })),
      );
      const t = tall.find((x) => x.m.width! < 1000 && x.m.height! > 2000);
      expect(t).toBeTruthy();
      expect(Math.abs(t!.m.height! - (t!.m.width! * 700) / 300)).toBeLessThanOrEqual(1);
    },
    T,
  );
});

describe("print cache (B17)", () => {
  it(
    "deletes cached pictures the PDF did not use, keeps the used ones",
    async () => {
      const root = await makeRoot(fixtureBook());
      const dir = join(root, "print");
      await buildBookPdf({ repoRoot: root, log: () => {}, printDir: dir });
      const used = readdirSync(join(dir, "pictures"));
      expect(used.length).toBeGreaterThan(0);
      writeFileSync(join(dir, "pictures", "0123456789abcdef-1x1.jpg"), "x");
      writeFileSync(join(dir, "pictures", "0123456789abcdef-1x1.png.tmp-1"), "x");
      await buildBookPdf({ repoRoot: root, log: () => {}, printDir: dir });
      expect(readdirSync(join(dir, "pictures")).sort()).toEqual(used.sort());
      expect(existsSync(join(dir, "pictures", "0123456789abcdef-1x1.jpg"))).toBe(false);
    },
    T,
  );
});

describe("print cache cleanup only touches its own files", () => {
  it(
    "keeps a foreign file and a subfolder in the pictures folder, removes a stale cache-named file",
    async () => {
      const root = await makeRoot(fixtureBook());
      const dir = join(root, "print");
      await buildBookPdf({ repoRoot: root, log: () => {}, printDir: dir });
      const pics = join(dir, "pictures");
      writeFileSync(join(pics, "notes.txt"), "keep me");
      writeFileSync(join(pics, "photo-1024x768.jpg"), "keep me");
      mkdirSync(join(pics, "sub"));
      writeFileSync(join(pics, "sub", "inner.jpg"), "keep me too");
      writeFileSync(join(pics, "0123456789abcdef-10x10.jpg"), "stale");
      await buildBookPdf({ repoRoot: root, log: () => {}, printDir: dir });
      expect(existsSync(join(pics, "notes.txt"))).toBe(true);
      expect(existsSync(join(pics, "photo-1024x768.jpg"))).toBe(true);
      expect(existsSync(join(pics, "sub", "inner.jpg"))).toBe(true);
      expect(existsSync(join(pics, "0123456789abcdef-10x10.jpg"))).toBe(false);
    },
    T,
  );
});

describe("cover overflow (B6)", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `Word${i}`).join(" ");
  // a long title line on the cover; the dedication replaces the title page, which would overflow first
  const coverBook = (line: string) => {
    const b: any = fixtureBook();
    b.personalization = { titleLine: line, dedication: "For you" };
    return b;
  };

  it(
    "leaves the cover picture alone when the cover text is short, and shrinks it in 0.25 in steps (last step 3.5 in) when it is long",
    async () => {
      const heights: Record<number, number> = {};
      for (const n of [4, 54, 58, 70]) {
        const root = await makeRoot(coverBook(words(n)));
        heights[n] = (await buildBookPdf({ repoRoot: root, log: () => {} })).coverPictureHeightIn;
      }
      expect(heights[4]).toBe(4.3);
      expect(heights[54]).toBeCloseTo(4.05, 4);
      expect(heights[58]).toBeCloseTo(3.8, 4);
      expect(heights[70]).toBe(3.5);
    },
    4 * T,
  );

  it(
    "throws naming the cover when it cannot fit even with the picture at 3.5 in",
    async () => {
      const root = await makeRoot(coverBook(words(120)));
      await expect(buildBookPdf({ repoRoot: root, log: () => {} })).rejects.toThrow(/cover page.*overflows/);
    },
    T,
  );
});

describe("makePictureResolver masters in art/ (B4 consumer)", () => {
  async function artRoot() {
    const root = mk();
    await pic(join(root, "art/images", "p00.jpg"), 1600, 1600, "jpeg");
    await pic(join(root, "art/coloring", "p01.png"), 1600, 1600, "png");
    await pic(join(root, "public/images", "p00.jpg"), 100, 100, "jpeg");
    await pic(join(root, "public/images", "p02.jpg"), 100, 100, "jpeg");
    await pic(join(root, "public/coloring", "p01.png"), 100, 100, "png");
    writeFileSync(
      join(root, "art/reader-copies.json"),
      JSON.stringify({
        version: 1,
        files: {
          "images/p00.jpg": { master: "p00.jpg" },
          "coloring/p01.png": { master: "p01.png" },
        },
      }),
    );
    return root;
  }

  it("resolves a foundation picture to its art/ master when recorded, else the public file with a warning", async () => {
    const root = await artRoot();
    const resolve = makePictureResolver({ repoRoot: root });
    expect(resolve("images/p00.jpg", "image", 0)).toEqual({ path: join(root, "art/images/p00.jpg"), warning: null });
    expect(resolve("coloring/p01.png", "coloring", 1)).toEqual({
      path: join(root, "art/coloring/p01.png"),
      warning: null,
    });
    const r = resolve("images/p02.jpg", "image", 2);
    expect(r.path).toBe(join(root, "public/images/p02.jpg"));
    expect(r.warning).toBe("page 2: no full-size master; the reader copy is printed");
  });

  it("resolves the foundation pages of an order book to art/ too", async () => {
    const root = await artRoot();
    const resolve = makePictureResolver({ repoRoot: root, orderId: "o1" });
    expect(resolve("images/p00.jpg", "image", 0).path).toBe(join(root, "art/images/p00.jpg"));
    expect(resolve("images/p02.jpg", "image", 2).warning).toMatch(/no full-size master/);
  });

  it("resolves the real repository's cover to art/images", () => {
    const resolve = makePictureResolver({ repoRoot: process.cwd() });
    expect(resolve("images/p00.jpg", "image", 0).path).toBe(join(process.cwd(), "art/images/p00.jpg"));
  });
});
