#!/usr/bin/env node

// Counts the branches of the Temple lampstand in the foundation book's full-size pictures and coloring
// pages (art/), for every page whose scene names one (expectsLampstand), with Claude vision on Foundry.
// A file with the wrong count is redrawn once with scripts/generate-images.sh and checked again.
//
// Usage:
//   npm run art:lampstand -- --dry-run          # list what would be checked; calls nothing, needs no key
//   npm run art:lampstand                       # check every page that expects a lampstand
//   npm run art:lampstand -- --pages 3,7        # only these page numbers
//   npm run art:lampstand -- --only pictures    # or: --only coloring (default: both)
//   npm run art:lampstand -- --no-redo          # check only; never redraw
//   npm run art:lampstand -- --book <id|path>   # a catalog book id, or a book.json path (default public/book/book.json)
//
// Settings (.env, see .env.example): ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) for the check,
// AZURE_IMAGE_API_KEY for a redraw. Keys are never printed. Exit 0 = all ok, 1 = a person has to look,
// 2 = usage or configuration error.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, DEFAULT_BOOK_ID, parseBookArg } from "./book-paths.mjs";
import {
  callClaudeJson,
  configKeys,
  createClaude,
  createLedger,
  expectsLampstand,
  LAMPSTAND_SCHEMA,
  lampstandProblems,
  loadConfig,
  loadPrompt,
  missingClaudeSetting,
  missingImageSetting,
  redactKeys,
} from "./family/lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = "check-lampstand";
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

const HELP = `Usage: node scripts/check-lampstand.mjs [flags]
  --dry-run            list the files that would be checked; call nothing, write nothing
  --pages 3,7          only these page numbers (default: every page whose scene names a lampstand)
  --only pictures|coloring   only pictures or only coloring pages (default: both)
  --no-redo            check only; do not redraw a failing file (default: redraw once, then check again)
  --book <id|path>     a catalog book id (default ${DEFAULT_BOOK_ID}), or a path to a book file ending in .json
                       (default public/book/book.json)
  -h, --help           this text
Exit: 0 all ok, 1 a person has to look, 2 usage or configuration error.`;

/** Parses argv; returns { opts } or { error }. */
export function parseArgs(argv) {
  const opts = {
    dryRun: false,
    pages: null,
    only: "all",
    redo: true,
    book: "public/book/book.json",
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => (i + 1 < argv.length ? argv[++i] : undefined);
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--no-redo") opts.redo = false;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--pages") {
      const v = val();
      const nums = String(v ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number);
      if (!nums.length || nums.some((n) => !Number.isInteger(n) || n < 0))
        return { error: "--pages needs page numbers like 3,7" };
      opts.pages = nums;
    } else if (a === "--only") {
      const v = val();
      if (v !== "pictures" && v !== "coloring") return { error: "--only must be pictures or coloring" };
      opts.only = v;
    } else if (a === "--book") {
      const v = val();
      if (!v) return { error: "--book needs a book id or a path ending in .json" };
      try {
        const b = parseBookArg(v);
        if (b.path) opts.book = b.path;
        else opts.bookId = b.id;
      } catch {
        return { error: `--book needs a book id or a path ending in .json (bad book id: ${v})` };
      }
    } else return { error: `unknown option: ${a} (try --help)` };
  }
  return { opts };
}

/** The files to check: [{ page, kind: "picture"|"coloring", file }] for pages that expect a lampstand. */
export function planFiles(book, { pages = null, only = "all" } = {}) {
  const out = [];
  for (const p of book.pages ?? []) {
    if (pages && !pages.includes(p.number)) continue;
    if (!expectsLampstand(p)) continue;
    if (only !== "coloring" && typeof p.image?.file === "string" && p.image.file)
      out.push({ page: p.number, kind: "picture", file: p.image.file });
    if (only !== "pictures" && typeof p.coloring?.file === "string" && p.coloring.file)
      out.push({ page: p.number, kind: "coloring", file: p.coloring.file });
  }
  return out;
}

const branchText = (a) =>
  a?.present && Number.isInteger(a.branches)
    ? `${a.branches} branches`
    : a?.present === false
      ? "no lampstand"
      : "not counted";
const okText = (a) => `ok (${a.branches})`;

/**
 * The core loop. deps: claude(buffer, mime, { page, kind }) -> answer { present, branches };
 * redraw(page, kind) -> boolean; readFile(path) -> Buffer (throws ENOENT when missing).
 * Returns { results: [{ page, kind, status: "ok"|"missing"|"still-wrong"|"error", line }], failed }.
 */
export async function checkLampstands({
  book,
  deps,
  pages = null,
  only = "all",
  redo = true,
  artDir = "art",
  log = () => {},
}) {
  const results = [];
  const pictureHad = new Map(); // page number -> a lampstand was present in the picture
  for (const { page, kind, file } of planFiles(book, { pages, only })) {
    const label = `page ${page} ${kind}`;
    const path = join(artDir, file);
    const mime = MIME[file.split(".").pop().toLowerCase()] ?? "image/png";
    const expected = kind === "coloring" ? pictureHad.get(page) !== false : true;
    const finish = (status, line) => {
      const r = { page, kind, status, line: `${label}: ${line}` };
      results.push(r);
      log(r.line);
    };
    const examine = async () => {
      let buf;
      try {
        buf = deps.readFile(path);
      } catch (e) {
        if (e?.code === "ENOENT") return { missing: true };
        throw e;
      }
      const answer = await deps.claude(buf, mime, { page, kind });
      return { answer, problems: lampstandProblems(answer, { expected }) };
    };
    try {
      const first = await examine();
      if (first.missing) {
        finish("missing", `missing (${file} not in art/; nothing to check)`);
        continue;
      }
      if (kind === "picture") pictureHad.set(page, first.answer?.present === true);
      if (!first.problems.length) {
        finish("ok", okText(first.answer));
        continue;
      }
      if (!redo) {
        finish("still-wrong", `${branchText(first.answer)} → still wrong — a person looks`);
        continue;
      }
      const redrawn = await deps.redraw(page, kind);
      if (!redrawn) {
        finish("still-wrong", `${branchText(first.answer)} → redraw failed — a person looks`);
        continue;
      }
      const second = await examine();
      if (second.missing) {
        finish("still-wrong", `${branchText(first.answer)} → redrawn → file missing — a person looks`);
        continue;
      }
      if (kind === "picture") pictureHad.set(page, second.answer?.present === true);
      if (!second.problems.length) finish("ok", `${branchText(first.answer)} → redrawn → ${okText(second.answer)}`);
      else
        finish(
          "still-wrong",
          `${branchText(first.answer)} → redrawn → ${branchText(second.answer)} → still wrong — a person looks`,
        );
    } catch (e) {
      finish("error", `could not be checked (${String(e?.message ?? e).slice(0, 200)}) — a person looks`);
    }
  }
  const failed = results.filter((r) => r.status === "still-wrong" || r.status === "error").length;
  return { results, failed };
}

/** The environment for a redraw: an id selects the book itself, so an exported BOOK must not override it. */
function redrawEnv(bookId, bookPath) {
  const env = { ...process.env };
  if (bookId) delete env.BOOK;
  else env.BOOK = bookPath;
  return env;
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(parsed.error);
    return 2;
  }
  const { opts } = parsed;
  if (opts.help) {
    console.log(HELP);
    return 0;
  }

  const idPaths = opts.bookId ? bookPaths(process.cwd(), opts.bookId) : null;
  const bookPath = idPaths ? idPaths.bookFile : resolve(opts.book);
  const shownBook = idPaths ? relative(process.cwd(), bookPath) : opts.book;
  if (!existsSync(bookPath)) {
    console.error(`Cannot find ${shownBook}.`);
    return 2;
  }
  let book;
  try {
    book = JSON.parse(readFileSync(bookPath, "utf8"));
  } catch {
    console.error(`${shownBook} is not valid JSON.`);
    return 2;
  }
  const artDir = idPaths ? idPaths.artDir : resolve(dirname(bookPath), "..", "..", "art");
  const artShown = idPaths ? relative(process.cwd(), artDir) : "art";
  const plan = planFiles(book, opts);

  if (opts.dryRun) {
    console.log(
      `Would check ${plan.length} file(s) for the seven-branched lampstand${opts.redo ? " (redraw once on a wrong count)" : " (no redraw)"}:`,
    );
    for (const f of plan)
      console.log(
        `  page ${f.page} ${f.kind}: ${artShown}/${f.file}${existsSync(join(artDir, f.file)) ? "" : "  (missing)"}`,
      );
    console.log("Dry run: nothing was called or written.");
    return 0;
  }
  if (!plan.length) {
    console.log("No page to check.");
    return 0;
  }

  const config = loadConfig();
  if (!config.claude.apiKey) {
    console.error("ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) is not set; put it in .env (see .env.example).");
    return 2;
  }
  if (opts.redo && !config.image.apiKey) {
    console.error("AZURE_IMAGE_API_KEY is not set; it is needed to redraw (or use --no-redo).");
    return 2;
  }
  {
    const m = missingClaudeSetting(config) || (opts.redo && missingImageSetting(config));
    if (m) {
      console.error(m);
      return 2;
    }
  }

  const prompt = loadPrompt("lampstand-check", (await import("./family/profile.mjs")).LEGACY_HANUKKAH_PROFILE);
  const client = createClaude(config.claude);
  const workDir = mkdtempSync(join(tmpdir(), "lampstand-"));
  const cap = Number(process.env.LAMPSTAND_SPEND_CAP) || 5;
  const ledger = createLedger({ dir: workDir, capUsd: cap, capSetting: "LAMPSTAND_SPEND_CAP" });
  const keys = configKeys(config);
  try {
    const deps = {
      readFile: (p) => readFileSync(p),
      claude: (buf, mime, { page, kind }) =>
        callClaudeJson({
          client,
          model: config.claude.deployment,
          system: prompt.text,
          schema: LAMPSTAND_SCHEMA,
          ledger,
          script: SCRIPT,
          step: `page-${page}-${kind}`,
          content: [
            { type: "text", text: `Page ${page} ${kind}. Count the Temple lampstand.` },
            { type: "image", source: { type: "base64", media_type: mime, data: Buffer.from(buf).toString("base64") } },
          ],
        }),
      redraw: (page, kind) => {
        const r = spawnSync(
          "bash",
          [
            join(ROOT, "scripts", "generate-images.sh"),
            ...(opts.bookId ? ["--book", opts.bookId] : []),
            "--pages",
            String(page),
            "--force",
            "--only",
            kind === "coloring" ? "coloring" : "pictures",
          ],
          {
            cwd: opts.bookId ? process.cwd() : ROOT,
            env: redrawEnv(opts.bookId, bookPath),
            encoding: "utf8",
          },
        );
        if (r.status !== 0)
          console.error(
            redactKeys(
              `generate-images.sh failed for page ${page} ${kind}: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")}`,
              keys,
            ),
          );
        return r.status === 0;
      },
    };
    const { results, failed } = await checkLampstands({
      book,
      deps,
      pages: opts.pages,
      only: opts.only,
      redo: opts.redo,
      artDir,
      log: (l) => console.log(l),
    });
    const missing = results.filter((r) => r.status === "missing").length;
    console.log(
      `\n${results.length} file(s): ${results.filter((r) => r.status === "ok").length} ok, ${missing} missing, ${failed} need a person.`,
    );
    return failed ? 1 : 0;
  } catch (e) {
    console.error(redactKeys(String(e?.message ?? e), keys));
    return 2;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
