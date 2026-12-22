// The book-pdf command line: exit codes, messages, and that --out/--print-dir keep the output out of the repo's pdf/ folder.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO = process.cwd();
const CLI = join(REPO, "scripts", "pdf", "book-pdf.mjs");
const REPO_PDF = join(REPO, "pdf");
const T = 300_000;

let chromiumOk = false;
let skipReason = "";
const tmp: string[] = [];
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "book-pdf-cli-"));
  tmp.push(d);
  return d;
};

const cli = (args: string[], timeout = 60_000) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout });

/** Every file under the repo's pdf/ folder with its size and hash (empty when the folder is absent). */
function snapshot(dir: string, base = dir): Record<string, string> {
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, snapshot(f, base));
    else
      out[f.slice(base.length)] = `${statSync(f).size}:${createHash("sha256").update(readFileSync(f)).digest("hex")}`;
  }
  return out;
}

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

describe("book-pdf command line", () => {
  it("--help prints the usage and exits 0", () => {
    const r = cli(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: node scripts/pdf/book-pdf.mjs");
    expect(r.stdout).toContain("--order");
    expect(r.stdout).toContain("--print-dir");
    expect(r.stderr).toBe("");
  });

  it("an unknown option exits 2 with the usage on stderr", () => {
    const r = cli(["--bogus"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("unknown option --bogus");
    expect(r.stderr).toContain("Usage:");
  });

  it("an option without a value exits 2", () => {
    const r = cli(["--out"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--out needs a value");
  });

  it("--order ../x (not an order id) exits 2 and builds nothing", () => {
    const before = snapshot(REPO_PDF);
    const r = cli(["--order", "../x"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid order id "../x"');
    expect(snapshot(REPO_PDF)).toEqual(before);
  });

  it("--order <missing> exits 1, names the order, and prints no stack trace", () => {
    const id = "no-such-order-zz9";
    expect(existsSync(join(REPO, "public", "orders", id))).toBe(false);
    const r = cli(["--order", id]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("book-pdf failed:");
    expect(r.stderr).toContain(id);
    expect(r.stderr).not.toMatch(/\n\s+at /);
    expect(r.stderr).not.toContain("node:internal");
    expect(existsSync(join(REPO, "orders-work", id))).toBe(false);
  });

  it(
    "--out and --print-dir write only there, and the repo's pdf/ folder is not created or changed",
    (ctx) => {
      if (!chromiumOk) return ctx.skip(skipReason);
      const dir = mk();
      const out = join(dir, "f.pdf");
      const print = join(dir, "print");
      const before = snapshot(REPO_PDF);
      const hadPdfDir = existsSync(REPO_PDF);
      const r = cli(["--out", out, "--print-dir", print], 280_000);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`file: ${out}`);
      expect(r.stdout).toMatch(/pages: \d+/);
      expect(readFileSync(out).subarray(0, 5).toString()).toBe("%PDF-");
      expect(existsSync(join(print, "pictures"))).toBe(true);
      expect(readdirSync(dir).sort()).toEqual(["f.pdf", "print"]);
      expect(existsSync(REPO_PDF)).toBe(hadPdfDir);
      expect(snapshot(REPO_PDF)).toEqual(before);
    },
    T,
  );
});
