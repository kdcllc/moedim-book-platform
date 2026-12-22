import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/check-lampstand.mjs")) as Record<string, any>;
const { parseArgs, planFiles, checkLampstands } = mod;

const SCRIPT = join(__dirname, "..", "..", "scripts", "check-lampstand.mjs");

// A synthetic book: page 3 names the lampstand, page 4 is a hanukkiyah (nine lights), page 5 names it with no coloring page.
const BOOK = {
  pages: [
    {
      number: 3,
      image: { prompt: "The golden lampstand glows.", file: "images/p03.jpg" },
      coloring: { file: "coloring/c03.jpg" },
    },
    {
      number: 4,
      image: { prompt: "A Hanukkah menorah with nine lights.", file: "images/p04.jpg" },
      coloring: { file: "coloring/c04.jpg" },
    },
    { number: 5, image: { prompt: "A seven-branched lampstand in the Temple.", file: "images/p05.jpg" } },
  ],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "check-lamp-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const lamp = (branches: number | null, present = true) => ({ present, branches });
function stubs(answers: Record<string, any[]>, opts: { missing?: string[]; redrawOk?: boolean } = {}) {
  const calls: any[] = [],
    redraws: [string, string][] = [];
  const queue = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, [...v]]));
  const deps = {
    readFile: (p: string) => {
      if (opts.missing?.some((m) => p.endsWith(m))) throw Object.assign(new Error("nope"), { code: "ENOENT" });
      return Buffer.from(p); // the "image" is its path, so the fake claude knows what it is shown
    },
    claude: async (buf: Buffer, mime: string, info: { page: number; kind: string }) => {
      calls.push({ path: String(buf), mime, ...info });
      const q = queue[`${info.page}:${info.kind}`];
      if (!q) throw new Error(`unexpected check ${info.page}:${info.kind}`);
      return q.length > 1 ? q.shift() : q[0];
    },
    redraw: (page: number, kind: string) => {
      redraws.push([String(page), kind]);
      return opts.redrawOk ?? true;
    },
  };
  return { deps, calls, redraws };
}

describe("parseArgs", () => {
  it("defaults check everything and redraw once", () => {
    expect(parseArgs([]).opts).toEqual({
      dryRun: false,
      pages: null,
      only: "all",
      redo: true,
      book: "public/book/book.json",
      help: false,
    });
  });
  it("reads every flag, including page 0", () => {
    const { opts } = parseArgs([
      "--dry-run",
      "--pages",
      "0,3,7",
      "--only",
      "coloring",
      "--no-redo",
      "--book",
      "x/book.json",
    ]);
    expect(opts).toMatchObject({ dryRun: true, pages: [0, 3, 7], only: "coloring", redo: false, book: "x/book.json" });
    expect(parseArgs(["-h"]).opts.help).toBe(true);
  });
  it("rejects bad input with an error instead of guessing", () => {
    expect(parseArgs(["--pages", "a,b"]).error).toMatch(/--pages/);
    expect(parseArgs(["--pages", "-1"]).error).toMatch(/--pages/);
    expect(parseArgs(["--pages"]).error).toMatch(/--pages/);
    expect(parseArgs(["--only", "x"]).error).toMatch(/--only/);
    expect(parseArgs(["--book"]).error).toMatch(/--book/);
    expect(parseArgs(["--bogus"]).error).toMatch(/unknown option: --bogus/);
  });
});

describe("planFiles", () => {
  it("lists the pictures and coloring pages of lampstand pages only", () => {
    expect(planFiles(BOOK)).toEqual([
      { page: 3, kind: "picture", file: "images/p03.jpg" },
      { page: 3, kind: "coloring", file: "coloring/c03.jpg" },
      { page: 5, kind: "picture", file: "images/p05.jpg" },
    ]);
  });
  it("narrows by page numbers and by kind", () => {
    expect(planFiles(BOOK, { pages: [5] })).toHaveLength(1);
    expect(planFiles(BOOK, { only: "coloring" }).map((f: any) => f.kind)).toEqual(["coloring"]);
    expect(planFiles(BOOK, { only: "pictures", pages: [3] })).toEqual([
      { page: 3, kind: "picture", file: "images/p03.jpg" },
    ]);
    expect(planFiles({})).toEqual([]);
  });
});

describe("checkLampstands", () => {
  it("a correct count passes with no redraw", async () => {
    const s = stubs({ "3:picture": [lamp(7)], "3:coloring": [lamp(7)], "5:picture": [lamp(7)] });
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(out.failed).toBe(0);
    expect(out.results.map((r: any) => r.status)).toEqual(["ok", "ok", "ok"]);
    expect(s.redraws).toEqual([]);
    expect(s.calls[0]).toMatchObject({ path: join("art", "images/p03.jpg"), mime: "image/jpeg" });
  });

  it("a wrong count is redrawn once and checked again: nine then seven ends ok", async () => {
    const s = stubs({ "3:picture": [lamp(9), lamp(7)], "3:coloring": [lamp(7)], "5:picture": [lamp(7)] });
    const lines: string[] = [];
    const out = await checkLampstands({ book: BOOK, deps: s.deps, log: (l: string) => lines.push(l) });
    expect(s.redraws).toEqual([["3", "picture"]]);
    expect(out.failed).toBe(0);
    expect(out.results[0]).toMatchObject({ status: "ok" });
    expect(lines[0]).toBe("page 3 picture: 9 branches → redrawn → ok (7)");
  });

  it("still wrong after the one redraw is reported for a person and counted as failed (the CLI exits 1 on any failed)", async () => {
    const s = stubs({ "3:picture": [lamp(9)], "3:coloring": [lamp(7)], "5:picture": [lamp(7)] });
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(s.redraws).toEqual([["3", "picture"]]); // once, never twice
    expect(s.calls.filter((c: any) => c.page === 3 && c.kind === "picture")).toHaveLength(2);
    expect(out.failed).toBe(1);
    expect(out.results[0]).toMatchObject({ status: "still-wrong" });
    expect(out.results[0].line).toMatch(/9 branches → redrawn → 9 branches → still wrong — a person looks/);
  });

  it("--no-redo never redraws and a wrong count fails", async () => {
    const s = stubs({ "3:picture": [lamp(5)], "3:coloring": [lamp(7)], "5:picture": [lamp(7)] });
    const out = await checkLampstands({ book: BOOK, deps: s.deps, redo: false });
    expect(s.redraws).toEqual([]);
    expect(out.failed).toBe(1);
    expect(out.results[0].line).toMatch(/5 branches → still wrong/);
  });

  it("a failed redraw is reported without a second look", async () => {
    const s = stubs({ "3:picture": [lamp(9)], "3:coloring": [lamp(7)], "5:picture": [lamp(7)] }, { redrawOk: false });
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(out.failed).toBe(1);
    expect(out.results[0].line).toMatch(/redraw failed — a person looks/);
    expect(s.calls.filter((c: any) => c.page === 3 && c.kind === "picture")).toHaveLength(1);
  });

  it("a missing file is reported as missing, skipped, and neither checked nor redrawn nor failed", async () => {
    const s = stubs({ "3:coloring": [lamp(7)], "5:picture": [lamp(7)] }, { missing: ["images/p03.jpg"] });
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(out.results[0]).toMatchObject({ page: 3, kind: "picture", status: "missing" });
    expect(out.results[0].line).toMatch(/missing \(images\/p03\.jpg not in art\/; nothing to check\)/);
    expect(out.failed).toBe(0);
    expect(s.redraws).toEqual([]);
    expect(s.calls.some((c: any) => c.kind === "picture" && c.page === 3)).toBe(false);
  });

  it("a coloring page of a picture that showed no lampstand does not need one; a picture without one on a lampstand page fails", async () => {
    const s = stubs(
      { "3:picture": [lamp(null, false)], "3:coloring": [lamp(null, false)], "5:picture": [lamp(7)] },
      { redrawOk: false },
    );
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(out.results[0]).toMatchObject({ status: "still-wrong" }); // the scene names a lampstand and the picture has none
    expect(out.results[1]).toMatchObject({ status: "ok" }); // coloring follows the picture that showed none
  });

  it("an error from the check is reported for a person, not thrown", async () => {
    const s = stubs({ "3:coloring": [lamp(7)], "5:picture": [lamp(7)] }); // 3:picture has no answer: the stub throws
    const out = await checkLampstands({ book: BOOK, deps: s.deps });
    expect(out.results[0]).toMatchObject({ status: "error" });
    expect(out.failed).toBe(1);
  });
});

describe("the command line", () => {
  const run = (args: string[], cwd = dir) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir, ANTHROPIC_FOUNDRY_API_KEY: "", AZURE_IMAGE_API_KEY: "" },
    });
  const tree = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory()
          ? tree(join(d, e.name)).map((f) => `${e.name}/${f}`)
          : [`${e.name}:${statSync(join(d, e.name)).size}`],
      )
      .sort();

  it("--help lists every flag and exits 0", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    for (const flag of ["--dry-run", "--pages", "--only", "--no-redo", "--book"]) expect(r.stdout).toContain(flag);
  });

  it("--dry-run lists the files, needs no key, calls nothing and writes nothing", () => {
    mkdirSync(join(dir, "public", "book"), { recursive: true });
    mkdirSync(join(dir, "art", "images"), { recursive: true });
    writeFileSync(join(dir, "public", "book", "book.json"), JSON.stringify(BOOK));
    writeFileSync(join(dir, "art", "images", "p03.jpg"), "x");
    const before = tree(dir);
    const r = run(["--dry-run", "--book", join(dir, "public", "book", "book.json")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Would check 3 file(s)");
    expect(r.stdout).toContain("page 3 picture: art/images/p03.jpg");
    expect(r.stdout).toMatch(/page 3 coloring: art\/coloring\/c03\.jpg {2}\(missing\)/);
    expect(r.stdout).not.toContain("page 4");
    expect(r.stdout).toContain("Dry run: nothing was called or written.");
    expect(tree(dir)).toEqual(before);
  });

  it("with keys but no Foundry resource, or no image endpoint for a redraw, exits 2 naming the setting before any call", () => {
    mkdirSync(join(dir, "public", "book"), { recursive: true });
    writeFileSync(join(dir, "public", "book", "book.json"), JSON.stringify(BOOK));
    const book = join(dir, "public", "book", "book.json");
    const go = (extra: Record<string, string>, ...args: string[]) =>
      spawnSync(process.execPath, [SCRIPT, "--book", book, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          HOME: dir,
          ANTHROPIC_FOUNDRY_API_KEY: "k-claude-test",
          AZURE_IMAGE_API_KEY: "k-image-test",
          ...extra,
        },
      });
    const a = go({});
    expect(a.status).toBe(2);
    expect(a.stderr).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
    const b = go({ ANTHROPIC_FOUNDRY_RESOURCE: "r1" });
    expect(b.status).toBe(2);
    expect(b.stderr).toContain("AZURE_IMAGE_ENDPOINT");
    const c = go({ ANTHROPIC_FOUNDRY_RESOURCE: "<your-resource>" });
    expect(c.status).toBe(2);
    expect(c.stderr).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
  });

  it("a bad flag or a missing book exits 2", () => {
    expect(run(["--bogus"]).status).toBe(2);
    const r = run(["--dry-run", "--book", join(dir, "nope.json")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Cannot find/);
  });
});
