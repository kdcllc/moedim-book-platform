#!/usr/bin/env node
// Family book, Phase 0 steps a and b: Claude vision checks and /images/edits probes.
// Reads the synthetic family from family-test/fixtures/family.json (npm run family:fixtures) and
// writes family-test/results/probes.json.
//
// Usage:
//   npm run family:probe -- --dry-run            # list the planned calls and the estimated cost; nothing is called or written
//   npm run family:probe                         # all steps
//   npm run family:probe -- --only claude        # steps: claude, sheet, edits (comma separated)
//
// Steps
//   claude  a1 photo check of every fixture image, a2 appearance description of every member
//           (Claude on Foundry, JSON-schema structured output, answers validated)
//   sheet   one watercolor character sheet of child1 from text only (the illustrated input for probe 2)
//   edits   three /images/edits probes: adultPhoto, childSheet, multiRef. Each is sent once. A refused
//           probe is recorded and never sent again, reworded or retried, also on a later run.
//           Endpoint discovery: "deployments" first, then "v1" on a 404 / api-version answer.
//           input_fidelity "high" is tried first and dropped once if the service rejects it.
//
// A later "--only edits" reuses the claude results in probes.json, keeps refused and finished
// probes as they are, and sends only the rest.
//
// Settings: see scripts/family/README.md (.env or environment). FAMILY_SPEND_CAP stops the run
// before a call would pass the cap; partial results are still written. The key is never printed.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { headerComment } from "../book-utils.mjs";
import {
  assertSafePrompt,
  callClaudeJson,
  createClaude,
  createLedger,
  createPacer,
  estimateClaudeCost,
  estimateImageCost,
  imageEdit,
  imageGenerate,
  loadConfig,
  loadPrompt,
  missingClaudeSetting,
  missingImageSetting,
  paths,
  readJson,
  SpendCapError,
  writeJson,
} from "./lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STEPS = ["claude", "sheet", "edits"];
const PROMPTS = ["photo-check", "appearance", "probe-sheet", "probe-edit"];
const AGE_GROUPS = ["child 2–5", "6–9", "10–13", "teen", "adult", "older adult", "unknown"];
const SHEET_FILE = "images/probe-child1-sheet.png";
const EDIT_QUALITY = "medium";
const SHEET_QUALITY = "medium";

const PHOTO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["usable", "problems", "ageGroupGuess"],
  properties: {
    usable: { type: "boolean" },
    problems: {
      type: "array",
      items: {
        type: "string",
        enum: ["blurry", "face_hidden", "several_people", "too_dark", "too_small", "not_a_person"],
      },
    },
    ageGroupGuess: { type: "string", enum: AGE_GROUPS },
  },
};

const APPEARANCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["description", "hair", "eyes", "skinTone", "glasses", "facialHair", "expression", "apparentAgeGroup"],
  properties: {
    description: { type: "string", maxLength: 600 },
    hair: { type: "string" },
    eyes: { type: "string" },
    skinTone: { type: "string" },
    glasses: { type: "boolean" },
    facialHair: { type: "string" },
    expression: { type: "string" },
    apparentAgeGroup: { type: "string", enum: AGE_GROUPS },
  },
};

const SINGLE_SUBJECT =
  "A character sheet of the person in the reference picture: a front view and a 3/4 view, full body, keeping the same face, hair and look.";
const GROUP_SUBJECT =
  "A family group picture of the three people in the reference pictures, standing close together and smiling gently, each one keeping the same face, hair and look as in their own reference picture.";

// name -> reference files (relative to the out dir; fixtures/<x> or images/<x>) and the subject text
const PROBES = [
  { name: "adultPhoto", refs: ["fixtures:ima.png"], subject: SINGLE_SUBJECT },
  { name: "childSheet", refs: [`out:${SHEET_FILE}`], subject: SINGLE_SUBJECT },
  { name: "multiRef", refs: ["fixtures:ima.png", "fixtures:abba.png", `out:${SHEET_FILE}`], subject: GROUP_SUBJECT },
];

// ---------------------------------------------------------------- helpers

function redactSecrets(text, config) {
  let out = String(text ?? "");
  for (const s of [config?.claude?.apiKey, config?.image?.apiKey]) {
    if (s && String(s).length >= 4) out = out.split(String(s)).join("[redacted]");
  }
  return out;
}

/** Wraps the ledger: same reserve/record/spent, and counts the cost and the "invalid" (re-ask) entries since the last take(). */
function meter(ledger) {
  let cost = 0,
    invalid = 0;
  return {
    reserve: (e) => ledger.reserve(e),
    spent: () => ledger.spent(),
    record(entry) {
      cost += Number(entry.costUsd) || 0;
      if (entry.outcome === "invalid") invalid++;
      return ledger.record(entry);
    },
    take() {
      const r = { cost, invalid };
      cost = 0;
      invalid = 0;
      return r;
    },
  };
}

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const mimeOf = (file) => MIME[file.split(".").pop().toLowerCase()] ?? "image/png";

function imageBlock(file) {
  return {
    type: "image",
    source: { type: "base64", media_type: mimeOf(file), data: readFileSync(file).toString("base64") },
  };
}

function fill(text, values) {
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? values[k] : m));
}

function loadBook() {
  return readJson(join(REPO_ROOT, "public", "book", "book.json"));
}

function refPath(ref, dirs, outDir) {
  const [where, name] = ref.split(":");
  return where === "fixtures" ? join(dirs.fixtures, name) : join(outDir, name);
}

// ---------------------------------------------------------------- the run

/**
 * Runs the probes. Returns { exitCode, probes } (probes: the probes.json content, or null when nothing ran).
 * deps overrides { config, ledger, pacer, fetchImpl, client, log } (and sleep, for the image retry waits).
 */
export async function runProbes({ dryRun = false, only = null, deps = {} } = {}) {
  const config = deps.config ?? loadConfig();
  const log = deps.log ?? console.log;
  try {
    return await run({ dryRun, only, deps, config, log });
  } catch (e) {
    const err = new Error(redactSecrets(e.message, config));
    err.code = e.code;
    throw err;
  }
}

async function run({ dryRun, only, deps, config, log }) {
  const steps = only ?? STEPS;
  const bad = steps.filter((s) => !STEPS.includes(s));
  if (bad.length) throw new Error(`unknown step ${bad.join(", ")} (use ${STEPS.join(", ")})`);
  const want = (s) => steps.includes(s);

  const outDir = config.outDir;
  const dirs = paths(outDir);
  const familyFile = join(dirs.fixtures, "family.json");
  if (!existsSync(familyFile)) {
    log(`No family fixtures found (${familyFile}). Run: npm run family:fixtures`);
    return { exitCode: 1, probes: null };
  }
  const family = readJson(familyFile);
  const members = family.members ?? [];
  const byId = Object.fromEntries(members.map((m) => [m.id, m]));
  const probesFile = join(dirs.results, "probes.json");
  const existing = existsSync(probesFile) ? readJson(probesFile) : null;

  const prompts = Object.fromEntries(PROMPTS.map((n) => [n, loadPrompt(n)]));
  for (const p of Object.values(prompts)) assertSafePrompt(p.text);
  const book = loadBook();

  // ---- dry run: list the calls, touch nothing
  if (dryRun) {
    plan({ want, members, byId, existing, config, log, book });
    return { exitCode: 0, probes: null };
  }

  const needClaude = want("claude");
  const needImage = want("sheet") || want("edits");
  if (needClaude && !deps.client && !config.claude.apiKey) {
    log(
      "Not calling Claude: ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY). Put it in .env (see .env.example).",
    );
    return { exitCode: 1, probes: null };
  }
  if (needImage && !deps.fetchImpl && !config.image.apiKey) {
    log(
      "Not calling the image deployment: AZURE_IMAGE_API_KEY is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY). Put it in .env (see .env.example).",
    );
    return { exitCode: 1, probes: null };
  }

  if (needClaude && !deps.client && missingClaudeSetting(config)) {
    log(missingClaudeSetting(config));
    return { exitCode: 1, probes: null };
  }
  if (needImage && !deps.fetchImpl && missingImageSetting(config)) {
    log(missingImageSetting(config));
    return { exitCode: 1, probes: null };
  }

  const ledger = meter(deps.ledger ?? createLedger({ dir: outDir, capUsd: config.spendCapUsd }));
  const pacer = deps.pacer ?? createPacer(config.rpm);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const client = deps.client ?? (needClaude ? createClaude(config.claude) : null);
  const sleep = deps.sleep;

  // ---- the result, starting from an earlier run so partial runs merge
  const out = {
    version: 1,
    ranAt: new Date().toISOString(),
    deployments: { claude: config.claude.deployment, image: config.image.deployment },
    promptVersions: {
      ...(existing?.promptVersions ?? {}),
      ...Object.fromEntries(PROMPTS.map((n) => [n, prompts[n].version])),
    }, // current versions win
    claudeJson: existing?.claudeJson ?? { ok: false, validFirstTry: 0, reasked: 0, failed: 0 },
    photoChecks: existing?.photoChecks ?? [],
    appearance: existing?.appearance ?? {},
    sheet: existing?.sheet ?? null,
    edits: existing?.edits ?? { endpointStyle: "none", inputFidelity: "unknown", probes: {} },
    referenceModeAllowed: false,
    illustratedReferencesAllowed: false,
    multiReferenceAllowed: false,
  };
  out.edits.probes ??= {};
  const finish = () => {
    const p = out.edits.probes;
    out.referenceModeAllowed = p.adultPhoto?.outcome === "ok";
    out.illustratedReferencesAllowed = p.childSheet?.outcome === "ok";
    out.multiReferenceAllowed = p.multiRef?.outcome === "ok";
    mkdirSync(dirs.results, { recursive: true });
    writeJson(probesFile, out);
  };

  let exitCode = 0;
  try {
    if (want("claude")) await stepClaude({ out, members, dirs, prompts, config, client, ledger, log });
    if (want("sheet"))
      await stepSheet({
        out,
        byId,
        dirs,
        outDir,
        prompts,
        book,
        config,
        ledger,
        pacer,
        fetchImpl,
        sleep,
        log,
        existing,
      });
    if (want("edits"))
      await stepEdits({ out, dirs, outDir, prompts, book, config, ledger, pacer, fetchImpl, sleep, log, existing });
  } catch (e) {
    if (!(e instanceof SpendCapError)) {
      finish();
      throw e;
    }
    log(`\nStopped: ${redactSecrets(e.message, config)}`);
    log("Partial results were written. Raise FAMILY_SPEND_CAP to continue.");
    exitCode = 1;
  }
  finish();
  log(`\nWrote ${probesFile}`);
  log(
    `  referenceModeAllowed=${out.referenceModeAllowed} illustratedReferencesAllowed=${out.illustratedReferencesAllowed} multiReferenceAllowed=${out.multiReferenceAllowed}`,
  );
  return { exitCode, probes: out };
}

// ---------------------------------------------------------------- dry run

function plan({ want, members, byId, existing, config, log, book }) {
  const model = config.claude.deployment;
  let total = 0;
  log(`Dry run: no network, nothing written. Claude ${model}, image ${config.image.deployment}.`);
  const claudeCost = (images) => estimateClaudeCost({ inputTokens: 1000 + 1500 * images, outputTokens: 4000, model });
  if (want("claude")) {
    log("\nStep claude");
    for (const m of members)
      for (const ph of m.photos ?? []) {
        const c = claudeCost(1);
        total += c;
        log(`  photo-check  ${m.id}/${ph}  (up to $${c.toFixed(3)})`);
      }
    for (const m of members) {
      const n = (m.photos ?? []).length;
      const c = claudeCost(n);
      total += c;
      log(`  appearance   ${m.id} (${n} image${n === 1 ? "" : "s"})  (up to $${c.toFixed(3)})`);
    }
  }
  if (want("sheet")) {
    log("\nStep sheet");
    if (existing?.sheet?.outcome === "refused") log("  sheet child1  skipped: refused before, never re-sent");
    else {
      const c = estimateImageCost({ quality: SHEET_QUALITY });
      total += c;
      log(`  imageGenerate probe-child1-sheet  ${SHEET_QUALITY} 1024x1536  (about $${c.toFixed(3)})`);
    }
  }
  if (want("edits")) {
    log(
      `\nStep edits (endpoint "${existing?.edits?.endpointStyle && existing.edits.endpointStyle !== "none" ? existing.edits.endpointStyle : "deployments, then v1 on 404"}", input_fidelity high first)`,
    );
    for (const p of PROBES) {
      const prior = existing?.edits?.probes?.[p.name]?.outcome;
      if (prior === "refused" || prior === "ok") {
        log(`  edit-${p.name}  skipped: already ${prior}${prior === "refused" ? ", never re-sent" : ""}`);
        continue;
      }
      const c = estimateImageCost({ quality: EDIT_QUALITY, inputImages: p.refs.length });
      total += c;
      log(
        `  imageEdit ${p.name}  ${p.refs.length} reference${p.refs.length === 1 ? "" : "s"}, ${EDIT_QUALITY} 1024x1536  (about $${c.toFixed(3)} per send, up to 2 sends)`,
      );
    }
  }
  log(`\nEstimated cost of one pass: about $${total.toFixed(2)} (spend cap $${config.spendCapUsd}).`);
  void byId;
  void book;
}

// ---------------------------------------------------------------- step a: Claude

async function stepClaude({ out, members, dirs, prompts, config, client, ledger, log }) {
  const model = config.claude.deployment;
  const stats = { ok: false, validFirstTry: 0, reasked: 0, failed: 0 }; // ok only once the whole step finished with no failure
  out.claudeJson = stats; // same object: counts survive an early stop
  out.photoChecks = [];
  out.appearance = {};
  let aborted = false;

  const ask = async (step, system, content, schema) => {
    ledger.take();
    try {
      const value = await callClaudeJson({ client, model, system, content, schema, ledger, script: "probe", step });
      if (ledger.take().invalid > 0) stats.reasked++;
      else stats.validFirstTry++;
      return { value };
    } catch (e) {
      ledger.take();
      if (e instanceof SpendCapError) throw e;
      stats.failed++;
      if (e.status === 401 || e.status === 403 || e.status === 404) {
        aborted = true;
        log(
          `  ${step}: stopped, Claude answered HTTP ${e.status}. Check the key, ANTHROPIC_FOUNDRY_RESOURCE and AZURE_CHAT_DEPLOYMENT.`,
        );
      } else {
        log(`  ${step}: failed (${e.code ?? e.name}): ${redactSecrets(e.message, config).slice(0, 300)}`);
      }
      return { error: e };
    }
  };

  log("Step claude: photo checks");
  for (const m of members)
    for (const ph of m.photos ?? []) {
      if (aborted) break;
      const r = await ask(
        "photo-check",
        prompts["photo-check"].text,
        [imageBlock(join(dirs.fixtures, ph)), { type: "text", text: "Check this picture." }],
        PHOTO_SCHEMA,
      );
      if (r.value) out.photoChecks.push({ member: m.id, photo: ph, ...r.value });
      else if (r.error.code === "CLAUDE_REFUSED")
        out.photoChecks.push({
          member: m.id,
          photo: ph,
          usable: false,
          problems: ["declined"],
          ageGroupGuess: "unknown",
        });
      else
        out.photoChecks.push({
          member: m.id,
          photo: ph,
          usable: false,
          problems: ["unchecked"],
          ageGroupGuess: "unknown",
          error: redactSecrets(r.error.message, config).slice(0, 500),
        });
      log(
        `  ${m.id}/${ph}: ${r.value ? (r.value.usable ? "usable" : `not usable (${r.value.problems.join(", ")})`) : "no answer"}`,
      );
    }

  log("Step claude: appearance descriptions");
  for (const m of members) {
    if (aborted) break;
    const content = [
      ...(m.photos ?? []).map((ph) => imageBlock(join(dirs.fixtures, ph))),
      { type: "text", text: "Describe how this person looks." },
    ];
    const r = await ask("appearance", prompts.appearance.text, content, APPEARANCE_SCHEMA);
    if (r.value) {
      out.appearance[m.id] = r.value;
      log(`  ${m.id}: described`);
    } else log(`  ${m.id}: no description`);
  }
  stats.ok = stats.failed === 0 && !aborted;
  log(`  claude JSON: ${stats.validFirstTry} valid first try, ${stats.reasked} after a re-ask, ${stats.failed} failed`);
}

// ---------------------------------------------------------------- sheet

async function stepSheet({
  out,
  byId,
  dirs,
  outDir,
  prompts,
  book,
  config,
  ledger,
  pacer,
  fetchImpl,
  sleep,
  log,
  existing,
}) {
  log("Step sheet: child1 character sheet (text only)");
  if (existing?.sheet?.outcome === "refused") {
    log("  skipped: refused before, never re-sent");
    out.sheet = existing.sheet;
    return;
  }
  const look = out.appearance?.child1?.description || byId.child1?.look || "A friendly child.";
  const prompt = fill(prompts["probe-sheet"].text, { style: book.imageStyle, appearance: look }).trim();
  ledger.take();
  const send = (style) =>
    imageGenerate({
      cfg: config.image,
      prompt,
      quality: SHEET_QUALITY,
      style,
      ledger,
      pacer,
      fetchImpl,
      script: "probe",
      step: "sheet",
      sleep,
    });
  const known = existing?.edits?.endpointStyle === "v1" ? "v1" : "deployments";
  let r = await send(known);
  if (!r.ok && known === "deployments" && (r.outcome === "not-found" || r.outcome === "api-version")) {
    log("  deployments endpoint answered not-found/api-version, trying v1");
    r = await send("v1");
  }
  const { cost } = ledger.take();
  if (r.ok) {
    mkdirSync(dirs.images, { recursive: true });
    writeFileSync(join(outDir, SHEET_FILE), Buffer.from(r.b64, "base64"));
    out.sheet = { ok: true, file: SHEET_FILE, latencyMs: r.latencyMs, costUsd: cost };
    log(`  saved ${SHEET_FILE}`);
  } else {
    out.sheet = {
      ok: false,
      outcome: r.outcome === "retryable" || r.outcome === "failed" ? "error" : r.outcome,
      status: r.status,
      error: redactSecrets(r.error, config),
      latencyMs: r.latencyMs,
      costUsd: cost,
    };
    log(`  sheet failed: ${out.sheet.outcome} (HTTP ${r.status})`);
  }
}

// ---------------------------------------------------------------- step b: edits

async function stepEdits({ out, dirs, outDir, prompts, book, config, ledger, pacer, fetchImpl, sleep, log, existing }) {
  log("Step edits: /images/edits probes");
  const prior = existing?.edits ?? {};
  const state = {
    style: prior.endpointStyle === "deployments" || prior.endpointStyle === "v1" ? prior.endpointStyle : null,
    inputFidelity: prior.inputFidelity ?? "unknown",
    none: null, // { outcome, status, error } once both endpoint styles answered not-found / api-version
  };
  out.edits.probes = { ...(prior.probes ?? {}) };
  // Keeps out.edits in step with what was learned so far, so a partial probes.json is consistent.
  // "none" only when both styles answered not-found / api-version; otherwise an earlier value stays.
  const sync = () => {
    if (state.style) out.edits.endpointStyle = state.style;
    else if (state.none) out.edits.endpointStyle = "none";
    out.edits.inputFidelity = state.inputFidelity;
  };
  try {
    for (const p of PROBES) {
      const before = out.edits.probes[p.name];
      if (before?.outcome === "refused") {
        log(`  ${p.name}: refused before, never re-sent`);
        continue;
      }
      if (before?.outcome === "ok") {
        log(`  ${p.name}: already ok, kept`);
        continue;
      }

      const files = p.refs.map((r) => refPath(r, dirs, outDir));
      const missing = files.find((f) => !existsSync(f));
      const base = {
        quality: EDIT_QUALITY,
        references: p.refs.length,
        formShape: p.refs.length === 1 ? "image" : "image[]",
      };
      if (missing) {
        out.edits.probes[p.name] = {
          outcome: "skipped",
          status: null,
          error: `reference image missing: ${missing}`,
          file: null,
          latencyMs: 0,
          costUsd: 0,
          ...base,
          sentWithInputFidelity: false,
        };
        log(`  ${p.name}: skipped, reference image missing (${missing})`);
        continue;
      }
      if (state.none) {
        out.edits.probes[p.name] = {
          ...state.none,
          file: null,
          latencyMs: 0,
          costUsd: 0,
          ...base,
          sentWithInputFidelity: false,
        };
        log(`  ${p.name}: ${state.none.outcome} on both endpoint styles, not sent`);
        continue;
      }

      const images = files.map((f) => ({ data: readFileSync(f), mime: mimeOf(f), name: f.split("/").pop() }));
      const prompt = fill(prompts["probe-edit"].text, { style: book.imageStyle, subject: p.subject }).trim();
      const discovering = state.style === null;
      let style = state.style ?? "deployments";
      let fid = state.inputFidelity !== "unsupported";
      let reached = false;
      let r;
      ledger.take();
      for (;;) {
        log(
          `  ${p.name}: sending ${p.refs.length} reference${p.refs.length === 1 ? "" : "s"} (${style}${fid ? ", input_fidelity high" : ""})`,
        );
        r = await imageEdit({
          cfg: config.image,
          prompt,
          images,
          quality: EDIT_QUALITY,
          style,
          extra: fid ? { input_fidelity: "high" } : {},
          ledger,
          pacer,
          fetchImpl,
          script: "probe",
          step: `edit-${p.name}`,
          sleep,
        });
        if (r.ok || r.outcome === "refused") break; // a refusal is never re-sent
        if (r.outcome === "unsupported" && fid) {
          fid = false;
          state.inputFidelity = "unsupported";
          reached = true;
          continue;
        }
        if (discovering && style === "deployments" && (r.outcome === "not-found" || r.outcome === "api-version")) {
          style = "v1";
          continue;
        }
        break;
      }
      const { cost } = ledger.take();
      const outcome = r.ok ? "ok" : r.outcome === "retryable" || r.outcome === "failed" ? "error" : r.outcome;
      if (r.ok && fid) state.inputFidelity = "supported";
      if (r.ok || r.outcome === "refused" || reached) state.style ??= style;
      if (!state.style && discovering && style === "v1" && (r.outcome === "not-found" || r.outcome === "api-version")) {
        state.none = { outcome, status: r.status, error: redactSecrets(r.error, config) };
      }

      const rec = {
        outcome,
        status: r.ok ? 200 : r.status,
        error: r.ok ? null : redactSecrets(r.error, config),
        file: null,
        latencyMs: r.latencyMs,
        costUsd: cost,
        ...base,
        formShape: r.formShape ?? base.formShape,
        sentWithInputFidelity: fid,
      };
      if (r.ok) {
        rec.file = `images/probe-${p.name}.png`;
        mkdirSync(dirs.images, { recursive: true });
        writeFileSync(join(outDir, rec.file), Buffer.from(r.b64, "base64"));
      }
      out.edits.probes[p.name] = rec;
      sync();
      log(`  ${p.name}: ${outcome}${r.ok ? ` (${rec.file})` : ` (HTTP ${r.status})`}`);
    }
  } finally {
    sync();
  }
}

// ---------------------------------------------------------------- run from the command line
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--only") {
      const list = String(args[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!list.length || list.some((s) => !STEPS.includes(s))) {
        console.error(`--only takes ${STEPS.join(",")}. Try --help.`);
        process.exit(2);
      }
      opts.only = list;
    } else if (a === "-h" || a === "--help") {
      console.log(headerComment(readFileSync(fileURLToPath(import.meta.url), "utf8")));
      process.exit(0);
    } else {
      console.error(`Unknown option ${a}. Try --help.`);
      process.exit(2);
    }
  }
  runProbes(opts).then(
    (r) => process.exit(r.exitCode),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
