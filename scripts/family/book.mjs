#!/usr/bin/env node

// Family book: makes one family's order book. Reads <folder>/family.json and <folder>/photos/<id>/,
// runs steps A-G (check photos, describe people, draw character sheets, plan members, write scenes,
// draw pages with a quality check, draw coloring pages), then the reader copies (step H, no AI cost),
// assembles public/orders/<orderId>/ (book.json, images/, coloring/), runs the order validator, and only
// when the book is valid builds the print PDF (step H, no AI cost). The photos stay in the family's folder and are never copied. Descriptions, sheets, plan,
// scenes, the spend ledger and the cost log stay in orders-work/<orderId>/ (git-ignored, never published).
// Full-size pictures are kept in orders-work/<orderId>/images/ and coloring/ (the masters); the reader gets
// copies of at most 400 KB in public/orders/<orderId>/images/ and coloring/; the print PDF is
// orders-work/<orderId>/book.pdf (also: npm run book-pdf -- --order <orderId>). An older order whose full-size
// pictures are in public/orders/<orderId>/ is moved to this layout on its next run, with no AI call.
//
// Usage:
//   npm run family-book -- <folder> --dry-run          # check the folder, print the plan and the cost estimate; call, move and write nothing
//   npm run family-book -- <folder>                    # run every step
//   npm run family-book -- <folder> --stop-after descriptions    # pause so the family can edit descriptions.json
//   npm run family-book -- <folder> --stop-after sheets          # pause so the family can look at the sheets
//   npm run family-book -- <folder> --redo pages=4,14  # draw only these pages again (and their coloring pages)
//
// Options
//   <folder>           the family's folder (family.json with "consent": true, and photos/<id>/)
//   --dry-run          plan only (no network, no writes); a missing key is a warning, not a failure
//   --order-id <id>    the order's id (default: family.json orderId, else <first adult>-YYYY-MM-DD)
//   --cap <usd>        spend cap for this order (default: FAMILY_ORDER_CAP, else 20); enforced before every call
//   --stop-after <s>   descriptions or sheets: stop cleanly after that step; run the same command again to continue
//   --redo <steps>     comma list of photos, descriptions, sheets, plan, scenes, pages, coloring; "pages=4,14" or
//                      "sheets=ava" redo only some. Redoing cascades: a new description redraws that person's sheet,
//                      a new sheet redraws the pages that person is on, a new plan rewrites every scene, a new scene or
//                      picture redraws that page and its coloring page. A person whose reference edit was refused is
//                      not retried in reference mode unless their description or photos change, and a scene Claude
//                      declined is not re-sent unless its inputs change (backlog B16).
//   --quality <q>      low, medium or high: page pictures (default high; redraws, sheets and coloring use medium)
//   -h, --help         this text
//
// A re-run calls every step again; each step reuses every result whose inputs are unchanged, so an edited
// descriptions.json or a deleted sheet is picked up and nothing else is paid for again. To continue after a
// stop (a pause or the spend cap), run the command the script prints; it keeps everything done so far (after
// a cap stop it names a higher --cap). If only the PDF fails, the book is complete and valid: run
// npm run book-pdf -- --order <orderId>. Settings (keys, deployments) are read by scripts/family/lib.mjs
// (.env or environment); keys are never printed.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths, checkBookId, DEFAULT_BOOK_ID } from "../book-paths.mjs";
import { headerComment } from "../book-utils.mjs";
import { drawColoring, drawPages, planMembers, writeScenes } from "./book-pages.mjs";
import { checkPhotos, describePeople, makeSheets } from "./book-people.mjs";
import {
  configKeys,
  createClaude,
  createLedger,
  createPacer,
  estimateClaudeCost,
  estimateImageCost,
  expectsLampstand,
  loadConfig,
  missingClaudeSetting,
  missingImageSetting,
  readJson,
  redactKeys,
  SpendCapError,
  writeJson,
} from "./lib.mjs";
import {
  buildOrderBook,
  defaultOrderId,
  makePersonalization,
  orderFileUrl,
  orderPaths,
  pageBudgets,
  personalizedPages,
  readFamilyFolder,
} from "./order.mjs";
import { familyProfile } from "./profile.mjs";
import { clearProgress, writeProgress } from "./progress-file.mjs";
import * as realReaderCopies from "./reader-copies.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const REDO_STEPS = ["photos", "descriptions", "sheets", "plan", "scenes", "pages", "coloring"];
const PER_PERSON = ["photos", "descriptions", "sheets"];
const PER_PAGE = ["scenes", "pages", "coloring"];
const STOPS = ["descriptions", "sheets"];
const QUALITIES = ["low", "medium", "high"];
const DEFAULT_CAP = 20;
const READER = "http://localhost:5173/";

export const USAGE =
  "Usage: npm run family-book -- <folder> [--dry-run] [--order-id <id>] [--cap <usd>] [--stop-after descriptions|sheets] [--redo <steps>] [--quality low|medium|high]";

class UsageError extends Error {}

/** A call was needed while a key is missing. A SpendCapError so every step lets it through like a cap stop. */
class MissingKeyError extends SpendCapError {
  constructor(message) {
    super(message);
    this.name = "MissingKeyError";
    this.code = "MISSING_KEY";
  }
}

// ---------------------------------------------------------------- options

/** Parses --redo. Returns { step: true | Set(values) } or throws UsageError. people: valid person ids. */
export function parseRedo(text, people = null) {
  const out = {};
  if (text === undefined || text === null || text === "") return out;
  let current = null;
  for (const raw of String(text)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const m = raw.match(/^([a-z]+)(?:=(.+))?$/);
    if (m && REDO_STEPS.includes(m[1])) {
      current = m[1];
      if (m[2] === undefined) out[current] = true;
      else {
        out[current] = new Set([m[2]]);
      }
    } else if (current && out[current] instanceof Set) {
      out[current].add(raw);
    } else {
      throw new UsageError(
        `--redo: unknown step "${raw}" (use ${REDO_STEPS.join(", ")}; for example pages=4,14 or sheets=ava)`,
      );
    }
  }
  for (const [step, v] of Object.entries(out)) {
    if (v === true) continue;
    if (step === "plan") throw new UsageError("--redo: plan takes no list");
    if (PER_PAGE.includes(step)) {
      for (const x of v) if (!/^\d+$/.test(x)) throw new UsageError(`--redo ${step}=...: "${x}" is not a page number`);
      out[step] = new Set([...v].map(Number));
    } else if (people) {
      for (const x of v)
        if (!people.includes(x))
          throw new UsageError(`--redo ${step}=...: "${x}" is not a person id (${people.join(", ")})`);
    }
  }
  return out;
}

function checkOptions(options, env) {
  if (!options.folder) throw new UsageError("a folder is required");
  if (options.orderId !== undefined) orderPaths("", options.orderId); // throws with the reason
  if (options.stopAfter !== undefined && !STOPS.includes(options.stopAfter))
    throw new UsageError(`--stop-after: "${options.stopAfter}" is not descriptions or sheets`);
  if (options.quality !== undefined && !QUALITIES.includes(options.quality))
    throw new UsageError("--quality is low, medium or high");
  const rawCap =
    options.cap ??
    (env.FAMILY_ORDER_CAP !== undefined && env.FAMILY_ORDER_CAP !== "" ? env.FAMILY_ORDER_CAP : DEFAULT_CAP);
  const cap = Number(rawCap);
  if (!Number.isFinite(cap) || cap <= 0) throw new UsageError(`--cap: "${rawCap}" is not a positive number of dollars`);
  return cap;
}

// ---------------------------------------------------------------- estimate

const CLAUDE_CALL = (inputTokens, outputTokens, model) => estimateClaudeCost({ inputTokens, outputTokens, model });

/** { expected, worst, lines } for a whole run from scratch; the worst case counts 2 redraws and 1 re-ask per call. */
/**
 * `profile` or `baseBook` (the id the order names) is required: it decides the heroes and so the member budgets.
 * Throws a plain error when both are missing, or when the book is not ready for families.
 */
export function estimateRun({ family, photos, foundation, quality, model, profile = null, baseBook = null }) {
  if (!profile && !baseBook) throw new Error("estimateRun needs the family profile or the base book id");
  const people = family.people;
  const pages = personalizedPages(foundation);
  const bookProfile = profile ?? familyProfile(foundation, baseBook);
  const budgets = pageBudgets(foundation, people, bookProfile);
  const nPhotos = people.reduce((n, p) => n + (photos[p.id]?.length ?? 0), 0);
  const claudeA = nPhotos * CLAUDE_CALL(2500, 300, model);
  const claudeB = people.length * CLAUDE_CALL(5000, 600, model);
  const claudePlan = CLAUDE_CALL(4000, 1000, model);
  const claudeD = pages.length * CLAUDE_CALL(3500, 600, model);
  const sheets = people.reduce(
    (n, p) => n + estimateImageCost({ quality: "medium", n: 1, inputImages: photos[p.id]?.length ?? 0 }),
    0,
  );
  let pictures = 0,
    picturesWorst = 0,
    checks = 0,
    coloring = 0,
    lampPages = 0,
    lampChecks = 0,
    lampWorstOnly = 0;
  for (const p of pages) {
    const members = Math.min(budgets[p.number] ?? 4, people.length);
    pictures += estimateImageCost({ quality, n: 1, inputImages: members });
    picturesWorst +=
      estimateImageCost({ quality, n: 1, inputImages: members }) +
      2 * estimateImageCost({ quality: "medium", n: 1, inputImages: members });
    checks += CLAUDE_CALL(1500 * (1 + members) + 1500, 400, model);
    if (p.coloring) {
      coloring += estimateImageCost({ quality: "medium", n: 1, inputImages: 1 });
      if (!bookProfile.lampstand) continue; // no lampstand checks for this book
      lampWorstOnly +=
        CLAUDE_CALL(2000, 100, model) * 2 + estimateImageCost({ quality: "medium", n: 1, inputImages: 1 }); // worst case: any picture may show a lampstand
      if (expectsLampstand(p)) {
        // G-check: one Claude call per lampstand page; the worst case adds one redraw and one re-check
        lampPages++;
        lampChecks += CLAUDE_CALL(2000, 100, model);
      }
    }
  }
  const claude = claudeA + claudeB + claudePlan + claudeD + checks + lampChecks;
  const expected = claude + sheets + pictures + coloring;
  const worst =
    (claudeA + claudeB + claudePlan + claudeD) * 2 + checks * 3 + sheets * 2 + picturesWorst + coloring + lampWorstOnly;
  const lines = [
    `A  check ${nPhotos} photo(s): ${nPhotos} Claude call(s)`,
    `B  describe ${people.length} person(s): ${people.length} Claude call(s)`,
    `C  ${people.length} character sheet(s): ${people.length} image call(s) (medium)`,
    `D  member plan and ${pages.length} scene(s): ${1 + pages.length} Claude call(s)`,
    `E/F ${pages.length} page picture(s) (${quality}) with a Claude quality check each; up to 2 redraws (medium) per page`,
    `G  ${pages.filter((p) => p.coloring).length} coloring page(s): image calls (medium)`,
    `G  ${lampPages} lampstand check(s) of coloring pages: ${lampPages} Claude call(s); a wrong lampstand is drawn once more and checked again`,
    "H  reader copies and print PDF, no AI cost",
  ];
  return { expected, worst, lines };
}

// ---------------------------------------------------------------- state helpers

const exists = (file) => existsSync(file);
const readOr = (file, empty) => (exists(file) ? readJson(file) : empty);

/** Removes the named entries of a { <key>: entry } map saved at file[mapKey] (or the top level when mapKey is null). */
function dropEntries(file, mapKey, keys, mutate) {
  if (!exists(file)) return;
  const data = readJson(file);
  const map = mapKey ? (data[mapKey] ?? {}) : data;
  for (const k of keys) {
    if (!(k in map)) continue;
    const next = mutate ? mutate(map[k]) : undefined;
    if (next === undefined) delete map[k];
    else map[k] = next;
  }
  writeJson(file, data);
}

const ids = (v) => (v === true ? null : [...v]);

/** A stable text for a parsed --redo, to tell "the same redo, continued" from a new one. */
export function redoKey(spec) {
  return Object.keys(spec)
    .sort()
    .map((k) => (spec[k] === true ? k : `${k}=${[...spec[k]].map(String).sort().join("+")}`))
    .join(",");
}

/** A path the user can paste into a shell: left as it is when it has only safe characters, else single-quoted. */
export function shellQuote(text) {
  const s = String(text);
  return /^[A-Za-z0-9_/.,:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

// ---------------------------------------------------------------- the run

/**
 * Tells where the run is: before each item of a per-item step, writes orders-work/<id>/progress.json and calls
 * onProgress with the same object; null when the step ends (so a single-call step shows no finished item).
 * The step modules call plan(step, total) with the items they will work on (kept ones are not counted), then
 * begin(step, label) per item and end(step). A failure of the file or of onProgress is logged once and never stops the run.
 */
export function createProgressTracker({ workDir, onProgress, err = () => {}, now = Date.now }) {
  let warned = false;
  const steps = {};
  const guard = (fn) => {
    try {
      fn();
    } catch (e) {
      if (!warned) {
        warned = true;
        try {
          err(`The run's progress cannot be shown: ${e?.message ?? e}`);
        } catch {
          /* ignore */
        }
      }
    }
  };
  const finish = (s) => {
    if (s.startedMs !== null) {
      s.durations.push(Math.max(0, now() - s.startedMs));
      s.startedMs = null;
    }
  };
  const clear = () => {
    guard(() => clearProgress(workDir));
    guard(() => onProgress?.(null));
  };
  return {
    clear,
    plan(step, total) {
      steps[step] = { total, index: 0, durations: [], startedMs: null };
      if (!total) clear();
    },
    begin(step, label) {
      const s = (steps[step] ??= { total: 1, index: 0, durations: [], startedMs: null });
      finish(s);
      s.index += 1;
      s.total = Math.max(s.total, s.index);
      s.startedMs = now();
      const avgItemMs = s.durations.length ? s.durations.reduce((a, b) => a + b, 0) / s.durations.length : null;
      const current = {
        step,
        index: s.index,
        total: s.total,
        label,
        itemStartedAt: new Date(s.startedMs).toISOString(),
        avgItemMs,
      };
      guard(() => writeProgress(workDir, current));
      guard(() => onProgress?.(current));
    },
    end(step) {
      if (steps[step]) finish(steps[step]);
      clear();
    },
  };
}

/** A Claude client that builds the Foundry client on its first call (which needs a key), so a run that calls nothing needs no key. */
function lazyClaude(cfg) {
  let real = null;
  return {
    apiKey: cfg.apiKey,
    messages: { create: (...args) => (real ??= createClaude(cfg)).messages.create(...args) },
  };
}

/** After a migration, points public/orders/<id>/book.json at the new reader names (a stop before assembly leaves no broken picture). */
function fixInterimReferences(paths, orderId, migration) {
  const renamed = {};
  for (const [id, reader] of Object.entries(migration?.copies ?? {})) {
    const group = id.slice(0, id.indexOf("/")),
      name = id.slice(id.indexOf("/") + 1);
    const kind = group === "images" ? "image" : "coloring";
    if (reader !== name) renamed[orderFileUrl(orderId, kind, name)] = orderFileUrl(orderId, kind, reader);
  }
  if (!Object.keys(renamed).length || !exists(paths.bookFile)) return;
  const book = readJson(paths.bookFile);
  let changed = false;
  for (const page of book.pages ?? []) {
    for (const part of [page.image, page.coloring]) {
      if (part && typeof part.file === "string" && renamed[part.file]) {
        part.file = renamed[part.file];
        changed = true;
      }
    }
  }
  if (!changed) return;
  const tmp = `${paths.bookFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(book, null, 2) + "\n");
  renameSync(tmp, paths.bookFile);
}

/**
 * Runs the whole command. options: { folder, dryRun, orderId, cap, stopAfter, redo, quality }.
 * deps (tests): repoRoot, config, client, fetchImpl, ledger? (no), pacer, sleep, log, err, now, env, validatorScript, onProgress (called before each item; null = no current item),
 * buildPdf (default buildBookPdf), readerCopies (default ./reader-copies.mjs: migrateMasters, pendingMigration, makeReaderCopies).
 * Returns { exitCode, orderId, summary }.
 */
export async function runFamilyBook(options = {}, deps = {}) {
  const log = deps.log ?? ((m) => console.log(m));
  const err = deps.err ?? ((m) => console.error(m));
  const env = deps.env ?? process.env;
  const repoRoot = deps.repoRoot ?? REPO_ROOT;
  const now = deps.now ?? Date.now;
  const started = now();
  const config = deps.config ?? loadConfig();
  const secrets = configKeys(config);
  const safe = (e) => redactKeys(String(e?.message ?? e), secrets);
  const readerCopies = deps.readerCopies ?? realReaderCopies;
  const buildPdf = deps.buildPdf ?? (async (args) => (await import("../pdf/book-pdf.mjs")).buildBookPdf(args)); // loaded only when a PDF is built

  let cap, redoSpec;
  try {
    cap = checkOptions(options, env); // env is read after loadConfig, which loads .env
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return { exitCode: 2, orderId: null, summary: "" };
  }

  const { family, photos, problems } = readFamilyFolder(options.folder);
  if (problems.length) {
    log(`The family folder has ${problems.length} problem(s); nothing was called or written:`);
    for (const p of problems) log(`  PROBLEM: ${p}`);
    return { exitCode: 1, orderId: null, summary: "" };
  }
  try {
    redoSpec = parseRedo(
      options.redo,
      family.people.map((p) => p.id),
    );
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return { exitCode: 2, orderId: null, summary: "" };
  }

  const orderId = options.orderId ?? defaultOrderId(family, new Date(now()));
  const paths = orderPaths(repoRoot, orderId);
  const baseBook = family.baseBook ?? DEFAULT_BOOK_ID;
  // The base book is whatever the folder at bookPaths holds (the hosted run writes it there from storage); nothing
  // assumes that Hanukkah is in the repo.
  let baseFile = null;
  try {
    baseFile = bookPaths(repoRoot, checkBookId(baseBook)).bookFile;
  } catch {
    baseFile = null;
  }
  if (!baseFile) {
    log(`PROBLEM: unknown base book ${baseBook}`);
    return { exitCode: 1, orderId, summary: "" };
  }
  if (!exists(baseFile)) {
    log(`PROBLEM: unknown base book ${baseBook}: it is not on disk; run npm run book:pull -- ${baseBook}`);
    return { exitCode: 1, orderId, summary: "" };
  }
  let foundation;
  try {
    foundation = readJson(baseFile);
  } catch (e) {
    log(`PROBLEM: cannot read the base book ${baseBook} (${baseFile}): ${e.message}`);
    return { exitCode: 1, orderId, summary: "" };
  }
  let profile;
  try {
    profile = familyProfile(foundation, baseBook);
  } catch (e) {
    log(`PROBLEM: ${e.message}`);
    return { exitCode: 1, orderId, summary: "" };
  }
  const quality = options.quality ?? "high";

  const keyProblems = [];
  if (!deps.client && !config.claude.apiKey)
    keyProblems.push(
      "No Claude key: ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY; see .env.example).",
    );
  if (!deps.fetchImpl && !config.image.apiKey)
    keyProblems.push(
      "No image key: AZURE_IMAGE_API_KEY is not set (AZURE_API_KEY is no longer read: rename that line in .env; see .env.example).",
    );

  if (!deps.client) {
    const m = missingClaudeSetting(config);
    if (m) keyProblems.push(m);
  }
  if (!deps.fetchImpl) {
    const m = missingImageSetting(config);
    if (m) keyProblems.push(m);
  }

  const estimate = estimateRun({ family, photos, foundation, quality, model: config.claude.deployment, profile });
  const printPlan = () => {
    log(
      `Order ${orderId}: ${family.people.length} person(s), ${personalizedPages(foundation).length} personalized page(s).`,
    );
    log("Plan of calls:");
    for (const l of estimate.lines) log(`  ${l}`);
    log(
      `Estimated cost from scratch: $${estimate.expected.toFixed(2)} (worst case with redraws $${estimate.worst.toFixed(2)}); cap $${cap} (FAMILY_ORDER_CAP or --cap).`,
    );
  };

  if (options.dryRun) {
    log("Dry run: nothing is called or written.");
    log(`Base book: ${baseBook}`);
    for (const k of keyProblems) log(`warning: ${k}`);
    printPlan();
    const pending = readerCopies.pendingMigration(paths);
    if (pending.length) log(`Would move ${pending.length} picture(s) to full-size masters`);
    return { exitCode: 0, orderId, summary: "" };
  }
  // Missing keys do not stop the run: every step reuses its saved results, and the first call that is needed stops it.

  printPlan();
  mkdirSync(paths.workDir, { recursive: true });
  const realLedger = createLedger({ dir: paths.workDir, capUsd: cap, capSetting: "FAMILY_ORDER_CAP or --cap" });
  const ledger = keyProblems.length
    ? {
        ...realLedger,
        reserve() {
          throw new MissingKeyError(keyProblems.join("\n"));
        },
      } // before the real reserve and before any SDK or fetch call
    : realLedger;
  const spentBefore = realLedger.spent();
  const old = readOr(paths.stateFile, {});
  const state = {
    version: 1,
    orderId,
    createdAt: old.createdAt ?? new Date(now()).toISOString(),
    steps: { ...(old.steps ?? {}) },
    status: "running",
    ...(old.redo ? { redo: old.redo } : {}),
  };
  const save = () => writeJson(paths.stateFile, { ...state, updatedAt: new Date(now()).toISOString() });
  const mark = (step, value = "done") => {
    state.steps[step] = value;
    save();
  };
  save();

  const tracker = createProgressTracker({ workDir: paths.workDir, onProgress: deps.onProgress, err, now });
  const common = {
    config,
    client: deps.client ?? lazyClaude(config.claude),
    fetchImpl: deps.fetchImpl,
    ledger,
    pacer: deps.pacer ?? createPacer(config.rpm),
    sleep: deps.sleep,
    log,
    tracker,
  };

  // The exact command that continues this run; the same --redo is kept so a partly done redo is continued, not repeated.
  const command = (extra) =>
    [
      "npm run family-book --",
      shellQuote(options.folder),
      `--order-id ${orderId}`,
      ...(options.redo ? [`--redo ${options.redo}`] : []),
      ...(options.quality ? [`--quality ${options.quality}`] : []),
      ...extra,
    ].join(" ");
  const capArg = options.cap !== undefined ? [`--cap ${options.cap}`] : [];

  const finishStop = (after) => {
    state.status = `stopped after ${after}`;
    save();
    const where = after === "descriptions" ? paths.descriptionsFile : paths.sheetsDir;
    const next =
      after === "descriptions"
        ? "Edit the descriptions in that file if anything is wrong, then continue with:"
        : "Look at the sheets (delete one to have it drawn again), then continue with:";
    const summary = `Stopped after ${after}. Files: ${where}\n${next}\n  ${command(capArg)}`;
    log(summary);
    return { exitCode: 0, orderId, summary };
  };

  try {
    tracker.clear(); // no leftover item of an earlier run
    // Full-size pictures of an older order move to the masters folders once (no AI call).
    const migration = await readerCopies.migrateMasters(paths, { log });
    const movedCount = migration?.moved?.length ?? 0;
    fixInterimReferences(paths, orderId, migration);

    // Redo: drop what must be done again (once per redo: a re-run with the same --redo continues it). Step
    // modules reuse everything else. Refusal records (pages, coloring, scenes, a sheet's meta) are kept.
    const peopleIds = family.people.map((p) => p.id);
    const forcedSheets = new Set();
    const key = redoKey(redoSpec);
    const resuming = Boolean(key) && state.redo?.key === key;
    if (key && !resuming) {
      const wd = paths.workDir;
      const allOf = (file, mapKey) => Object.keys((mapKey ? readOr(file, {})[mapKey] : readOr(file, {})) ?? {});
      const pick = (spec, all) => (spec === true ? all : ids(spec).map(String));
      if (redoSpec.photos) dropEntries(join(wd, "photo-checks.json"), null, pick(redoSpec.photos, peopleIds));
      if (redoSpec.descriptions) {
        const who = pick(redoSpec.descriptions, peopleIds);
        dropEntries(paths.descriptionsFile, null, who);
        who.forEach((id) => forcedSheets.add(id));
      }
      if (redoSpec.sheets) pick(redoSpec.sheets, peopleIds).forEach((id) => forcedSheets.add(id));
      for (const id of forcedSheets) rmSync(join(paths.sheetsDir, `${id}.png`), { force: true }); // the meta stays: a refused edit is not re-sent
      if (redoSpec.plan) rmSync(join(wd, "plan.json"), { force: true });
      if (redoSpec.plan || redoSpec.scenes) {
        const sf = join(wd, "scenes.json");
        dropEntries(
          sf,
          "pages",
          redoSpec.plan || redoSpec.scenes === true ? allOf(sf, "pages") : pick(redoSpec.scenes, []),
        );
      }
      if (redoSpec.pages) {
        const pf = join(wd, "pages.json");
        dropEntries(pf, "pages", pick(redoSpec.pages, allOf(pf, "pages")), (rec) => ({
          refusedShas: rec?.refusedShas ?? [],
        }));
      }
      if (redoSpec.coloring) {
        const cf = join(wd, "coloring.json");
        dropEntries(cf, "pages", pick(redoSpec.coloring, allOf(cf, "pages")), ({ file, format, ...rest }) => rest);
      }
      state.redo = { key };
      save();
    }

    // A, B
    const checks = await checkPhotos({ family, photos, paths, deps: common });
    mark("photos");
    const descriptions = await describePeople({ family, photos, checks, paths, deps: common });
    mark("descriptions");
    if (options.stopAfter === "descriptions") return finishStop("descriptions");

    // C
    const sheetFile = (id) => join(paths.sheetsDir, `${id}.png`);
    const sheetKey = (id) => (exists(sheetFile(id)) ? readFileSync(sheetFile(id)).toString("base64") : null);
    const sheetsBefore = Object.fromEntries(peopleIds.map((id) => [id, sheetKey(id)]));
    const sheets = await makeSheets({
      family,
      photos,
      checks,
      descriptions,
      book: foundation,
      paths,
      deps: common,
      quality: "medium",
      profile,
    });
    const changedSheets = new Set(
      peopleIds.filter((id) => sheetsBefore[id] === null || sheetsBefore[id] !== sheetKey(id)),
    );
    mark("sheets");
    if (options.stopAfter === "sheets") return finishStop("sheets");

    // D
    const sceneFile = join(paths.workDir, "scenes.json");
    const { plan, source: planSource } = await planMembers({ family, book: foundation, paths, deps: common, profile });
    const scenesBefore = readOr(sceneFile, { pages: {} }).pages ?? {};
    const scenes = await writeScenes({
      family,
      book: foundation,
      plan,
      descriptions,
      paths,
      deps: common,
      profile,
    });
    mark("plan");
    mark("scenes");
    const sceneChanged = new Set(
      Object.keys(scenes)
        .map(Number)
        .filter((n) => {
          const b = scenesBefore[n];
          return !b || b.prompt !== scenes[n].prompt || JSON.stringify(b.members) !== JSON.stringify(scenes[n].members);
        }),
    );

    // E, F
    const pagesFile = join(paths.workDir, "pages.json");
    const pageNumbers = Object.keys(scenes).map(Number);
    const forcedPages = new Set();
    for (const n of sceneChanged) forcedPages.add(n);
    for (const n of pageNumbers) if (scenes[n].members.some((id) => changedSheets.has(id))) forcedPages.add(n);
    dropEntries(pagesFile, "pages", [...forcedPages].map(String), (rec) => ({ refusedShas: rec?.refusedShas ?? [] }));
    const pagesBefore = Object.fromEntries(
      Object.entries(readOr(pagesFile, { pages: {} }).pages ?? {}).map(([n, r]) => [n, JSON.stringify(r)]),
    );
    const masterPaths = { ...paths, imagesDir: paths.masterImagesDir, coloringDir: paths.masterColoringDir };
    const pictures = await drawPages({
      family,
      book: foundation,
      scenes,
      sheets,
      descriptions,
      paths: masterPaths,
      deps: common,
      quality,
      retryQuality: "medium",
      profile,
    });
    mark("pages");

    // G
    const coloringFile = join(paths.workDir, "coloring.json");
    const forcedColoring = new Set();
    for (const n of forcedPages) forcedColoring.add(n);
    for (const n of pageNumbers) if (pagesBefore[n] !== JSON.stringify(pictures[n])) forcedColoring.add(n);
    dropEntries(coloringFile, "pages", [...forcedColoring].map(String), ({ file, format, ...rest }) => rest);
    const coloring = await drawColoring({
      book: foundation,
      pages: pictures,
      paths: masterPaths,
      deps: common,
      quality: "medium",
      profile,
    });
    mark("coloring");

    // H, part 1: reader copies of every picture drawn
    const masterOf = (map) =>
      Object.fromEntries(
        Object.entries(map)
          .filter(([, r]) => r?.file)
          .map(([n, r]) => [n, r.file]),
      );
    const copies = await readerCopies.makeReaderCopies({
      paths,
      images: masterOf(pictures),
      coloring: masterOf(coloring),
      log,
    });
    mark("reader-copies");

    // Assemble
    const replaced = {};
    const notPersonalized = [];
    for (const n of pageNumbers) {
      const pic = pictures[n];
      if (!pic?.file) {
        notPersonalized.push(n);
        continue;
      }
      replaced[n] = {
        image: {
          file: orderFileUrl(orderId, "image", copies.images[n] ?? pic.file),
          alt: scenes[n].alt,
          prompt: scenes[n].prompt,
        },
      };
      if (coloring[n]?.file)
        replaced[n].coloring = { file: orderFileUrl(orderId, "coloring", copies.coloring[n] ?? coloring[n].file) };
      if (pic.mouseSpot) replaced[n].hiddenMouse = { hint: pic.mouseSpot };
    }
    const modes = Object.fromEntries(peopleIds.map((id) => [id, sheets[id]?.mode ?? "described"]));
    const personalization = makePersonalization({
      orderId,
      foundation,
      family,
      plan,
      modes,
      createdAt: state.createdAt,
    });
    writeJson(paths.bookFile, buildOrderBook(foundation, personalization, replaced, profile));
    mark("assemble");

    // Validate
    const validator = deps.validatorScript ?? join(HERE, "..", "validate-book.mjs");
    const v = spawnSync(process.execPath, [validator, join(repoRoot, "public"), "--order", orderId], {
      encoding: "utf8",
    });
    const validation = `${v.stdout ?? ""}${v.stderr ?? ""}`.trim();
    const valid = v.status === 0;
    state.status = valid ? "done" : "validation failed";
    delete state.redo; // the redo is finished
    save();

    // H, part 2: the print PDF, only for a valid book; a PDF failure leaves the book as it is
    let pdf = null,
      pdfError = null;
    if (valid) {
      try {
        pdf = await buildPdf({ repoRoot, orderId });
        state.steps.pdf = "done";
      } catch (e) {
        pdfError = safe(e);
        state.steps.pdf = "failed";
        state.status = "pdf failed";
      }
      save();
    }

    const needsHuman = pageNumbers.filter((n) => pictures[n]?.needsHuman);
    const coloringHuman = pageNumbers.filter((n) => coloring[n]?.needsHuman);
    const spentRun = realLedger.spent() - spentBefore;
    const seconds = Math.round((now() - started) / 1000);
    const personalized = Object.keys(replaced).map(Number);
    const lines = [
      ...(movedCount ? [`Moved to full-size masters: ${movedCount} picture(s)`] : []),
      `Needs a person to look at: ${needsHuman.length + coloringHuman.length} page(s)${needsHuman.length + coloringHuman.length ? ` (${[...needsHuman.map((n) => `${n}: ${(pictures[n].problems ?? []).join("; ").slice(0, 120) || "check it"}`), ...coloringHuman.map((n) => `page ${n} coloring: ${(coloring[n].problems ?? []).join("; ").slice(0, 120) || "check it"}`)].join(" | ")})` : ""}`,
      `Order: ${orderId}`,
      `People: ${family.people.map((p) => `${p.name} (${modes[p.id]}${sheets[p.id]?.fallback ? `, reference ${sheets[p.id].fallback}` : ""})`).join(", ")}`,
      `Member plan: ${planSource}`,
      `Pages personalized: ${personalized.length} of ${pageNumbers.length} (${personalized.join(", ")})`,
      ...(notPersonalized.length
        ? [`Not personalized (kept the book's own picture): ${notPersonalized.join(", ")}`]
        : []),
      `Estimated cost: $${spentRun.toFixed(2)} this run, $${realLedger.spent().toFixed(2)} for the order (cap $${cap}); wall time ${seconds}s`,
      `Validation: ${valid ? "OK" : "FAILED"}`,
      ...(valid ? [] : [validation]),
      ...(pdf
        ? [
            `PDF: orders-work/${orderId}/book.pdf (${pdf.pages} pages, ${(pdf.bytes / 1048576).toFixed(1)} MB)`,
            ...(pdf.warnings ?? []).map((w) => `PDF warning: ${w}`),
          ]
        : []),
      ...(pdfError
        ? [
            `PDF failed: ${pdfError}`,
            `The book is complete and valid. Build the PDF again with: npm run book-pdf -- --order ${orderId}`,
          ]
        : []),
      `Open the book: ${READER}?order=${orderId}`,
    ];
    const summary = lines.join("\n");
    log(summary);
    return { exitCode: valid && !pdfError ? 0 : 1, orderId, summary };
  } catch (e) {
    state.status =
      e instanceof MissingKeyError
        ? "stopped: missing key"
        : e instanceof SpendCapError
          ? "stopped: spend cap"
          : "failed";
    try {
      save();
    } catch {
      /* the work folder is unwritable: report the original error */
    }
    if (e instanceof MissingKeyError) {
      log(e.message);
      return { exitCode: 1, orderId, summary: e.message };
    }
    if (e instanceof SpendCapError) {
      const msg = `Stopped: ${safe(e)}. Spent $${realLedger.spent().toFixed(2)} of the $${cap} cap (FAMILY_ORDER_CAP or --cap). Everything done so far is kept; continue with a higher cap (any --redo stays as it was, so finished redo work is not repeated):\n  ${command([`--cap ${Math.max(cap * 2, cap + 1)}`])}`;
      log(msg);
      return { exitCode: 1, orderId, summary: msg };
    }
    const msg = `Stopped: ${safe(e)}`;
    log(msg);
    return { exitCode: 1, orderId, summary: msg };
  } finally {
    tracker.clear(); // done, stopped, spend cap or failure: nothing is "current" any more
  }
}

// ---------------------------------------------------------------- CLI

export function parseArgs(args) {
  const opts = {};
  const need = (i, name) => {
    if (i >= args.length || args[i].startsWith("-")) throw new UsageError(`${name} needs a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--order-id") opts.orderId = need(++i, a);
    else if (a === "--cap") opts.cap = need(++i, a);
    else if (a === "--stop-after") opts.stopAfter = need(++i, a);
    else if (a === "--redo") opts.redo = need(++i, a);
    else if (a === "--quality") opts.quality = need(++i, a);
    else if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
    else if (opts.folder === undefined) opts.folder = a;
    else throw new UsageError(`unexpected argument ${a}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(headerComment(readFileSync(fileURLToPath(import.meta.url), "utf8")));
    process.exit(0);
  }
  let opts;
  try {
    opts = parseArgs(args);
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
  runFamilyBook(opts).then(
    (r) => process.exit(r.exitCode),
    (e) => {
      let keys = [];
      try {
        keys = configKeys(loadConfig());
      } catch {
        /* no config */
      }
      console.error(redactKeys(e.message, keys));
      process.exit(1);
    },
  );
}
