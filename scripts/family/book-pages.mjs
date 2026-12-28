// Family book, Phase 1a: the page steps of one order.
//   D-plan  planMembers  Claude plans which family members appear on each personalized page
//   D       writeScenes  Claude rewrites each page's picture scene for the chosen members
//   E       drawPages    the image model draws each page from the members' character sheets
//   F       (inside drawPages) Claude vision checks every picture; up to 2 redraws, then a person looks
//   G       drawColoring the image model draws a coloring page from each page picture
// Results live in the order's work folder (never under public/) and are reused on a re-run when their
// inputs are unchanged. Every network call goes through lib.mjs (ledger, pacer, key redaction); every
// dependency is injectable for tests. A refused prompt is never sent again.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  assertSafePrompt,
  buildScenePrompt,
  callClaudeJson,
  configKeys,
  createClaude,
  createLedger,
  createPacer,
  expectsLampstand,
  imageEdit,
  LAMPSTAND_SCHEMA,
  lampstandProblems,
  loadConfig,
  loadPrompt,
  readJson,
  readQc,
  redactKeys,
  SpendCapError,
  writeJson,
} from "./lib.mjs";

// The quality check's best-effort mouse rule lives in lib.mjs.
export { readQc };

import { pickMouseSpots } from "./mouse-spot.mjs";
import {
  checkPlan,
  fallbackPlan,
  isChildAge,
  MAX_MEMBERS,
  MOUSE_SPOT_SCHEMA,
  modernPageNumbers,
  pageBudgets,
  personalizedPages,
  ROLE_LABELS,
} from "./order.mjs";
import { outfitNote, pageBadWords, profileFacts, sceneChecks } from "./profile.mjs";

const SCRIPT = "book-pages";
const SIZE = "1024x1536";
const MAX_REDRAWS = 2;
const JPEG_EXTRA = { output_format: "jpeg", output_compression: 85 };
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

// ---------------------------------------------------------------- pure checks (exported for tests)

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A modern page has "modern" in its cast; every other personalized page is historical. */
export function pageKind(page) {
  return (page.image?.cast ?? []).includes("modern") ? "modern" : "historical";
}

/** Problems with a Step D answer (empty = fine). members = all family members; v = { members, prompt, alt }. */
export function checkScene(page, members, v, profile) {
  const { hero, rolePhrase, modernBad, historicalBad } = sceneChecks(profile);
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
    if (named && hero.test(sentence) && rolePhrase.test(sentence)) {
      problems.push(`a family member must never take a hero's place: "${sentence.slice(0, 120)}"`);
    }
  }
  if (pageKind(page) === "modern") {
    const m = modernBad ? prompt.match(modernBad) : null;
    if (m) problems.push(`this is a modern page: remove "${m[0]}" (modern home today, no ancient setting)`);
  } else {
    const m = historicalBad ? prompt.match(historicalBad) : null;
    if (m) problems.push(`this is a historical page: remove "${m[0]}"`);
  }
  return problems;
}

// ---------------------------------------------------------------- helpers

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const pageLabel = (n) => (n === 0 ? "the cover" : `Page ${n}`);
const pad2 = (n) => String(n).padStart(2, "0");
const mimeOf = (file) => MIME[extname(file).toLowerCase()] ?? "image/png";
const descText = (v) => (typeof v === "string" ? v : (v?.description ?? ""));
const sameSet = (a, b) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");

function resolveDeps(deps = {}, paths) {
  const config = deps.config ?? loadConfig();
  return {
    config,
    client: deps.client ?? null,
    fetchImpl: deps.fetchImpl ?? fetch,
    ledger: deps.ledger ?? createLedger({ dir: paths.workDir, capUsd: config.spendCapUsd }),
    pacer: deps.pacer ?? createPacer(config.rpm),
    sleep: deps.sleep,
    log: deps.log ?? ((m) => console.log(m)),
    tracker: deps.tracker ?? null, // per-item progress (createProgressTracker in book.mjs); absent = none
  };
}

function claudeClient(d) {
  d.client ??= createClaude(d.config.claude);
  return d.client;
}

const refusalsFile = (paths) => join(paths.workDir, "refusals.json");
const readRefusals = (paths) => readState(refusalsFile(paths), { version: 1, requests: {} });
function recordRefusal(paths, sha, info) {
  const r = readRefusals(paths);
  r.requests = { ...(r.requests ?? {}), [sha]: info };
  writeJson(refusalsFile(paths), r);
}

/** A ledger view that adds the page number to every cost-log line. */
const forPage = (ledger, page) => ({
  reserve: (x) => ledger.reserve(x),
  spent: () => ledger.spent?.() ?? 0,
  record: (entry) => ledger.record(page === undefined ? entry : { ...entry, page }),
});

const safeMessage = (e, d) => redactKeys(String(e?.message ?? e), configKeys(d.config));

const readState = (file, empty) => (existsSync(file) ? readJson(file) : empty);

function saveImage(file, b64) {
  mkdirSync(dirname(file), { recursive: true });
  const buf = Buffer.from(b64, "base64");
  writeFileSync(file, buf);
  return buf;
}

const imageBlock = (buf, mime, label) => [
  { type: "text", text: label },
  { type: "image", source: { type: "base64", media_type: mime, data: Buffer.from(buf).toString("base64") } },
];

const personOf = (family, id) =>
  (family?.people ?? []).find((p) => p.id === id) ?? { id, name: id, role: "child", ageGroup: "adult" };
const roleLabel = (p) => ROLE_LABELS[p.role] ?? p.role;
const memberLine = (p, description) => `${p.name}, ${roleLabel(p)} (${p.ageGroup}): ${description}`;

const pageByNumber = (book, n) => (book.pages ?? []).find((p) => p.number === Number(n));
const numericKeys = (obj) =>
  Object.keys(obj ?? {})
    .map(Number)
    .sort((a, b) => a - b);

/** Picture rules of the book as bullet lines (appended to the scene prompt's system text). */
const rulesText = (book) => (book.promptRules ?? []).map((r) => `- ${r}`).join("\n");

async function claude(d, { system, content, schema, step, page }) {
  await d.pacer.wait();
  return callClaudeJson({
    client: claudeClient(d),
    model: d.config.claude.deployment,
    system,
    content,
    schema,
    ledger: forPage(d.ledger, page),
    script: SCRIPT,
    step,
  });
}

// ---------------------------------------------------------------- D-plan

const PLAN_SCHEMA = {
  type: "object",
  required: ["pages"],
  properties: {
    pages: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["number", "members"],
        properties: {
          number: { type: "integer" },
          members: { type: "array", minItems: 1, maxItems: MAX_MEMBERS, items: { type: "string" } },
        },
      },
    },
  },
};

/**
 * Plans who appears on each personalized page. One Claude call; an invalid answer is re-asked once
 * with its problems; still invalid, a deterministic fallback plan is used (source "fallback").
 * Saved to <workDir>/plan.json and reused while it is still valid, unless redo.
 */
export async function planMembers({ family, book, paths, deps, redo = false, profile }) {
  const d = resolveDeps(deps, paths);
  const people = family.people;
  const pages = personalizedPages(book);
  const numbers = pages.map((p) => p.number);
  const budgets = pageBudgets(book, people, profile);
  const modern = modernPageNumbers(book);
  const file = join(paths.workDir, "plan.json");
  const prompt = loadPrompt("member-plan", profile);

  if (!redo && existsSync(file)) {
    const saved = readJson(file);
    if (saved?.plan && !checkPlan(people, numbers, saved.plan, budgets, modern).length)
      return { plan: saved.plan, source: saved.source ?? "claude" };
  }

  const head = JSON.stringify(
    {
      people: people.map((p) => ({ id: p.id, name: p.name, role: p.role, ageGroup: p.ageGroup })),
      pages: pages.map((p) => ({
        number: p.number,
        title: p.title,
        words: p.text,
        kind: pageKind(p),
        memberBudget: budgets[p.number],
      })),
    },
    null,
    2,
  );

  // The request text of the first ask (no feedback) and of the re-ask (with the problems), built in one place.
  const requestText = (feedback) =>
    head + (feedback?.length ? `\n\nProblems with your earlier answer, fix them all:\n- ${feedback.join("\n- ")}` : "");

  const ask = async (feedback) => {
    const text = requestText(feedback);
    let v;
    try {
      v = await claude(d, { system: prompt.text, content: text, schema: PLAN_SCHEMA, step: "D-plan" });
    } catch (e) {
      if (e instanceof SpendCapError) throw e;
      return { plan: null, refused: e.code === "CLAUDE_REFUSED", problems: [safeMessage(e, d)] };
    }
    const plan = {};
    for (const entry of v.pages) plan[entry.number] = entry.members;
    return { plan, problems: checkPlan(people, numbers, plan, budgets, modern) };
  };

  // A declined plan request is remembered in refusals.json (plan.json is deleted by --redo plan).
  const requestSha = sha256(`${prompt.text}\u0000${head}`);
  let r;
  if (readRefusals(paths).requests?.[requestSha]) {
    r = { plan: null, refused: true, problems: ["the member plan request was declined before"] };
  } else {
    r = await ask([]);
    if (r.refused) recordRefusal(paths, requestSha, { step: "D-plan" });
  }
  if (r.refused) d.log("the model declined the member plan request; it is not sent again");
  else if (r.problems.length) {
    d.log(`member plan has problems (${r.problems.join("; ").slice(0, 300)}); asking once more`);
    // The re-ask carries the feedback; a declined one is remembered by a key that does not depend on the
    // feedback wording. The exact-text key of Phase 1b is still honoured when present.
    const feedback = r.problems;
    const reaskSha = sha256(`${prompt.text}\u0000${head}\u0000reask`);
    const exactSha = sha256(`${prompt.text}\u0000${requestText(feedback)}`);
    const known = readRefusals(paths).requests ?? {};
    if (known[reaskSha] || known[exactSha]) {
      d.log("the model declined the member plan re-ask before; it is not sent again");
    } else {
      r = await ask(feedback);
      if (r.refused) recordRefusal(paths, reaskSha, { step: "D-plan" });
    }
  }
  let plan = r.plan;
  let source = "claude";
  if (r.problems.length) {
    d.log(
      `member plan still has problems (${r.problems.join("; ").slice(0, 300)}); using the deterministic fallback plan`,
    );
    plan = fallbackPlan(people, numbers, budgets, modern);
    source = "fallback";
  }
  writeJson(file, { version: 1, promptVersion: prompt.version, source, plan });
  return { plan, source };
}

// ---------------------------------------------------------------- D

const SCENE_SCHEMA = {
  type: "object",
  required: ["members", "prompt", "alt"],
  properties: {
    members: { type: "array", minItems: 1, maxItems: MAX_MEMBERS, items: { type: "string" } },
    prompt: { type: "string", maxLength: 1500 },
    alt: { type: "string", maxLength: 200 },
  },
};

/** Problems with one scene answer: checkScene, the plan's members, the budget, and the forbidden words the book's own scene does not already have. */
function sceneProblems(page, people, v, planned, budget, profile) {
  const foundation = String(page.image?.prompt ?? "");
  const kind = pageKind(page);
  const dropKind = new RegExp(`^this is a ${kind} page: remove `);
  const problems = checkScene(page, people, v, profile).filter((p) => !dropKind.test(p));
  const chosen = Array.isArray(v?.members) ? v.members : [];
  if (chosen.length > budget)
    problems.push(`this page has room for at most ${budget} member(s) (you chose ${chosen.length})`);
  for (const k of people.filter((p) => isChildAge(p.ageGroup))) {
    if (!chosen.includes(k.id))
      problems.push(`${k.name ?? k.id} (${k.id}) must be in the picture: every child is on every page`);
  }
  if (!sameSet(chosen, planned))
    problems.push(
      `members must be exactly the planned ones: ${planned.join(", ")} (you chose ${chosen.join(", ") || "none"})`,
    );
  const prompt = String(v?.prompt ?? "");
  for (const w of pageBadWords(profile)) {
    if (w.kind !== kind || !w.re.test(prompt) || w.re.test(foundation)) continue;
    problems.push(
      kind === "modern"
        ? `this is a modern page: remove "${w.word}" (modern home today, no ancient setting; only what the book's own scene already shows may stay)`
        : `this is a historical page: remove "${w.word}"`,
    );
  }
  return problems;
}

/**
 * Rewrites the picture scene of every planned page for its members. Saved to <workDir>/scenes.json;
 * a page's scene is reused when its plan members, the members' description hashes and the prompt
 * version and its mouse hiding spot (picked in code from the order id and the page list) are unchanged,
 * unless redo. Throws (naming the page and the problems) when a page cannot be
 * written after one re-ask; earlier pages stay saved.
 */
export async function writeScenes({ family, book, plan, descriptions, paths, deps, redo = false, profile }) {
  const d = resolveDeps(deps, paths);
  const people = family.people;
  const budgets = pageBudgets(book, people, profile);
  const prompt = loadPrompt("page-scene", profile);
  const file = join(paths.workDir, "scenes.json");
  const saved = readState(file, { version: 1, pages: {} });
  const system = `${prompt.text}\n\nThe book's picture rules:\n${rulesText(book)}`;
  const out = {};
  // paths.workDir is orders-work/<orderId> (orderPaths in order.mjs; hosted runs use repoRoot: dir too).
  const spots = pickMouseSpots(basename(paths.workDir), numericKeys(plan), profileFacts(profile).mouseParts);
  const sceneKept = (n) => {
    const old = saved.pages?.[n];
    const planned = plan[n];
    if (redo || !old || !pageByNumber(book, n)) return false;
    const descShas = Object.fromEntries([...planned].sort().map((id) => [id, sha256(descText(descriptions?.[id]))]));
    return (
      old.promptVersion === prompt.version &&
      sameSet(old.members ?? [], planned) &&
      JSON.stringify(old.descShas) === JSON.stringify(descShas) &&
      JSON.stringify(old.mouseHidingSpot) === JSON.stringify(spots[n])
    );
  };
  d.tracker?.plan("scenes", numericKeys(plan).filter((n) => !sceneKept(n)).length);

  for (const n of numericKeys(plan)) {
    const page = pageByNumber(book, n);
    if (!page) throw new Error(`page ${n}: not in the book`);
    const planned = plan[n];
    const spot = spots[n];
    const descShas = Object.fromEntries([...planned].sort().map((id) => [id, sha256(descText(descriptions?.[id]))]));
    const old = saved.pages?.[n];
    if (
      !redo &&
      old &&
      old.promptVersion === prompt.version &&
      sameSet(old.members ?? [], planned) &&
      JSON.stringify(old.descShas) === JSON.stringify(descShas) &&
      JSON.stringify(old.mouseHidingSpot) === JSON.stringify(spot)
    ) {
      out[n] = { members: old.members, prompt: old.prompt, alt: old.alt };
      continue;
    }
    d.tracker?.begin("scenes", pageLabel(n));
    const budget = budgets[n] ?? MAX_MEMBERS;
    const others = numericKeys(plan)
      .filter((k) => k !== n)
      .map((k) => `page ${k}: ${plan[k].map((id) => personOf(family, id).name).join(", ")}`);
    const head = JSON.stringify(
      {
        page: {
          number: page.number,
          title: page.title,
          words: page.text,
          scene: page.image.prompt,
          cast: page.image.cast,
          kind: pageKind(page),
        },
        memberBudget: budget,
        mouseHidingSpot: spot,
        membersToShow: planned,
        members: people.map((p) => ({
          id: p.id,
          name: p.name,
          role: p.role,
          ageGroup: p.ageGroup,
          appearance: descText(descriptions?.[p.id]),
        })),
        membersOnOtherPages: others.length ? others : "none",
      },
      null,
      2,
    );
    const requestSha = sha256(`${system}\u0000${head}`);
    if (!redo && saved.refused?.[n]?.requestSha === requestSha) {
      throw new Error(
        `page ${n}: the model declined this scene request before and it is not sent again; change the page's members or their descriptions`,
      );
    }
    const ask = async (feedback) => {
      const text =
        head +
        (feedback?.length ? `\n\nProblems with your earlier answer, fix them all:\n- ${feedback.join("\n- ")}` : "");
      let v;
      try {
        v = await claude(d, { system, content: text, schema: SCENE_SCHEMA, step: "D", page: n });
      } catch (e) {
        if (e instanceof SpendCapError) throw e;
        return { v: null, refused: e.code === "CLAUDE_REFUSED", problems: [safeMessage(e, d)] };
      }
      return { v, problems: sceneProblems(page, people, v, planned, budget, profile) };
    };
    let r = await ask([]);
    if (r.problems.length && !r.refused) r = await ask(r.problems);
    if (r.refused) {
      saved.refused = { ...(saved.refused ?? {}), [n]: { requestSha } };
      writeJson(file, saved);
      throw new Error(`page ${n}: the model declined the scene request (${r.problems[0]}); it is not sent again`);
    }
    if (r.problems.length)
      throw new Error(`page ${n}: the picture scene could not be written (${r.problems.join("; ").slice(0, 600)})`);
    out[n] = { members: r.v.members, prompt: r.v.prompt, alt: r.v.alt };
    saved.pages[n] = { ...out[n], promptVersion: prompt.version, descShas, mouseHidingSpot: spot };
    writeJson(file, saved);
  }
  d.tracker?.end("scenes");
  return out;
}

// ---------------------------------------------------------------- picture requests

/**
 * One image edit (v1 endpoint) asking for a jpeg. A 400 parameter error about output_format is not a
 * refusal: the request is sent once more without those fields and the picture is a png. After that
 * the rest of the run (state.png) asks for png directly. Never throws for a risky-word prompt.
 */
async function sendEdit(d, state, { prompt, images, quality, step, page }) {
  const base = {
    cfg: d.config.image,
    prompt,
    images,
    quality,
    size: SIZE,
    style: "v1",
    ledger: forPage(d.ledger, page),
    pacer: d.pacer,
    fetchImpl: d.fetchImpl,
    script: SCRIPT,
    step,
    ...(d.sleep ? { sleep: d.sleep } : {}),
  };
  try {
    if (!state.png) {
      const r = await imageEdit({ ...base, extra: JPEG_EXTRA });
      if (r.ok) return { r, format: "jpeg" };
      const paramError =
        r.outcome !== "refused" &&
        r.status === 400 &&
        (r.outcome === "unsupported" || /output_(format|compression)/i.test(r.error ?? ""));
      if (!paramError) return { r, format: "jpeg" };
      state.png = true;
      d.log(`${step}: the deployment does not accept output_format; sending once without it and saving png`);
    }
    return { r: await imageEdit(base), format: "png" };
  } catch (e) {
    if (e instanceof SpendCapError || e?.code !== "RISKY_WORDS") throw e;
    return { r: { ok: false, outcome: "error", error: e.message }, format: "jpeg" };
  }
}

const ext = (format) => (format === "png" ? "png" : "jpg");

// ---------------------------------------------------------------- E and F

/** The quality check's answer. mouseSpot: a hint where the hidden mouse is, or null when no single mouse was found. lampstand: the counted Temple lampstand (code judges the count). */
export const qcSchema = (ids, profile) => ({
  type: "object",
  required: ["pass", "peopleCount", "likeness", "problems", "mouseSpot", ...(profile.lampstand ? ["lampstand"] : [])],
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
    ...(profile.lampstand ? { lampstand: LAMPSTAND_SCHEMA } : {}),
  },
});

/**
 * Draws every page of `scenes` from its members' sheets, checks it with Claude vision and redraws up to
 * 2 times at retryQuality. Results are saved to <workDir>/pages.json after each page.
 * `family` (optional) supplies names and roles; without it the member ids are used as names.
 */
export async function drawPages({
  family,
  book,
  scenes,
  sheets,
  descriptions,
  paths,
  deps,
  quality = "high",
  retryQuality = "medium",
  redo = false,
  profile,
}) {
  const d = resolveDeps(deps, paths);
  const qcPrompt = loadPrompt("quality-check", profile);
  const file = join(paths.workDir, "pages.json");
  const state = readState(file, { version: 1, pages: {} });
  const fmt = { png: false };
  const out = {};
  // The inputs one page's picture is drawn from; throws when the page or a sheet is missing.
  const inputsOf = (n) => {
    const page = pageByNumber(book, n);
    if (!page) throw new Error(`page ${n}: not in the book`);
    const sc = scenes[n];
    const ids = sc.members;
    const sheetData = {};
    for (const id of ids) {
      const f = sheets?.[id]?.file;
      if (!f || !existsSync(f)) throw new Error(`page ${n}: no character sheet for "${id}" (run the sheet step first)`);
      sheetData[id] = readFileSync(f);
    }
    const sheetShas = Object.fromEntries(ids.map((id) => [id, sha256(sheetData[id])]));
    const kind = pageKind(page);
    const familyKey = (page.image?.cast ?? []).find((c) => c === "family" || c === "modern");
    const people = ids.map((id) => personOf(family, id));
    const castOverrides = familyKey
      ? {
          [familyKey]: `THE FAMILY IN THIS PICTURE (draw exactly these people, instead of any generic family): ${people.map((p) => memberLine(p, descText(descriptions?.[p.id]))).join("; ")}`,
        }
      : {};
    const buildPrompt = (scene) =>
      `${buildScenePrompt(book, page, { castOverrides, scene })}\n\nREFERENCE IMAGES: the attached character sheets show ${people.map((p) => p.name).join(", ")}, in this order. Keep each person recognisable from their sheet, in the outfit this scene needs (${outfitNote(profile, kind)}).`;
    const promptSha = sha256(buildPrompt(sc.prompt));
    return { page, sc, ids, sheetData, sheetShas, kind, people, buildPrompt, promptSha };
  };
  // What the loop below skips (a final picture whose inputs are unchanged, or a refused prompt), so the plan counts only pages that will be drawn.
  const willSkip = (n) => {
    const old = state.pages[n];
    if (!old) return false;
    let promptSha, sheetShas;
    try {
      ({ promptSha, sheetShas } = inputsOf(n));
    } catch {
      return false;
    }
    const unchanged = old.promptSha === promptSha && JSON.stringify(old.sheetShas) === JSON.stringify(sheetShas);
    const kept =
      unchanged && !old.inProgress && Boolean((old.file && existsSync(join(paths.imagesDir, old.file))) || old.refused);
    return kept && (!redo || (old.refusedShas ?? []).includes(promptSha));
  };
  d.tracker?.plan("pages", numericKeys(scenes).filter((n) => !willSkip(n)).length);

  for (const n of numericKeys(scenes)) {
    const { page, sc, ids, sheetData, sheetShas, kind, people, buildPrompt, promptSha } = inputsOf(n);

    const old = state.pages[n];
    const refusedShas = [...(old?.refusedShas ?? [])];
    const unchanged =
      Boolean(old) && old.promptSha === promptSha && JSON.stringify(old.sheetShas) === JSON.stringify(sheetShas);
    // A record saved by a stopped run (inProgress) is never final: it is continued below.
    const kept =
      unchanged && !old.inProgress && ((old.file && existsSync(join(paths.imagesDir, old.file))) || old.refused);
    if (kept && (!redo || refusedShas.includes(promptSha))) {
      out[n] = old;
      continue;
    }
    const savedFile = unchanged && old.inProgress && old.file ? join(paths.imagesDir, old.file) : null;
    d.tracker?.begin("pages", pageLabel(n)); // one item per page: its redraws keep this index
    const resume =
      !redo && Boolean(savedFile) && existsSync(savedFile) && sha256(readFileSync(savedFile)) === old.fileSha;

    const rec = {
      file: null,
      format: "jpeg",
      attempts: 0,
      pass: false,
      needsHuman: false,
      problems: [],
      promptSha,
      sheetShas,
      refusedShas,
    };
    const images = ids.map((id) => ({
      data: sheetData[id],
      mime: mimeOf(sheets[id].file),
      name: `${id}${extname(sheets[id].file).toLowerCase() || ".png"}`,
    }));
    let scene = sc.prompt;
    // Progress of the picture on disk, saved when a stop interrupts the page (see the catch below).
    const prog = { fileSha: null, checked: false, scene: sc.prompt, nextScene: null };
    let startAttempt = 0;
    let checkOnly = false;
    if (resume) {
      Object.assign(rec, {
        file: old.file,
        format: old.format ?? "jpeg",
        attempts: old.attempts ?? 1,
        problems: old.problems ?? [],
      });
      Object.assign(prog, {
        fileSha: old.fileSha,
        checked: old.checked === true,
        scene: old.scene ?? sc.prompt,
        nextScene: old.nextScene ?? null,
      });
      if (prog.checked) {
        startAttempt = rec.attempts;
        scene = prog.nextScene ?? sc.prompt;
      } else {
        startAttempt = Math.max(0, rec.attempts - 1);
        scene = prog.scene;
        checkOnly = true;
      }
    }
    try {
      for (let attempt = startAttempt; attempt <= MAX_REDRAWS; attempt++) {
        const q = attempt === 0 ? quality : retryQuality;
        let buf;
        let name;
        if (checkOnly) {
          checkOnly = false;
          name = rec.file;
          buf = readFileSync(join(paths.imagesDir, name));
        } else {
          const prompt = buildPrompt(scene);
          const sha = sha256(prompt);
          if (refusedShas.includes(sha)) {
            rec.needsHuman = true;
            rec.refused = true;
            rec.problems = ["this picture request was declined before and is not sent again"];
            break;
          }
          const { r, format } = await sendEdit(d, fmt, { prompt, images, quality: q, step: "E", page: n });
          rec.attempts++;
          if (!r.ok) {
            rec.needsHuman = true;
            if (r.outcome === "refused") {
              refusedShas.push(sha);
              rec.refused = true;
              rec.problems = ["the image model declined this picture; it is not sent again"];
              d.log(`page ${n}: the picture request was declined; marked for a person`);
            } else {
              rec.problems = [
                `the picture could not be drawn (${r.outcome}${r.status ? ` ${r.status}` : ""}): ${redactKeys(String(r.error ?? ""), configKeys(d.config)).slice(0, 300)}`,
              ];
              d.log(`page ${n}: ${rec.problems[0]}`);
            }
            break;
          }
          name = `page-${pad2(n)}.${ext(format)}`;
          buf = saveImage(join(paths.imagesDir, name), r.b64);
          rec.file = name;
          rec.format = format;
          Object.assign(prog, { fileSha: sha256(buf), checked: false, scene, nextScene: null });
        }

        // Step F
        let qc;
        try {
          const head = JSON.stringify(
            {
              page: { number: page.number, title: page.title, words: page.text, kind },
              requestedScene: scene,
              members: people.map((p) => ({ id: p.id, name: p.name, role: p.role, ageGroup: p.ageGroup })),
            },
            null,
            2,
          );
          const content = [
            { type: "text", text: head },
            ...imageBlock(buf, mimeOf(name), "The picture to check:"),
            ...ids.flatMap((id, i) =>
              imageBlock(sheetData[id], mimeOf(sheets[id].file), `Character sheet of ${people[i].name} (id ${id}):`),
            ),
          ];
          qc = await claude(d, { system: qcPrompt.text, content, schema: qcSchema(ids, profile), step: "F", page: n });
        } catch (e) {
          if (e instanceof SpendCapError) throw e;
          rec.needsHuman = true;
          rec.mouseSpot = null; // this picture was not checked: no hint from an earlier picture
          rec.problems = [`the quality check could not run: ${safeMessage(e, d).slice(0, 300)}`];
          d.log(`page ${n}: ${rec.problems[0]}`);
          break;
        }
        const checked = readQc(qc);
        // The lampstand is counted by the model and judged here: a wrong or missing one fails the picture even when the model said pass.
        const lamp = profile.lampstand ? lampstandProblems(qc?.lampstand, { expected: expectsLampstand(page) }) : [];
        if (lamp.length) {
          checked.pass = false;
          checked.problems = [...checked.problems, ...lamp];
        }
        rec.lampstand =
          qc?.lampstand && typeof qc.lampstand.present === "boolean"
            ? { present: qc.lampstand.present, branches: qc.lampstand.branches ?? null }
            : null;
        rec.pass = checked.pass;
        rec.problems = checked.problems;
        rec.mouseSpot = checked.mouseSpot;
        prog.checked = true;
        d.log(`page ${n} attempt ${attempt + 1} (${q}): quality check ${rec.pass ? "pass" : "fail"}`);
        if (rec.pass) break;
        if (attempt === MAX_REDRAWS) {
          rec.needsHuman = true;
          break;
        }
        const fixes = checked.problems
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
        prog.nextScene = scene;
      }
    } catch (e) {
      // A stop (spend cap or any error) after at least one picture exists: keep the progress, then stop.
      if (rec.file) {
        state.pages[n] = {
          ...rec,
          inProgress: true,
          fileSha: prog.fileSha,
          checked: prog.checked,
          scene: prog.scene,
          nextScene: prog.nextScene,
        };
        writeJson(file, state);
      }
      throw e;
    }
    state.pages[n] = rec;
    writeJson(file, state);
    out[n] = rec;
  }
  d.tracker?.end("pages");
  return out;
}

// ---------------------------------------------------------------- G

/**
 * One coloring page per page picture whose foundation page has a coloring entry (not the cover).
 * The picture is the only reference. Saved to <workDir>/coloring.json with the sha256 of the picture
 * it was drawn from; reused only while that picture is unchanged, unless redo. A refused picture is
 * never sent again. Pages that could not be drawn are left out of the result (and logged).
 */
export async function drawColoring({ book, pages, paths, deps, quality = "medium", redo = false, profile }) {
  const d = resolveDeps(deps, paths);
  const prompt = loadPrompt("coloring", profile);
  let checkPrompt = null;
  const file = join(paths.workDir, "coloring.json");
  const state = readState(file, { version: 1, pages: {} });
  const fmt = { png: false };
  const out = {};
  const text = `${prompt.text}\n\nSTYLE: ${book.coloringStyle}`;

  /** Counts the lampstand of one coloring page with Claude vision; returns the problems (never throws except a spend stop). */
  async function checkLampstand(buf, name, n) {
    checkPrompt ??= loadPrompt("lampstand-check", profile);
    try {
      const content = [
        { type: "text", text: "Count the lampstand in this coloring page." },
        ...imageBlock(buf, mimeOf(name), "The picture to check:"),
      ];
      const answer = await claude(d, {
        system: checkPrompt.text,
        content,
        schema: LAMPSTAND_SCHEMA,
        step: "G-check",
        page: n,
      });
      return lampstandProblems(answer, { expected: true });
    } catch (e) {
      if (e instanceof SpendCapError) throw e;
      return [`the lampstand check could not run: ${safeMessage(e, d).slice(0, 200)}`];
    }
  }

  const wantsLampstandCheck = (n, foundation) =>
    profile.lampstand && (pages[n]?.lampstand?.present === true || expectsLampstand(foundation));

  const coloringKept = (n) => {
    const picture = pages[n]?.file;
    const foundation = pageByNumber(book, n);
    if (!picture || !foundation?.coloring) return true;
    const pictureFile = join(paths.imagesDir, picture);
    if (!existsSync(pictureFile)) return false;
    const old = state.pages[n];
    if (!old || old.pictureSha !== sha256(readFileSync(pictureFile))) return false;
    if (old.refused) return true;
    const wantCheck = wantsLampstandCheck(n, foundation);
    return (
      Boolean(old.file && existsSync(join(paths.coloringDir, old.file))) &&
      !redo &&
      !(wantCheck && old.lampstandPending)
    );
  };
  d.tracker?.plan("coloring", numericKeys(pages).filter((n) => !coloringKept(n)).length);

  for (const n of numericKeys(pages)) {
    const picture = pages[n]?.file;
    const foundation = pageByNumber(book, n);
    if (!picture || !foundation?.coloring) continue;
    const pictureFile = join(paths.imagesDir, picture);
    if (!existsSync(pictureFile)) throw new Error(`page ${n}: the picture ${picture} is missing`);
    const data = readFileSync(pictureFile);
    const pictureSha = sha256(data);
    const old = state.pages[n];
    const sameInput = Boolean(old) && old.pictureSha === pictureSha;
    if (sameInput && old.refused) {
      d.log(`page ${n}: the coloring page was declined before; not sent again`);
      continue;
    }
    // Only a coloring page drawn in this run is checked (or one whose check a stopped run did not finish).
    const wantCheck = wantsLampstandCheck(n, foundation);
    const kept = sameInput && old.file && existsSync(join(paths.coloringDir, old.file)) && !redo;
    if (kept && !(wantCheck && old.lampstandPending)) {
      out[n] = {
        file: old.file,
        format: old.format,
        ...(old.needsHuman ? { needsHuman: true, problems: old.problems ?? [] } : {}),
      };
      continue;
    }

    d.tracker?.begin("coloring", pageLabel(n));
    let name, format;
    if (kept) {
      ({ file: name, format } = old);
    } else {
      const { r, format: f } = await sendEdit(d, fmt, {
        prompt: text,
        images: [{ data, mime: mimeOf(picture), name: picture }],
        quality,
        step: "G",
        page: n,
      });
      if (!r.ok) {
        state.pages[n] = {
          pictureSha,
          ...(r.outcome === "refused" ? { refused: true } : {}),
          error: redactKeys(String(r.error ?? ""), configKeys(d.config)).slice(0, 300),
        };
        writeJson(file, state);
        d.log(`page ${n}: the coloring page ${r.outcome === "refused" ? "was declined" : "could not be drawn"}`);
        continue;
      }
      format = f;
      name = `coloring-${pad2(n)}.${ext(format)}`;
      saveImage(join(paths.coloringDir, name), r.b64);
      state.pages[n] = { file: name, format, pictureSha, ...(wantCheck ? { lampstandPending: true } : {}) };
      writeJson(file, state);
    }
    if (!wantCheck) {
      out[n] = { file: name, format };
      continue;
    }

    // G-check: count the lampstand; one redraw with the problem as a fix note; still wrong -> a person looks.
    let problems = await checkLampstand(readFileSync(join(paths.coloringDir, name)), name, n);
    if (problems.length) {
      d.log(`page ${n}: the coloring page's lampstand is wrong (${problems[0]}); drawing it once more`);
      const fixes = problems
        .filter((p) => {
          try {
            assertSafePrompt(p);
            return true;
          } catch {
            return false;
          }
        })
        .join(" ")
        .slice(0, 400);
      const { r, format: f } = await sendEdit(d, fmt, {
        prompt: `${text}\n\nFix these problems from the last try: ${fixes || "the lampstand must keep exactly the seven branches of the picture."}`,
        images: [{ data, mime: mimeOf(picture), name: picture }],
        quality,
        step: "G",
        page: n,
      });
      if (r.ok) {
        const again = `coloring-${pad2(n)}.${ext(f)}`;
        const buf = saveImage(join(paths.coloringDir, again), r.b64);
        const previous = name;
        name = again;
        format = f;
        problems = await checkLampstand(buf, name, n);
        // Removed only after the re-check, so a spend stop there leaves the record pointing at a file that exists.
        if (previous !== name) rmSync(join(paths.coloringDir, previous), { force: true });
      }
    }
    const rec = { file: name, format, pictureSha, lampstandChecked: true };
    if (problems.length) {
      rec.needsHuman = true;
      rec.problems = problems;
      d.log(`page ${n}: the coloring page's lampstand still looks wrong; marked for a person`);
    }
    state.pages[n] = rec;
    writeJson(file, state);
    out[n] = { file: name, format, ...(rec.needsHuman ? { needsHuman: true, problems } : {}) };
  }
  d.tracker?.end("coloring");
  return out;
}
