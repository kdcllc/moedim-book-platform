// Book engine: character sheets, page pictures and coloring pages for one project folder.
// The folder is laid out like the storage area "books" (docs/family-book/book-engine.md, Storage):
//   <dir>/draft/sheets/<castId>-<hash8>.png        character sheets
//   <dir>/draft/art/images|coloring/<stem>.png     full-size masters
//   <dir>/draft/images/<stem>.jpg, draft/coloring/<stem>.png   reader copies, 400 KB or less
// `image.file` of a page is the reader copy name (images/<name> in book.json); its master has the same
// stem with ".png". Names carry the first 8 hex digits of the sha256 of the picture, so a redo is a new name.
//
// Every function returns { status, changes, spentUsd, warnings, refused, skipped }:
//   status   "done" | "stopped: spend cap"
//   changes  a partial project (cast items or pages, item by item) for the caller to merge
//   refused  items that could not be drawn ({ page } or { castId }, outcome, message); the others go on
// `deps.onItem(change)` is called as soon as one item is finished (file written), before the next call.
// Plain Node, no Azure: the clients are lib.mjs functions with an injectable fetchImpl and Claude client.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RISKY_WORDS, textHash } from "../book-utils.mjs";
import {
  assertSafePrompt,
  callClaudeJson,
  configKeys,
  createClaude,
  createLedger,
  createPacer,
  estimateImageCost,
  expectsLampstand,
  imageEdit,
  imageGenerate,
  LAMPSTAND_SCHEMA,
  lampstandProblems,
  loadConfig,
  redactKeys,
  SpendCapError,
} from "../family/lib.mjs";
import { makeReaderCopies } from "../family/reader-copies.mjs";
import { WORDS_RULE } from "./setup.mjs";

const SCRIPT = "engine-pictures";
const ENGINE_PROMPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "engine");
const SIZE = "1024x1536";
const MEDIA_KEY = "media_type"; // the Messages API wire name, kept out of the naming rule

const COLORING_PROMPT = `Turn the attached picture into a black-and-white line drawing for children to color.

Keep exactly the same scene, the same people and the same composition as the picture: the same faces, hair, clothes, objects and setting, in the same places.

Draw clean, closed outlines of even thickness in black on a pure white background, so every shape can be colored in. Use no shading, no gray, no color, no hatching and no filled areas. Make the shapes large and simple, with a calm, uncluttered background. Leave a white margin all around. Show no text, letters or numbers anywhere.`;

const CHECK_SCHEMA = {
  type: "object",
  required: ["peopleCount", "writing", "lampstand", "problems"],
  properties: {
    peopleCount: { type: "integer", minimum: 0, maximum: 60 },
    writing: { type: "boolean" },
    lampstand: LAMPSTAND_SCHEMA,
    problems: { type: "array", items: { type: "string" } },
  },
};

// ---------------------------------------------------------------- small helpers

const sha8 = (data) => createHash("sha256").update(data).digest("hex").slice(0, 8);
const pad2 = (n) => String(n).padStart(2, "0");
const safeMessage = (e, d) => redactKeys(String(e?.message ?? e), configKeys(d.config));

/** Writes to a temporary name in the same folder, then renames: a stopped run never leaves half a file. */
function atomicWrite(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function loadEnginePrompt(name) {
  const file = join(ENGINE_PROMPTS, `${name}.md`);
  if (!existsSync(file)) throw new Error(`prompt file not found: ${file}`);
  const raw = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const nl = raw.indexOf("\n");
  const first = nl < 0 ? raw : raw.slice(0, nl);
  if (!/^version:\s*\d+\s*$/.test(first)) throw new Error(`prompt file ${file} must start with "version: <n>"`);
  return (nl < 0 ? "" : raw.slice(nl + 1)).replace(/^\n+/, "");
}

function layout(dir) {
  const draft = join(dir, "draft");
  return {
    draft,
    sheets: join(draft, "sheets"),
    masterImages: join(draft, "art", "images"),
    masterColoring: join(draft, "art", "coloring"),
    images: join(draft, "images"),
    coloring: join(draft, "coloring"),
    readerCopiesFile: join(draft, "reader-copies.json"),
  };
}

/** The `paths` shape scripts/family/reader-copies.mjs reads. */
function copyPaths(l) {
  return {
    workDir: l.draft,
    imagesDir: l.images,
    coloringDir: l.coloring,
    masterImagesDir: l.masterImages,
    masterColoringDir: l.masterColoring,
    readerCopiesFile: l.readerCopiesFile,
  };
}

function resolveDeps(deps = {}, dir, capUsd) {
  const config = deps.config ?? loadConfig();
  return {
    config,
    client: deps.client ?? null,
    fetchImpl: deps.fetchImpl ?? fetch,
    sleep: deps.sleep,
    ledger: deps.ledger ?? createLedger({ dir: layout(dir).draft, capUsd, capSetting: "capUsd" }),
    pacer: deps.pacer ?? createPacer(config.rpm || Number(process.env.REQUESTS_PER_MINUTE) || 10),
    log: deps.log ?? (() => {}),
    onItem: deps.onItem ?? null,
  };
}

const imageArgs = (d, step, extra) => ({
  cfg: d.config.image,
  quality: d.quality,
  size: SIZE,
  ledger: d.ledger,
  pacer: d.pacer,
  fetchImpl: d.fetchImpl,
  script: SCRIPT,
  step,
  ...(d.sleep ? { sleep: d.sleep } : {}),
  ...extra,
});

/**
 * One image call. Returns { buf } or { failure: { outcome, message } }. The cap is checked before the call
 * (and again inside lib.mjs); a SpendCapError is thrown to the caller.
 */
async function callImage(d, { step, prompt, references }) {
  d.ledger.reserve(estimateImageCost({ quality: d.quality, size: SIZE, inputImages: references.length }));
  let r;
  try {
    r =
      references.length > 0
        ? // Edits work only on /openai/v1/images/edits for the image model in use (ROADMAP, correction 1),
          // as in the family pipeline; generations stay on the deployments route.
          await imageEdit(imageArgs(d, step, { prompt, images: references, style: "v1" }))
        : await imageGenerate(imageArgs(d, step, { prompt }));
  } catch (e) {
    if (e instanceof SpendCapError) throw e;
    return { failure: { outcome: e?.code === "RISKY_WORDS" ? "refused" : "error", message: safeMessage(e, d) } };
  }
  if (!r.ok) return { failure: { outcome: r.outcome, message: String(r.error ?? "").slice(0, 300) } };
  return { buf: Buffer.from(r.b64, "base64") };
}

/** Prompt text: the base is checked for risky words first; the admin's note is added after that check. */
function withNote(base, note) {
  assertSafePrompt(base);
  const n = String(note ?? "").trim();
  return n ? `${base}\n\nNOTE: ${n}` : base;
}

function wanted(list, value) {
  return !Array.isArray(list) || list.length === 0 || list.includes(value);
}

function newResult() {
  return { status: "done", changes: {}, spentUsd: 0, warnings: [], refused: [], skipped: [] };
}

function finish(res, d, start) {
  res.spentUsd = Math.max(0, d.ledger.spent() - start);
  return res;
}

function emit(res, d, key, item) {
  res.changes[key] = [...(res.changes[key] ?? []), item];
  d.onItem?.({ [key]: [item] });
}

// ---------------------------------------------------------------- sheets

/**
 * Draws a character sheet for each cast member that has none (or whose file is gone), or for the named
 * `cast` ids with `redo`. A replaced sheet is kept as previousSheet; the new one needs approval again.
 * Sheets are plain generations (no reference pictures) and have no reader copy.
 */
export async function drawSheets(
  { project, dir, cast, redo = false, note, capUsd = Infinity, quality = "medium" },
  deps,
) {
  const d = { ...resolveDeps(deps, dir, capUsd), quality };
  const l = layout(dir);
  const res = newResult();
  const start = d.ledger.spent();
  const template = loadEnginePrompt("sheet");
  const style = project.style?.imageStyle ?? "";
  try {
    for (const member of project.cast ?? []) {
      if (!wanted(cast, member.id)) continue;
      const have = member.sheet && existsSync(join(l.sheets, member.sheet));
      if (have && !(redo && Array.isArray(cast) && cast.includes(member.id))) continue;
      const base = template
        .replaceAll("{{style}}", style)
        .replaceAll("{{id}}", member.id)
        .replaceAll("{{description}}", member.description ?? "");
      let prompt;
      try {
        prompt = withNote(base, note);
      } catch (e) {
        res.refused.push({ castId: member.id, outcome: "refused", message: safeMessage(e, d) });
        continue;
      }
      const out = await callImage(d, { step: "sheet", prompt, references: [] });
      if (out.failure) {
        res.refused.push({ castId: member.id, ...out.failure });
        d.log(`cast ${member.id}: the sheet could not be drawn (${out.failure.outcome})`);
        continue;
      }
      const name = `${member.id}-${sha8(out.buf)}.png`;
      atomicWrite(join(l.sheets, name), out.buf);
      emit(res, d, "cast", {
        id: member.id,
        sheet: name,
        sheetApproved: false,
        previousSheet: member.sheet && member.sheet !== name ? member.sheet : (member.previousSheet ?? null),
      });
    }
  } catch (e) {
    if (!(e instanceof SpendCapError)) throw e;
    res.status = "stopped: spend cap";
  }
  return finish(res, d, start);
}

// ---------------------------------------------------------------- pictures

function pageSheets(project, page, l) {
  const ids = page.scene?.cast ?? [];
  const out = [];
  for (const id of ids) {
    const m = (project.cast ?? []).find((c) => c.id === id);
    if (!m?.sheet || !m.sheetApproved) continue;
    const file = join(l.sheets, m.sheet);
    if (existsSync(file)) out.push({ data: readFileSync(file), mime: "image/png", name: m.sheet });
  }
  return out;
}

/**
 * Prompt rules are written for the scene writer, so a rule may name the words to avoid. The image model never needs
 * such a rule: the engine's own "Never use the words ..." sentence is taken out of a rule first; a whole rule that holds a risky word is left out of sheet and picture prompts (never one sentence of
 * it, because the next sentence may depend on it). Design, "Image prompts".
 */
export function imageRules(rules) {
  return (rules ?? [])
    .map((r) => String(r).replaceAll(WORDS_RULE, "").replace(/\s+/g, " ").trim())
    .filter((r) => r !== "" && !RISKY_WORDS.some((w) => w.test(r)));
}

function scenePrompt(project, page) {
  const cast = (page.scene.cast ?? [])
    .map((id) => (project.cast ?? []).find((c) => c.id === id))
    .filter(Boolean)
    .map((c) => `${c.id}: ${c.description ?? ""}`)
    .join("\n");
  const rules = imageRules(project.style?.promptRules).join("\n");
  return [`STYLE: ${project.style?.imageStyle ?? ""}`, rules, cast, `SCENE: ${page.scene.prompt}`]
    .filter((s) => s !== "")
    .join("\n\n");
}

/** Claude vision check of one picture. Returns the problems; a check that cannot run is a warning, never a stop (but a spend stop is). */
async function checkPicture(d, project, page, buf) {
  const expected = page.scene.cast?.length ?? 0;
  const lamp = project.checks?.lampstand === true && expectsLampstand({ image: { prompt: page.scene.prompt } });
  d.client ??= createClaude(d.config.claude);
  try {
    await d.pacer.wait();
    const answer = await callClaudeJson({
      client: d.client,
      model: d.config.claude.deployment,
      system: loadEnginePrompt("picture-check"),
      content: [
        {
          type: "text",
          text: `Scene: ${page.scene.prompt}\nPeople the scene names: ${expected}\nCheck this picture.`,
        },
        { type: "image", source: { type: "base64", [MEDIA_KEY]: "image/png", data: buf.toString("base64") } },
      ],
      schema: CHECK_SCHEMA,
      ledger: { reserve: (x) => d.ledger.reserve(x), record: (e) => d.ledger.record({ ...e, page: page.number }) },
      script: SCRIPT,
      step: "check",
    });
    // Only the listed checks cause a redraw; the model's other free-form problems are warnings.
    const problems = [];
    const notes = answer.problems.map((p) => String(p));
    if (expected > 0 && answer.peopleCount < expected)
      problems.push(`the picture shows ${answer.peopleCount} people; the scene names ${expected}`);
    if (answer.writing) problems.push("the picture has writing, letters or numbers in it; it must have none");
    if (lamp) problems.push(...lampstandProblems(answer.lampstand, { expected: true }));
    return { problems, notes };
  } catch (e) {
    if (e instanceof SpendCapError) throw e;
    return { problems: [], notes: [], unchecked: `the check could not run: ${safeMessage(e, d).slice(0, 200)}` };
  }
}

/** Saves the master and its reader copy for page picture or coloring page `stem`. Returns the reader file name. */
async function saveWithCopy(l, kind, stem, buf, d) {
  const group = kind === "image" ? "images" : "coloring";
  const masterDir = kind === "image" ? l.masterImages : l.masterColoring;
  const master = `${stem}.png`;
  atomicWrite(join(masterDir, master), buf);
  try {
    const out = await makeReaderCopies({
      paths: copyPaths(l),
      [group]: { 0: master },
      log: d.log,
    });
    return out[group][0];
  } catch (e) {
    rmSync(join(masterDir, master), { force: true });
    throw e;
  }
}

/**
 * Draws the page pictures that are missing or stale (words changed since the picture), or the named `pages`
 * with `redo`. The approved sheets of the cast on the page are the reference images (an edit call); a page
 * with no sheet to show uses plain generation. Each picture is saved first, then checked (people, writing,
 * lampstand where the book has `checks.lampstand` and the scene names one); a failed check is redrawn once and the redraw saved as a second change,
 * then kept with a warning. Other free-form problems of the check are warnings only.
 */
export async function drawPictures(
  { project, dir, pages, redo = false, note, capUsd = Infinity, quality = "medium" },
  deps,
) {
  const d = { ...resolveDeps(deps, dir, capUsd), quality };
  const l = layout(dir);
  const res = newResult();
  const start = d.ledger.spent();
  try {
    for (const page of project.pages ?? []) {
      const n = page.number;
      if (!wanted(pages, n)) continue;
      if (!page.scene) {
        res.skipped.push({ page: n, reason: "no scene" });
        continue;
      }
      const img = page.image;
      const present = img?.file && existsSync(join(l.images, img.file));
      const stale = present && img.forText !== textHash(page);
      const named = Array.isArray(pages) && pages.includes(n);
      if (present && !stale && !(redo && named)) continue;

      let prompt;
      try {
        prompt = withNote(scenePrompt(project, page), note);
      } catch (e) {
        res.refused.push({ page: n, outcome: "refused", message: safeMessage(e, d) });
        continue;
      }
      const references = pageSheets(project, page, l);
      const out = await callImage(d, { step: "picture", prompt, references });
      if (out.failure) {
        res.refused.push({ page: n, ...out.failure });
        d.log(`page ${n}: the picture could not be drawn (${out.failure.outcome})`);
        continue;
      }
      // A finished picture is saved (files and change) before its check starts: a crash loses only the call in flight.
      // `previous` is always the picture the admin had before this run, never a try of this run.
      const previous = img?.file ? img.file : (img?.previous ?? null);
      const keep = async (buf) => {
        const file = await saveWithCopy(l, "image", `p${pad2(n)}-${sha8(buf)}`, buf, d);
        emit(res, d, "pages", {
          number: n,
          image: {
            file,
            accepted: false,
            previous: previous !== file ? previous : (img?.previous ?? null),
            forText: textHash(page),
          },
        });
      };
      try {
        await keep(out.buf);
      } catch (e) {
        if (e instanceof SpendCapError) throw e;
        res.refused.push({ page: n, outcome: "error", message: safeMessage(e, d).slice(0, 300) });
        continue;
      }
      try {
        let verdict = await checkPicture(d, project, page, out.buf);
        const notes = [...verdict.notes];
        if (verdict.problems.length > 0) {
          const fix = `${prompt}\n\nFIX: ${verdict.problems.join(" ")}`;
          const again = await callImage(d, { step: "picture-redraw", prompt: fix, references });
          if (again.buf) {
            await keep(again.buf);
            verdict = await checkPicture(d, project, page, again.buf);
            notes.push(...verdict.notes);
          }
          if (verdict.problems.length > 0)
            res.warnings.push({ page: n, message: `kept after one redraw; ${verdict.problems.join("; ")}` });
        }
        for (const note of notes) res.warnings.push({ page: n, message: note });
        if (verdict.unchecked) res.warnings.push({ page: n, message: verdict.unchecked });
      } catch (e) {
        if (!(e instanceof SpendCapError)) throw e;
        res.warnings.push({ page: n, message: "kept without a full check: spend cap reached" });
        throw e;
      }
    }
  } catch (e) {
    if (!(e instanceof SpendCapError)) throw e;
    res.status = "stopped: spend cap";
  }
  return finish(res, d, start);
}

// ---------------------------------------------------------------- coloring

/**
 * Draws the coloring pages that are missing or stale (the picture changed), or the named `pages` with
 * `redo`. The accepted picture's master is the only reference. The cover (first page) has none.
 */
export async function drawColoring(
  { project, dir, pages, redo = false, note, capUsd = Infinity, quality = "medium" },
  deps,
) {
  const d = { ...resolveDeps(deps, dir, capUsd), quality };
  const l = layout(dir);
  const res = newResult();
  const start = d.ledger.spent();
  const cover = project.pages?.[0]?.number;
  try {
    for (const page of project.pages ?? []) {
      const n = page.number;
      if (!wanted(pages, n) || n === cover) continue;
      const img = page.image;
      if (!img?.file || !img.accepted) {
        res.skipped.push({ page: n, reason: "the picture is not accepted" });
        continue;
      }
      const masterFile = join(l.masterImages, img.file.replace(/\.[^.]+$/, ".png"));
      if (!existsSync(masterFile)) {
        res.skipped.push({ page: n, reason: "the picture master is missing" });
        continue;
      }
      const col = page.coloring;
      const present = col?.file && existsSync(join(l.coloring, col.file));
      const stale = present && col.forImage !== img.file;
      const named = Array.isArray(pages) && pages.includes(n);
      if (present && !stale && !(redo && named)) continue;

      let prompt;
      try {
        prompt = withNote(`${COLORING_PROMPT}\n\nSTYLE: ${project.style?.coloringStyle ?? ""}`, note);
      } catch (e) {
        res.refused.push({ page: n, outcome: "refused", message: safeMessage(e, d) });
        continue;
      }
      const reference = { data: readFileSync(masterFile), mime: "image/png", name: img.file };
      const out = await callImage(d, { step: "coloring", prompt, references: [reference] });
      if (out.failure) {
        res.refused.push({ page: n, ...out.failure });
        d.log(`page ${n}: the coloring page could not be drawn (${out.failure.outcome})`);
        continue;
      }
      let file;
      try {
        file = await saveWithCopy(l, "coloring", `p${pad2(n)}-${sha8(out.buf)}`, out.buf, d);
      } catch (e) {
        res.refused.push({ page: n, outcome: "error", message: safeMessage(e, d).slice(0, 300) });
        continue;
      }
      emit(res, d, "pages", {
        number: n,
        coloring: {
          file,
          previous: col?.file && col.file !== file ? col.file : (col?.previous ?? null),
          forImage: img.file,
        },
      });
    }
  } catch (e) {
    if (!(e instanceof SpendCapError)) throw e;
    res.status = "stopped: spend cap";
  }
  return finish(res, d, start);
}
