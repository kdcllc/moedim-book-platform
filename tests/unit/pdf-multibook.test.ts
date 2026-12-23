import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Rendering is stubbed (no browser): the stub records where the PDF would go.
const rendered = vi.hoisted(() => ({ outFiles: [] as string[] }));
vi.mock("../../scripts/pdf/render.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  renderPdf: async ({ pages, outFile }: { pages: unknown[]; outFile: string }) => {
    rendered.outFiles.push(outFile);
    return { file: outFile, bytes: 10, pages: pages.length, coverPictureHeightIn: 4 };
  },
}));

// @ts-expect-error plain .mjs script, no type declarations
const { buildBookPdf } = (await import("../../scripts/pdf/book-pdf.mjs")) as {
  buildBookPdf: (o: Record<string, unknown>) => Promise<{ pages: number; warnings: string[] }>;
};

const SCRIPT = resolve(__dirname, "..", "..", "scripts", "pdf", "book-pdf.mjs");
let root: string;

async function realPictures(dir: string) {
  for (const [sub, name, png] of [
    ["images", "p00.jpg", false],
    ["images", "p01.jpg", false],
    ["coloring", "p01.png", true],
  ] as const) {
    mkdirSync(join(dir, sub), { recursive: true });
    const img = sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 120, b: 60 } } });
    await (png ? img.png() : img.jpeg()).toFile(join(dir, sub, name));
  }
}

beforeEach(async () => {
  rendered.outFiles = [];
  root = mkdtempSync(join(tmpdir(), "pdf-multibook-"));
  cpSync(join(__dirname, "..", "fixtures", "books", "sample"), join(root, "public", "books", "sample"), {
    recursive: true,
  });
  await realPictures(join(root, "public", "books", "sample"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("book-pdf --book", () => {
  it("builds the sample book from its own folder to pdf/sample.pdf", async () => {
    const r = await buildBookPdf({ repoRoot: root, bookId: "sample", log: () => {}, printDir: join(root, "print") });
    expect(r.pages).toBeGreaterThan(0);
    expect(rendered.outFiles).toEqual([join(root, "pdf", "sample.pdf")]);
  });

  it("an unknown book fails as not found", async () => {
    await expect(buildBookPdf({ repoRoot: root, bookId: "nope", log: () => {} })).rejects.toThrow(/book not found/);
  });

  it("a bad book id is refused", async () => {
    await expect(buildBookPdf({ repoRoot: root, bookId: "../x", log: () => {} })).rejects.toThrow(/bad book id/);
  });

  it("an order resolves masters from its base book", async () => {
    const book = JSON.parse(
      JSON.stringify(JSON.parse(readFileSync(join(root, "public", "books", "sample", "book.json"), "utf8"))),
    );
    book.personalization = {
      orderId: "o1",
      baseBook: "sample",
      foundationVersion: "1.0.0",
      createdAt: "t",
      people: [],
      pages: [],
    };
    mkdirSync(join(root, "public", "orders", "o1"), { recursive: true });
    writeFileSync(join(root, "public", "orders", "o1", "book.json"), JSON.stringify(book));
    const r = await buildBookPdf({ repoRoot: root, orderId: "o1", log: () => {}, printDir: join(root, "print") });
    expect(r.pages).toBeGreaterThan(0);
    expect(r.warnings.length).toBeGreaterThan(0); // no masters yet: reader copies print
    // a full-size master in the sample book's own art folder is found through the order's baseBook
    await realPictures(join(root, "art", "books", "sample"));
    const files: Record<string, { master: string }> = {};
    for (const k of ["images/p00.jpg", "images/p01.jpg", "coloring/p01.png"])
      files[k] = { master: k.slice(k.indexOf("/") + 1) };
    writeFileSync(join(root, "art", "books", "sample", "reader-copies.json"), JSON.stringify({ files }));
    const r2 = await buildBookPdf({ repoRoot: root, orderId: "o1", log: () => {}, printDir: join(root, "print") });
    expect(r2.warnings).toEqual([]);
    expect(rendered.outFiles.at(-1)).toBe(join(root, "orders-work", "o1", "book.pdf"));
  });

  it("a root with no Hanukkah builds an order PDF from the base's pictures and the order's own", async () => {
    expect(existsSync(join(root, "public", "book"))).toBe(false);
    const book = JSON.parse(readFileSync(join(root, "public", "books", "sample", "book.json"), "utf8"));
    book.pages[1].image.file = "orders/o2/images/p01.jpg"; // a personalized page: the order's own reader copy
    book.personalization = {
      orderId: "o2",
      baseBook: "sample",
      foundationVersion: "1.0.0",
      createdAt: "t",
      people: [],
      pages: [{ number: 1, members: [] }],
    };
    mkdirSync(join(root, "public", "orders", "o2"), { recursive: true });
    writeFileSync(join(root, "public", "orders", "o2", "book.json"), JSON.stringify(book));
    await realPictures(join(root, "public", "orders", "o2"));
    const r = await buildBookPdf({ repoRoot: root, orderId: "o2", log: () => {}, printDir: join(root, "print") });
    expect(r.pages).toBeGreaterThan(0);
    expect(rendered.outFiles.at(-1)).toBe(join(root, "orders-work", "o2", "book.pdf"));
  });

  it("--book with --order is an error (API and command line)", async () => {
    await expect(buildBookPdf({ repoRoot: root, bookId: "sample", orderId: "o1", log: () => {} })).rejects.toThrow(
      /cannot be used together/,
    );
    const r = spawnSync(process.execPath, [SCRIPT, "--book", "sample", "--order", "o1"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/cannot be used together/);
  });

  it("--help lists --book", () => {
    const r = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--book <id>");
  });
});
