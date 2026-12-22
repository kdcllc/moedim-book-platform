#!/usr/bin/env node
// Family book, Phase 0 step c: makes 3 personalized pages (4 "Stories We Love", 14 "Safe in the Caves",
// 19 "A Great Miracle") for the synthetic family and writes family-test/results/pages.json with the
// time and cost per page and mode.
//
// Usage:
//   npm run family:pages -- --dry-run                 # print the planned calls and the estimate; call nothing, write nothing
//   npm run family:pages                              # DESCRIBED mode (+ REFERENCE when the probes allowed it)
//   npm run family:pages -- --modes described,reference --pages 4,14,19 --quality high
//
// Options
//   --dry-run          plan only (no network, no writes)
//   --modes a,b        described and/or reference (default: described, plus reference when probes.json
//                      says referenceModeAllowed; asking for reference when it is not allowed is skipped)
//   --pages 4,14,19    which book pages (default 4,14,19)
//   --quality <q>      low, medium or high: the quality of the first page picture (default high)
//   -h, --help         this text
//
// Needs family-test/fixtures/family.json (npm run family:fixtures) and family-test/results/probes.json
// (npm run family:probe). Settings are read by scripts/family/lib.mjs (.env or environment); the spend
// cap (FAMILY_SPEND_CAP) is enforced before every call.
//
// Steps per mode: C character sheet per member, D page prompt (Claude, once, shared by the modes),
// E page picture, F quality check (Claude vision; up to 2 regenerations at the preview quality, a
// refusal is never retried), then a consistency score per member. DESCRIBED mode sends only written
// descriptions to the image model; photos reach it only in REFERENCE mode.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths } from "../book-paths.mjs";
import { headerComment } from "../book-utils.mjs";
import {
  assertSafePrompt,
  buildScenePrompt,
  callClaudeJson,
  configKeys,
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
  readQc,
  redactKeys,
  SpendCapError,
  writeJson,
} from "./lib.mjs";
import { MAX_MEMBERS, MOUSE_SPOT_SCHEMA } from "./order.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SIZE = "1024x1536";
const PROMPT_NAMES = ["character-sheet", "page-scene", "quality-check", "consistency"];
const MODE_NAMES = ["described", "reference"];

// ---------------------------------------------------------------- pure checks (exported for tests)

const HERO = /\b(?:Judah|Mattathias|priests?|Yeshua)\b/i;
const ROLE_PHRASE =
  /\b(?:as|is)\s+(?:a\s+|the\s+)?(?:Judah|Mattathias|priests?|Yeshua)\b|\bplaying\b|\bdressed as\b|\bin place of\b/i;
const MODERN_PAGE_BAD = /\bBC\b|165|\bTemple\b|\bJudea\b|Greek soldier/i;
const HISTORICAL_PAGE_BAD = /\bmodern\b|\btoday\b|\bhanukkiyah\b/i;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A modern page has "modern" in its cast; every other personalized page is historical. */
export function pageKind(page) {
  return (page.image?.cast ?? []).includes("modern") ? "modern" : "historical";
}

/** Problems with a Step D answer (empty = fine). members = all family members; v = { members, prompt, alt }. */
export function checkScene(page, members, v) {
  const problems = [];
  const ids = new Set(members.map((m) => m.id));
  const chosen = Array.isArray(v?.members) ? v.members : [];
  if (chosen.length < 1 || chosen.length > MAX_MEMBERS)
    problems.push(`choose between 1 and ${MAX_MEMBERS} members (you chose ${chosen.length})`);
  for (const id of chosen)
    if (!ids.has(id)) problems.push(`"${id}" is not a member id (use only: ${[...ids].join(", ")})`);
  if (new Set(chosen).size !== chosen.length) problems.push("a member is listed twice");
  const prompt = String(v?.prompt ?? "");
  try {
    assertSafePrompt(prompt);
  } catch (e) {
    problems.push(e.message);
  }
  const names = chosen.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean);
  for (const sentence of prompt.split(/(?<=[.!?])\s+/)) {
    const named = names.find((n) => new RegExp(`\\b${escapeRe(n)}\\b`, "i").test(sentence));
    if (named && HERO.test(sentence) && ROLE_PHRASE.test(sentence)) {
      problems.push(`a family member must never take a hero's place: "${sentence.slice(0, 120)}"`);
    }
  }
  if (pageKind(page) === "modern") {
    const m = prompt.match(MODERN_PAGE_BAD);
    if (m) problems.push(`this is a modern page: remove "${m[0]}" (modern home today, no ancient setting)`);
  } else {
    const m = prompt.match(HISTORICAL_PAGE_BAD);
    if (m) problems.push(`this is a historical page: remove "${m[0]}"`);
  }
  return problems;
}

/** Problems with the member choice across all pages (every member appears, children appear most). */
export function checkCoverage(members, choices) {
  const count = Object.fromEntries(members.map((m) => [m.id, 0]));
  for (const ids of Object.values(choices)) for (const id of ids) if (id in count) count[id]++;
  const problems = [];
  const missing = members.filter((m) => !count[m.id]).map((m) => m.name);
  if (missing.length) problems.push(`these members appear on no page: ${missing.join(", ")}`);
  const kids = members.filter((m) => m.ageGroup === "child").map((m) => count[m.id]);
  const adults = members.filter((m) => m.ageGroup !== "child").map((m) => count[m.id]);
  if (kids.length && adults.length && Math.min(...kids) < Math.max(...adults))
    problems.push("the children must appear most (each child on at least as many pages as any adult)");
  return problems;
}

// ---------------------------------------------------------------- helpers

function sections(text) {
  const out = {};
  let name = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^## (\S+)\s*$/);
    if (m) {
      name = m[1];
      out[name] = [];
    } else if (name) out[name].push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join("\n").trim()]));
}

function fill(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ""));
}

const pad = (n) => String(n).padStart(2, "0");
const b64Block = (buf, label) => [
  { type: "text", text: label },
  { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(buf).toString("base64") } },
];

function saveImage(file, b64) {
  mkdirSync(dirname(file), { recursive: true });
  const buf = Buffer.from(b64, "base64");
  writeFileSync(file, buf);
  return buf;
}

/** Planned cost of one mode, from the lib's price estimates. */
export function planMode({ mode, members, pageCount, model, quality, retryQuality, withScenes }) {
  const claude = (i, o) => estimateClaudeCost({ inputTokens: i, outputTokens: o, model });
  const refsPerPage = 2;
  const sheetCalls = members.length;
  const sheetCost =
    sheetCalls * estimateImageCost({ quality: retryQuality, size: SIZE, inputImages: mode === "reference" ? 1 : 0 });
  const sceneCalls = withScenes ? pageCount : 0;
  const sceneCost = sceneCalls * claude(3500, 700);
  const pageCost = pageCount * estimateImageCost({ quality, size: SIZE, inputImages: refsPerPage });
  const qcOne = claude(1500 * (1 + refsPerPage) + 1500, 400);
  const qcCost = pageCount * qcOne;
  const consCalls = 1;
  const consCost = claude(1500 * (pageCount + members.length) + 800, 500);
  const expected = sheetCost + sceneCost + pageCost + qcCost + consCost;
  const retryCost =
    pageCount * 2 * (estimateImageCost({ quality: retryQuality, size: SIZE, inputImages: refsPerPage }) + qcOne);
  return {
    expected,
    worst: expected + retryCost,
    lines: [
      `${sheetCalls} character sheet image(s) at ${retryQuality}${mode === "reference" ? " (image edits with fixture images)" : ""}`,
      ...(sceneCalls ? [`${sceneCalls} page prompt call(s) to Claude (shared by the modes)`] : []),
      `${pageCount} page picture(s) at ${quality} (image edit with sheets when allowed, else generate)`,
      `${pageCount} quality check(s) to Claude (vision), up to ${pageCount * 2} regenerations at ${retryQuality}`,
      `${consCalls} consistency call to Claude (vision)`,
    ],
  };
}

// ---------------------------------------------------------------- main

/**
 * Runs the test pages. deps may override { config, ledger, pacer, fetchImpl, client, log, book } (and sleep).
 * Returns { exitCode, results } (results is null for a dry run or when inputs are missing).
 */
export async function runPages({
  dryRun = false,
  modes = null,
  pages = [4, 14, 19],
  quality = "high",
  retryQuality = "medium",
  deps = {},
} = {}) {
  const log = deps.log ?? console.log;
  const config = deps.config ?? loadConfig();
  const outDir = config.outDir;
  const dirs = paths(outDir);
  const safe = (text) => redactKeys(text ?? "", configKeys(config));

  const familyFile = join(dirs.fixtures, "family.json");
  const probesFile = join(dirs.results, "probes.json");
  if (!existsSync(familyFile)) {
    log(`family.json not found in ${dirs.fixtures}. Run first: npm run family:fixtures`);
    return { exitCode: 1, results: null };
  }
  if (!existsSync(probesFile)) {
    log(`probes.json not found in ${dirs.results}. Run first: npm run family:probe`);
    return { exitCode: 1, results: null };
  }
  const family = readJson(familyFile);
  const probes = readJson(probesFile);
  const book = deps.book ?? readJson(bookPaths(REPO_ROOT).bookFile);
  const members = family.members ?? [];
  const pageObjs = [];
  for (const n of pages) {
    const p = book.pages.find((x) => x.number === n);
    if (!p) {
      log(`The book has no page ${n}.`);
      return { exitCode: 2, results: null };
    }
    pageObjs.push(p);
  }

  // Which modes run.
  const refAllowed = probes.referenceModeAllowed === true;
  const asked = modes ?? ["described", ...(refAllowed ? ["reference"] : [])];
  const runModes = [];
  const skipped = {};
  for (const m of MODE_NAMES) {
    if (!asked.includes(m)) continue;
    if (m === "reference" && !refAllowed) {
      skipped.reference = `referenceModeAllowed=false`;
      log(
        `Skipping REFERENCE mode: probes.json says referenceModeAllowed is false (the photo edit probe did not succeed). It is never forced.`,
      );
    } else runModes.push(m);
  }
  if (!refAllowed && !skipped.reference) skipped.reference = "referenceModeAllowed=false";

  const model = config.claude.deployment;
  const endpointStyle = probes.edits?.endpointStyle ?? "none";
  const canEdit = endpointStyle === "deployments" || endpointStyle === "v1";
  const extra = probes.edits?.inputFidelity === "supported" ? { input_fidelity: "high" } : {};
  const pageEditAllowed = canEdit && probes.illustratedReferencesAllowed === true;
  const multiRef = probes.multiReferenceAllowed === true;

  // ---- plan and estimate
  const plans = runModes.map((mode, i) => ({
    mode,
    ...planMode({ mode, members, pageCount: pageObjs.length, model, quality, retryQuality, withScenes: i === 0 }),
  }));
  const expected = plans.reduce((s, p) => s + p.expected, 0);
  const worst = plans.reduce((s, p) => s + p.worst, 0);
  const ledger = deps.ledger ?? createLedger({ dir: outDir, capUsd: config.spendCapUsd });
  const spent = ledger.spent?.() ?? 0;
  const remaining = config.spendCapUsd - spent;
  const printPlan = () => {
    for (const p of plans) {
      log(`${p.mode.toUpperCase()} mode:`);
      for (const l of p.lines) log(`  - ${l}`);
      log(`  estimate $${p.expected.toFixed(2)} (up to $${p.worst.toFixed(2)} with every retry)`);
    }
    log(
      `Pages ${pages.join(", ")} · ${members.length} members · Claude ${model} · page quality ${quality}, sheets/retries ${retryQuality}`,
    );
    log(
      `Estimated total $${expected.toFixed(2)} (up to $${worst.toFixed(2)}); spent so far $${spent.toFixed(2)}, cap $${config.spendCapUsd}, remaining $${remaining.toFixed(2)}.`,
    );
  };
  if (dryRun) {
    log("Dry run: nothing is called or written.");
    printPlan();
    if (!runModes.length) log("No mode to run.");
    return { exitCode: 0, results: null };
  }
  if (!runModes.length) {
    log("No mode to run.");
    return { exitCode: 1, results: null };
  }
  printPlan();
  if (expected > remaining) {
    log(
      `The estimate $${expected.toFixed(2)} does not fit under the remaining cap $${remaining.toFixed(2)}. Raise FAMILY_SPEND_CAP or run fewer pages or modes.`,
    );
    return { exitCode: 1, results: null };
  }
  if (!deps.client && !config.claude.apiKey) {
    log(
      "No Claude key: ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY; see .env.example).",
    );
    return { exitCode: 1, results: null };
  }
  if (!deps.fetchImpl && !config.image.apiKey) {
    log(
      "No image key: AZURE_IMAGE_API_KEY is not set (AZURE_API_KEY is no longer read: rename that line in .env; see .env.example).",
    );
    return { exitCode: 1, results: null };
  }

  {
    const m = (!deps.client && missingClaudeSetting(config)) || (!deps.fetchImpl && missingImageSetting(config));
    if (m) {
      log(m);
      return { exitCode: 1, results: null };
    }
  }

  const client = deps.client ?? createClaude(config.claude);
  const pacer = deps.pacer ?? createPacer(config.rpm);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleepOpt = deps.sleep ? { sleep: deps.sleep } : {};

  // Totals per mode: every ledger record is counted for the mode that is running.
  let totals = null;
  const tracked = {
    reserve: (x) => ledger.reserve(x),
    spent: () => ledger.spent?.() ?? 0,
    record(entry) {
      ledger.record(entry);
      if (!totals) return;
      totals.costUsd += Number(entry.costUsd) || 0;
      if (entry.kind === "claude") totals.claudeCalls++;
      else totals.images++;
      if (entry.outcome === "refused") totals.refusals++;
    },
  };
  const costNow = () => totals?.costUsd ?? 0;

  const prompts = Object.fromEntries(PROMPT_NAMES.map((n) => [n, loadPrompt(n)]));
  const rulesText = (book.promptRules ?? []).map((r) => `- ${r}`).join("\n");
  const byId = Object.fromEntries(members.map((m) => [m.id, m]));
  const describe = (m) => probes.appearance?.[m.id]?.description || m.look || "";
  const memberLine = (m) => `${m.name}, ${m.role} (${m.ageGroup}): ${describe(m)}`;

  const results = {
    version: 1,
    ranAt: new Date().toISOString(),
    promptVersions: Object.fromEntries(PROMPT_NAMES.map((n) => [n, prompts[n].version])),
    modes: {},
  };
  const resultsFile = join(dirs.results, "pages.json");
  const save = () => writeJson(resultsFile, results);

  const claude = (system, content, schema, step) =>
    callClaudeJson({ client, model, system, content, schema, ledger: tracked, script: "pages", step });

  const image = async (kind, args) => {
    const common = {
      cfg: config.image,
      ledger: tracked,
      pacer,
      fetchImpl,
      script: "pages",
      size: SIZE,
      ...sleepOpt,
      ...args,
    };
    const t0 = costNow();
    let r;
    try {
      r = kind === "edit" ? await imageEdit({ ...common, style: endpointStyle, extra }) : await imageGenerate(common);
    } catch (e) {
      if (e instanceof SpendCapError) throw e;
      r = { ok: false, outcome: "error", error: safe(e.message), latencyMs: 0 };
    }
    if (!r.ok && (r.outcome === "retryable" || r.outcome === "failed")) r = { ...r, outcome: "error" };
    return { ...r, costUsd: costNow() - t0 || r.costUsd || 0 };
  };

  let scenes = null; // Step D result per page number, shared by the modes
  const warnings = [];

  // ---- Step D: page prompts (Claude), once
  async function stepScenes() {
    const system = `${prompts["page-scene"].text}\n\nThe book's picture rules:\n${rulesText}`;
    const schema = {
      type: "object",
      required: ["members", "prompt", "alt"],
      properties: {
        members: { type: "array", minItems: 1, maxItems: MAX_MEMBERS, items: { type: "string" } },
        prompt: { type: "string", maxLength: 1500 },
        alt: { type: "string", maxLength: 200 },
      },
    };
    const out = {};
    const ask = async (page, feedback) => {
      const others = Object.entries(out)
        .filter(([, v]) => v.members)
        .map(([n, v]) => `page ${n}: ${v.members.map((id) => byId[id]?.name).join(", ")}`);
      const text =
        JSON.stringify(
          {
            page: {
              number: page.number,
              title: page.title,
              words: page.text,
              scene: page.image.prompt,
              cast: page.image.cast,
              kind: pageKind(page),
            },
            members: members.map((m) => ({
              id: m.id,
              name: m.name,
              role: m.role,
              ageGroup: m.ageGroup,
              appearance: describe(m),
            })),
            membersChosenOnOtherPages: others.length ? others : "none yet",
            pagesInTotal: pages,
          },
          null,
          2,
        ) +
        (feedback?.length ? `\n\nProblems with your earlier answer, fix them all:\n- ${feedback.join("\n- ")}` : "");
      try {
        const v = await claude(system, text, schema, "scene");
        return { v, problems: checkScene(page, members, v) };
      } catch (e) {
        if (e instanceof SpendCapError || e.code === "CLAUDE_REFUSED") throw e;
        return { v: null, problems: [safe(e.message)] };
      }
    };
    const solve = async (page, extraFeedback = []) => {
      let r = await ask(page, extraFeedback);
      if (r.problems.length) r = await ask(page, [...extraFeedback, ...r.problems]);
      return r;
    };
    for (const page of pageObjs) {
      let r;
      try {
        r = await solve(page);
      } catch (e) {
        if (e instanceof SpendCapError) throw e;
        r = { v: null, problems: [`the model declined (${safe(e.message)})`] };
      }
      out[page.number] = r.problems.length
        ? { failed: `step D: ${r.problems.join("; ").slice(0, 600)}` }
        : { members: r.v.members, prompt: r.v.prompt, alt: r.v.alt };
    }
    // Coverage across the pages (only meaningful for the full set of three).
    const good = Object.fromEntries(
      Object.entries(out)
        .filter(([, v]) => v.members)
        .map(([n, v]) => [n, v.members]),
    );
    if (pageObjs.length >= 3 && Object.keys(good).length === pageObjs.length) {
      let cover = checkCoverage(members, good);
      if (cover.length) {
        const current = Object.entries(good)
          .map(([n, ids]) => `page ${n}: ${ids.join(", ")}`)
          .join("; ");
        for (const page of pageObjs) {
          const feedback = [`across all pages: ${cover.join("; ")}. Currently chosen: ${current}`];
          try {
            const r = await solve(page, feedback);
            if (!r.problems.length) {
              out[page.number] = { members: r.v.members, prompt: r.v.prompt, alt: r.v.alt };
              good[page.number] = r.v.members;
            }
          } catch (e) {
            if (e instanceof SpendCapError) throw e;
          }
        }
        cover = checkCoverage(members, good);
        if (cover.length) warnings.push(`member choice after one re-ask: ${cover.join("; ")}`);
      }
    }
    return out;
  }

  // ---- one mode
  async function runMode(mode, first) {
    const t0 = Date.now();
    totals = { images: 0, claudeCalls: 0, costUsd: 0, wallMs: 0, refusals: 0 };
    const res = { sheets: {}, pages: {}, consistency: null, totals };
    results.modes[mode] = res;
    const imgDir = join(dirs.images, mode);
    const rel = (f) => `images/${mode}/${f}`;
    const sheetData = {}; // id -> Buffer of the approved sheet
    try {
      // Step C: character sheets
      const sheetPrompt = prompts["character-sheet"].text;
      const sec = sections(sheetPrompt);
      for (const m of members) {
        const note = mode === "reference" ? sec["reference-note"] : sec["described-note"];
        const prompt = `${fill(sec.common, { style: book.imageStyle, name: m.name, role: m.role, ageGroup: m.ageGroup, description: describe(m) })}\n\n${note}`;
        const via = mode === "reference" ? "edit" : "generate";
        let r;
        if (via === "edit") {
          const photos = (m.photos ?? []).map((f) => ({
            data: readFileSync(join(dirs.fixtures, f)),
            mime: "image/png",
            name: f,
          }));
          r = photos.length
            ? await image("edit", { prompt, images: photos, quality: retryQuality, step: "sheet" })
            : { ok: false, outcome: "error", error: "no fixture image for this member", latencyMs: 0, costUsd: 0 };
        } else {
          r = await image("generate", { prompt, quality: retryQuality, step: "sheet" });
        }
        const entry = {
          ok: r.ok,
          ...(r.ok ? { file: rel(`sheet-${m.id}.png`) } : {}),
          via,
          latencyMs: r.latencyMs ?? 0,
          costUsd: r.costUsd ?? 0,
          outcome: r.ok ? "ok" : r.outcome,
        };
        if (!r.ok) entry.error = safe(r.error).slice(0, 500);
        if (r.ok) sheetData[m.id] = saveImage(join(imgDir, `sheet-${m.id}.png`), r.b64);
        res.sheets[m.id] = entry;
        log(`[${mode}] sheet ${m.id}: ${entry.outcome} (${entry.latencyMs} ms, $${entry.costUsd.toFixed(3)})`);
      }
      save();

      // Step D (once)
      if (!scenes) {
        scenes = await stepScenes();
        log(
          `page prompts: ${Object.entries(scenes)
            .map(([n, v]) => `p${n} ${v.members ? v.members.join("+") : "FAILED"}`)
            .join(", ")}`,
        );
      }

      // Steps E and F
      for (const page of pageObjs) {
        const sc = scenes[page.number];
        const key = String(page.number);
        if (!sc.members) {
          res.pages[key] = {
            members: [],
            prompt: null,
            alt: null,
            via: null,
            attempts: [],
            final: null,
            needsHuman: true,
            failed: sc.failed,
          };
          continue;
        }
        const chosen = sc.members.map((id) => byId[id]);
        const refIds = sc.members.filter((id) => sheetData[id]);
        const useEdit = pageEditAllowed && (refIds.length <= 1 || multiRef) && refIds.length > 0;
        const via = useEdit ? "edit" : "generate";
        const familyKey = (page.image.cast ?? []).find((c) => c === "family" || c === "modern");
        const castOverrides = familyKey
          ? {
              [familyKey]: `THE FAMILY IN THIS PICTURE (draw exactly these people, instead of any generic family): ${chosen.map(memberLine).join("; ")}`,
            }
          : {};
        const basePrompt = (scene) => {
          let p = buildScenePrompt(book, page, { castOverrides, scene });
          if (useEdit)
            p += `\n\nREFERENCE IMAGES: the attached character sheets show ${refIds.map((id) => byId[id].name).join(", ")}, in this order. Keep each person recognisable from their sheet, in the outfit this scene needs (${pageKind(page) === "modern" ? "modern clothing" : "Judean clothing of about 165 BC"}).`;
          return p;
        };
        const entry = {
          members: sc.members,
          prompt: sc.prompt,
          alt: sc.alt,
          via,
          attempts: [],
          final: null,
          needsHuman: false,
        };
        res.pages[key] = entry;
        const finalRel = rel(`p${pad(page.number)}.png`);
        let scene = sc.prompt;
        for (let attempt = 0; attempt <= 2; attempt++) {
          const q = attempt === 0 ? quality : retryQuality;
          const c0 = costNow();
          const prompt = basePrompt(scene);
          const refs = refIds.map((id) => ({ data: sheetData[id], mime: "image/png", name: `sheet-${id}.png` }));
          const r = useEdit
            ? await image("edit", { prompt, images: refs, quality: q, step: "page" })
            : await image("generate", { prompt, quality: q, step: "page" });
          const at = {
            quality: q,
            outcome: r.ok ? "ok" : r.outcome,
            qc: null,
            latencyMs: r.latencyMs ?? 0,
            costUsd: 0,
          };
          entry.attempts.push(at);
          if (!r.ok) {
            at.error = safe(r.error).slice(0, 500);
            at.costUsd = costNow() - c0;
            entry.needsHuman = true; // refused or failed: never retried
            break;
          }
          const png = saveImage(join(imgDir, `p${pad(page.number)}.png`), r.b64);
          entry.final = finalRel;
          // Step F
          try {
            at.qc = await qualityCheck(page, sc, chosen, refIds, png, sheetData, scene);
          } catch (e) {
            if (e instanceof SpendCapError) {
              at.costUsd = costNow() - c0;
              throw e;
            }
            at.outcome = e.code === "CLAUDE_REFUSED" ? "qc-refused" : "qc-error";
            at.error = safe(e.message).slice(0, 500);
            at.costUsd = costNow() - c0;
            entry.needsHuman = true;
            break;
          }
          at.costUsd = costNow() - c0;
          log(`[${mode}] page ${page.number} attempt ${attempt + 1} (${q}): qc ${at.qc.pass ? "pass" : "fail"}`);
          if (at.qc.pass) break;
          if (attempt === 2) {
            entry.needsHuman = true;
            break;
          }
          const fixes = at.qc.problems
            .filter((p) => {
              try {
                assertSafePrompt(p);
                return true;
              } catch {
                return false;
              }
            })
            .join(" ")
            .slice(0, 600);
          scene = `${sc.prompt} Fix these problems from the last try: ${fixes || "match the scene and the character sheets more closely."}`;
        }
        save();
      }

      // Consistency
      const used = [
        ...new Set(
          Object.values(res.pages)
            .filter((p) => p.final)
            .flatMap((p) => p.members),
        ),
      ].filter((id) => byId[id]);
      const finals = pageObjs.filter((p) => res.pages[String(p.number)]?.final);
      if (finals.length && used.length) {
        try {
          res.consistency = await consistency(mode, used, finals, sheetData, imgDir);
        } catch (e) {
          if (e instanceof SpendCapError) throw e;
          res.consistency = { perMember: {}, notes: "", error: safe(e.message).slice(0, 500) };
        }
      }
    } finally {
      res.totals.wallMs = Date.now() - t0;
      res.totals.costUsd = Number(res.totals.costUsd.toFixed(4));
      totals = null;
    }
  }

  async function qualityCheck(page, sc, chosen, refIds, png, sheetData, scene) {
    const ids = chosen.map((m) => m.id);
    const schema = {
      type: "object",
      required: ["pass", "peopleCount", "likeness", "problems", "mouseSpot"],
      properties: {
        pass: { type: "boolean" },
        peopleCount: { type: "integer", minimum: 0, maximum: 30 },
        likeness: {
          type: "object",
          required: ids,
          properties: Object.fromEntries(ids.map((id) => [id, { type: "integer", minimum: 1, maximum: 5 }])),
        },
        problems: { type: "array", items: { type: "string" } },
        mouseSpot: MOUSE_SPOT_SCHEMA,
      },
    };
    const head = JSON.stringify(
      {
        page: { number: page.number, title: page.title, words: page.text, kind: pageKind(page) },
        requestedScene: scene,
        members: chosen.map((m) => ({ id: m.id, name: m.name, role: m.role, ageGroup: m.ageGroup })),
      },
      null,
      2,
    );
    const content = [
      { type: "text", text: head },
      ...b64Block(png, "The picture to check:"),
      ...refIds.flatMap((id) => b64Block(sheetData[id], `Character sheet of ${byId[id].name} (id ${id}):`)),
    ];
    const qc = await claude(prompts["quality-check"].text, content, schema, "qc");
    return { ...qc, ...readQc(qc) }; // the hidden mouse is best-effort (lib.mjs readQc)
  }

  async function consistency(mode, ids, finals, sheetData, imgDir) {
    const schema = {
      type: "object",
      required: ["perMember", "notes"],
      properties: {
        perMember: {
          type: "object",
          required: ids,
          properties: Object.fromEntries(ids.map((id) => [id, { type: "integer", minimum: 1, maximum: 5 }])),
        },
        notes: { type: "string" },
      },
    };
    const content = [
      {
        type: "text",
        text: `Family members: ${ids.map((id) => `${byId[id].name} (id ${id}, ${byId[id].role})`).join("; ")}`,
      },
      ...ids
        .filter((id) => sheetData[id])
        .flatMap((id) => b64Block(sheetData[id], `Character sheet of ${byId[id].name} (id ${id}):`)),
      ...finals.flatMap((p) =>
        b64Block(
          readFileSync(join(imgDir, `p${pad(p.number)}.png`)),
          `Page ${p.number} (${p.title}), showing: ${results.modes[mode].pages[String(p.number)].members.map((id) => byId[id].name).join(", ")}:`,
        ),
      ),
    ];
    return claude(prompts.consistency.text, content, schema, "consistency");
  }

  // ---- run
  let exitCode = 0;
  try {
    for (let i = 0; i < runModes.length; i++) await runMode(runModes[i], i === 0);
  } catch (e) {
    if (e instanceof SpendCapError) {
      results.stopped = safe(e.message);
      log(`Stopped: ${safe(e.message)}. Partial results are written.`);
      exitCode = 1;
    } else {
      results.stopped = safe(e.message);
      log(`Failed: ${safe(e.message)}. Partial results are written.`);
      exitCode = 1;
    }
  }
  Object.assign(results.modes, Object.fromEntries(Object.entries(skipped).map(([k, v]) => [k, { skipped: v }])));
  if (warnings.length) results.warnings = warnings;
  save();
  log(`Wrote ${resultsFile}`);
  for (const [mode, r] of Object.entries(results.modes)) {
    if (r.totals)
      log(
        `${mode}: ${r.totals.images} images, ${r.totals.claudeCalls} Claude calls, $${r.totals.costUsd.toFixed(2)}, ${Math.round(r.totals.wallMs / 1000)} s, ${r.totals.refusals} refusals; needs a human: ${
          Object.entries(r.pages)
            .filter(([, p]) => p.needsHuman)
            .map(([n]) => n)
            .join(", ") || "none"
        }`,
      );
  }
  const attempted = Object.values(results.modes).flatMap((r) => Object.values(r.pages ?? {}));
  if (attempted.length && attempted.every((p) => p.needsHuman)) {
    log("Every page needs a person to look at it.");
    exitCode = 1;
  }
  return { exitCode, results };
}

// ---------------------------------------------------------------- CLI

function parseArgs(args) {
  const opts = {};
  const need = (i, name) => {
    if (i >= args.length || args[i].startsWith("-")) throw new Error(`${name} needs a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--modes") {
      opts.modes = need(++i, a)
        .split(",")
        .map((s) => s.trim());
      for (const m of opts.modes)
        if (!MODE_NAMES.includes(m)) throw new Error(`unknown mode "${m}" (described, reference)`);
    } else if (a === "--pages") {
      opts.pages = need(++i, a)
        .split(",")
        .map((s) => Number(s.trim()));
      if (opts.pages.some((n) => !Number.isInteger(n) || n < 1))
        throw new Error("--pages takes page numbers, e.g. 4,14,19");
    } else if (a === "--quality") {
      opts.quality = need(++i, a);
      if (!["low", "medium", "high"].includes(opts.quality)) throw new Error("--quality is low, medium or high");
    } else throw new Error(`unknown option ${a}`);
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
    console.error(`${e.message}. Try --help.`);
    process.exit(2);
  }
  runPages(opts).then(
    (r) => process.exit(r.exitCode),
    (e) => {
      console.error(redactKeys(e.message, configKeys(loadConfig())));
      process.exit(1);
    },
  );
}
