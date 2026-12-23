// Family book, Phase 1a: the per-person steps of one order.
//   A  checkPhotos    Claude vision checks each photo (usable? problems? apparent age group)
//   B  describePeople Claude vision writes an editable appearance description per person
//   C  makeSheets     the image model draws one character sheet per person (a modern and a period
//                     outfit of the book's profile, front and 3/4 view)
// Each person ends in REFERENCE mode (photos sent to the image model as references) or DESCRIBED
// mode (text only; photos never reach the image model). Results live in the order's work folder
// (never under public/) and are reused on a re-run.
//
// Never identifies anyone, stores no face embeddings, copies no photo anywhere. Every network call
// goes through lib.mjs (ledger, pacer, key redaction); every dependency is injectable for tests.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import {
  assertSafePrompt,
  callClaudeJson,
  configKeys,
  createClaude,
  createLedger,
  createPacer,
  imageEdit,
  imageGenerate,
  loadConfig,
  loadPrompt,
  readJson,
  redactKeys,
  writeJson,
} from "./lib.mjs";
import { HANUKKAH_PROFILE, unshield } from "./profile.mjs";

const SCRIPT = "book-people";
const SIZE = "1024x1536";
const AGE_GUESSES = ["child-2-5", "child-6-9", "child-10-13", "teen", "adult", "older-adult", "unknown"];
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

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
    ageGroupGuess: { type: "string", enum: AGE_GUESSES },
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
    apparentAgeGroup: { type: "string", enum: AGE_GUESSES },
  },
};

// ---------------------------------------------------------------- helpers

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const mimeOf = (file) => MIME[extname(file).toLowerCase()] ?? "image/png";
const peopleOf = (family) => family?.people ?? [];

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

const fill = (text, vars) => text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ""));

/** Fills in the defaults of deps. Nothing is created that a test injected. */
function resolveDeps(deps = {}, paths) {
  const config = deps.config ?? loadConfig();
  return {
    config,
    client: deps.client ?? null, // created on first use (needs a key)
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

/** A ledger view that adds the person id to every cost-log line. */
const forPerson = (ledger, person) => ({
  reserve: (x) => ledger.reserve(x),
  spent: () => ledger.spent?.() ?? 0,
  record: (entry) => ledger.record({ ...entry, person }),
});

const safeMessage = (e, d) => redactKeys(String(e?.message ?? e), configKeys(d.config));

function imageBlock(file) {
  return {
    type: "image",
    source: { type: "base64", media_type: mimeOf(file), data: readFileSync(file).toString("base64") },
  };
}

const checksFile = (paths) => join(paths.workDir, "photo-checks.json");

function loadChecks(paths) {
  const f = checksFile(paths);
  return existsSync(f) ? readJson(f) : {};
}

/** Declined Claude requests, keyed by the sha256 of the exact request: <workDir>/refusals.json (never touched by --redo). */
const refusalsFile = (paths) => join(paths.workDir, "refusals.json");
const readRefusals = (paths) =>
  existsSync(refusalsFile(paths)) ? readJson(refusalsFile(paths)) : { version: 1, requests: {} };
const wasRefused = (paths, sha) => Boolean(readRefusals(paths).requests?.[sha]);
function recordRefusal(paths, sha, info) {
  const r = readRefusals(paths);
  r.requests = { ...(r.requests ?? {}), [sha]: info };
  writeJson(refusalsFile(paths), r);
}
const isRefusal = (e) => e?.code === "CLAUDE_REFUSED";

// ---------------------------------------------------------------- Step A

/**
 * One Claude vision call per photo. Existing entries (same file path) are reused unless redo.
 * Throws (naming the id) before any call when a person has no photo at all.
 */
export async function checkPhotos({ family, photos, paths, deps, redo = false }) {
  const d = resolveDeps(deps, paths);
  const people = peopleOf(family);
  for (const p of people) {
    if (!photos?.[p.id]?.length)
      throw new Error(`${p.id}: no photos found (add 1 to 3 .jpg or .png files to photos/${p.id}/)`);
  }
  const prompt = loadPrompt("photo-check");
  const saved = loadChecks(paths);
  const out = {};
  // A photo is checked when it is new (or redo) and its request was not refused before (the loop skips those).
  const willCheck = (p, file) => {
    if (!redo && (saved[p.id] ?? []).some((e) => e.file === file)) return false;
    const text = `Check this picture. The person is described by the family as ${p.ageGroup}.`;
    return !wasRefused(paths, sha256(`${prompt.text}\u0000${sha256(readFileSync(file))}\u0000${text}`));
  };
  d.tracker?.plan("photos", people.filter((p) => photos[p.id].some((f) => willCheck(p, f))).length);
  for (const p of people) {
    const list = [];
    const before = saved[p.id] ?? [];
    let began = false;
    const progress = () => {
      // keep the not yet re-checked entries of this person until their turn comes
      saved[p.id] = [
        ...list,
        ...before.filter((e) => photos[p.id].includes(e.file) && !list.some((x) => x.file === e.file)),
      ];
      writeJson(checksFile(paths), saved);
    };
    for (const file of photos[p.id]) {
      const old = before.find((e) => e.file === file);
      if (old && !redo) {
        list.push(old);
        continue;
      }
      const data = readFileSync(file);
      const text = `Check this picture. The person is described by the family as ${p.ageGroup}.`;
      const requestSha = sha256(`${prompt.text}\u0000${sha256(data)}\u0000${text}`);
      if (wasRefused(paths, requestSha)) {
        list.push({ file, usable: false, problems: ["declined"], ageGroupGuess: "unknown" });
        d.log(`${p.id}: the model declined to check ${file} before; it is not sent again (this photo is not used)`);
        progress();
        continue;
      }
      if (!began) {
        began = true;
        d.tracker?.begin("photos", p.name || p.id);
      }
      const content = [
        { type: "image", source: { type: "base64", media_type: mimeOf(file), data: data.toString("base64") } },
        { type: "text", text },
      ];
      await d.pacer.wait();
      let r;
      try {
        r = await callClaudeJson({
          client: claudeClient(d),
          model: d.config.claude.deployment,
          system: prompt.text,
          content,
          schema: PHOTO_SCHEMA,
          ledger: forPerson(d.ledger, p.id),
          script: SCRIPT,
          step: "A",
        });
      } catch (e) {
        if (isRefusal(e)) {
          recordRefusal(paths, requestSha, { step: "A", person: p.id });
          progress();
        }
        throw e;
      }
      list.push({ file, usable: r.usable, problems: r.problems, ageGroupGuess: r.ageGroupGuess });
      progress(); // saved after each photo: a stopped run keeps its work
    }
    out[p.id] = list;
    saved[p.id] = list;
    writeJson(checksFile(paths), saved);
    if (!list.some((e) => e.usable))
      d.log(
        `${p.id}: no usable photo (${[...new Set(list.flatMap((e) => e.problems))].join(", ") || "none judged usable"}); this person continues in described mode`,
      );
  }
  d.tracker?.end("photos");
  return out;
}

// ---------------------------------------------------------------- mode

/** "reference" when the person's mode is not "described" and at least one photo is usable, else "described". */
export function chooseMode(person, checks) {
  const list = Array.isArray(checks) ? checks : (checks?.[person?.id] ?? []);
  return person?.mode !== "described" && list.some((e) => e.usable) ? "reference" : "described";
}

// ---------------------------------------------------------------- Step B

const readDescriptions = (paths) => (existsSync(paths.descriptionsFile) ? readJson(paths.descriptionsFile) : {});

/**
 * One Claude vision call per person with all their usable photos (all photos when none is usable).
 * An existing entry is never overwritten unless redo: the family may have edited the text.
 */
export async function describePeople({ family, photos, checks, paths, deps, redo = false }) {
  const d = resolveDeps(deps, paths);
  const prompt = loadPrompt("appearance");
  const saved = readDescriptions(paths);
  const out = {};
  d.tracker?.plan("descriptions", peopleOf(family).filter((p) => redo || !saved[p.id]?.description).length);
  for (const p of peopleOf(family)) {
    const have = saved[p.id];
    if (have?.description && !redo) {
      out[p.id] = have.description;
      continue;
    }
    d.tracker?.begin("descriptions", p.name || p.id);
    const usable = (checks?.[p.id] ?? []).filter((e) => e.usable).map((e) => e.file);
    const files = usable.length ? usable : (photos?.[p.id] ?? []);
    if (!files.length) throw new Error(`${p.id}: no photos to describe`);
    const base = [
      ...files.map(imageBlock),
      { type: "text", text: `Describe this person (${p.role}, ${p.ageGroup}) for the illustrator.` },
    ];
    const ask = async (content) => {
      await d.pacer.wait();
      return callClaudeJson({
        client: claudeClient(d),
        model: d.config.claude.deployment,
        system: prompt.text,
        content,
        schema: APPEARANCE_SCHEMA,
        ledger: forPerson(d.ledger, p.id),
        script: SCRIPT,
        step: "B",
      });
    };
    const requestSha = sha256(
      [prompt.text, ...files.map((f) => sha256(readFileSync(f))), base.at(-1).text].join("\u0000"),
    );
    if (wasRefused(paths, requestSha)) {
      throw new Error(
        `${p.id}: the model declined to describe this person before and it is not sent again; change the person's photos, role or age group`,
      );
    }
    let r;
    let problem;
    try {
      r = await ask(base);
      problem = unsafeProblem(r.description);
      if (problem) {
        r = await ask([
          ...base,
          {
            type: "text",
            text: `Your first description had this problem: ${problem}. Write it again without those words, in kind, gentle language.`,
          },
        ]);
        problem = unsafeProblem(r.description);
        if (problem) throw new Error(`${p.id}: the appearance description is not usable (${problem})`);
      }
    } catch (e) {
      if (!isRefusal(e)) throw e;
      recordRefusal(paths, requestSha, { step: "B", person: p.id });
      throw new Error(
        `${p.id}: the model declined to describe this person (not sent again); change the person's photos, role or age group`,
        { cause: e },
      );
    }
    out[p.id] = r.description;
    saved[p.id] = { description: r.description, edited: false };
    writeJson(paths.descriptionsFile, saved);
  }
  d.tracker?.end("descriptions");
  return out;
}

function unsafeProblem(text) {
  try {
    assertSafePrompt(text);
    return null;
  } catch (e) {
    return e.message;
  }
}

// ---------------------------------------------------------------- Step C

const wanted = (redo, id) => redo === true || (Array.isArray(redo) && redo.includes(id));

/**
 * One character sheet per person at <sheetsDir>/<id>.png with <id>.json recording its inputs.
 * A refused or failed REFERENCE edit is never re-sent: the person falls back to one text-only sheet.
 */
export async function makeSheets({
  family,
  photos,
  checks,
  descriptions,
  book,
  paths,
  deps,
  quality = "medium",
  redo = false,
  profile = HANUKKAH_PROFILE,
}) {
  const d = resolveDeps(deps, paths);
  const sec = sections(loadPrompt("character-sheet", profile, { shield: true }).text);
  const out = {};
  // The people whose sheet is kept as it is are not counted: they are not worked on in this run.
  const sheetKept = (p) => {
    const description = descriptions?.[p.id];
    const png = join(paths.sheetsDir, `${p.id}.png`),
      metaF = join(paths.sheetsDir, `${p.id}.json`);
    if (!description || wanted(redo, p.id) || !existsSync(png) || !existsSync(metaF)) return false;
    try {
      const m = readJson(metaF);
      const mode = chooseMode(p, checks);
      const refs =
        mode === "reference"
          ? (checks[p.id] ?? []).filter((e) => e.usable).map((e) => sha256(readFileSync(e.file)))
          : [];
      return (
        m.descriptionSha === sha256(description) &&
        m.requestedMode === mode &&
        JSON.stringify(m.photoShas ?? []) === JSON.stringify(refs) &&
        Boolean(m.sheetSha)
      );
    } catch {
      return false;
    }
  };
  d.tracker?.plan("sheets", peopleOf(family).filter((p) => !sheetKept(p)).length);
  for (const p of peopleOf(family)) {
    const description = descriptions?.[p.id];
    if (!description) throw new Error(`${p.id}: no appearance description (run step B first)`);
    const unsafe = unsafeProblem(description);
    if (unsafe)
      throw new Error(`${p.id}: the appearance description is not usable (${unsafe}); edit it in descriptions.json`);
    const wantMode = chooseMode(p, checks);
    const refFiles = wantMode === "reference" ? (checks[p.id] ?? []).filter((e) => e.usable).map((e) => e.file) : [];
    const refs = refFiles.map((file) => ({ file, data: readFileSync(file) }));
    const inputs = { descriptionSha: sha256(description), mode: wantMode, photoShas: refs.map((r) => sha256(r.data)) };
    const pngFile = join(paths.sheetsDir, `${p.id}.png`);
    const metaFile = join(paths.sheetsDir, `${p.id}.json`);

    const meta = existsSync(metaFile) ? readJson(metaFile) : null;
    const sameInputs =
      Boolean(meta) &&
      meta.descriptionSha === inputs.descriptionSha &&
      meta.requestedMode === inputs.mode &&
      JSON.stringify(meta.photoShas ?? []) === JSON.stringify(inputs.photoShas);
    const knownRefused = sameInputs && meta.fallback === "refused" && inputs.mode === "reference"; // never re-send a refused edit

    if (!wanted(redo, p.id) && existsSync(pngFile) && existsSync(metaFile)) {
      if (sameInputs && meta.sheetSha) {
        out[p.id] = { file: pngFile, mode: meta.mode, ...(meta.fallback ? { fallback: meta.fallback } : {}) };
        continue;
      }
    }
    d.tracker?.begin("sheets", p.name || p.id);

    const vars = { style: book.imageStyle, name: p.name, role: p.role, ageGroup: p.ageGroup, description };
    const common = (text) => ({
      prompt: `${unshield(fill(sec.common, vars))}\n\n${text}`,
      cfg: d.config.image,
      quality,
      size: SIZE,
      ledger: forPerson(d.ledger, p.id),
      pacer: d.pacer,
      fetchImpl: d.fetchImpl,
      script: SCRIPT,
      step: "C",
      ...(d.sleep ? { sleep: d.sleep } : {}),
    });
    const describedPrompt = common(sec["described-note"]).prompt;
    const describedSha = sha256(describedPrompt);
    const saveRefusal = (mode, fallback) => {
      mkdirSync(paths.sheetsDir, { recursive: true });
      writeJson(metaFile, {
        version: 1,
        ...inputs,
        requestedMode: inputs.mode,
        ...(mode ? { mode } : {}),
        ...(fallback ? { fallback } : {}),
        ...(mode === "described"
          ? { describedRefusedSha: describedSha }
          : meta?.describedRefusedSha
            ? { describedRefusedSha: meta.describedRefusedSha }
            : {}),
      });
    };
    let mode = wantMode;
    let fallback;
    let r;
    if (mode === "reference" && knownRefused) {
      fallback = "refused";
      mode = "described";
      d.log(`${p.id}: the reference sheet was refused before; drawing it from the description alone`);
    } else if (mode === "reference") {
      r = await imageEdit({
        ...common(sec["reference-note"]),
        style: "v1",
        images: refs.map((x) => ({
          data: x.data,
          mime: mimeOf(x.file),
          name: `${p.id}${extname(x.file).toLowerCase()}`,
        })),
      });
      if (!r.ok) {
        fallback = r.outcome === "refused" ? "refused" : "failed";
        if (fallback === "refused") saveRefusal(null, "refused"); // kept even if the text-only fallback stops the run
        d.log(
          `${p.id}: the reference sheet was ${fallback === "refused" ? "refused" : "not drawn"}; drawing it from the description alone`,
        );
        mode = "described";
        r = null;
      }
    }
    if (!r) {
      if (meta?.describedRefusedSha === describedSha) {
        throw new Error(
          `${p.id}: the image model declined this character sheet before and it is not sent again; change the person's description or photos`,
        );
      }
      r = await imageGenerate(common(sec["described-note"]));
      if (!r.ok && r.outcome === "refused") saveRefusal("described", fallback);
      if (!r.ok)
        throw new Error(
          `${p.id}: the character sheet could not be drawn (${r.outcome}${r.status ? ` ${r.status}` : ""}): ${safeMessage({ message: r.error }, d).slice(0, 300)}`,
        );
    }
    const png = Buffer.from(r.b64, "base64");
    mkdirSync(dirname(pngFile), { recursive: true });
    writeFileSync(pngFile, png);
    writeJson(metaFile, {
      version: 1,
      ...inputs,
      requestedMode: inputs.mode,
      mode,
      ...(fallback ? { fallback } : {}),
      ...(meta?.describedRefusedSha ? { describedRefusedSha: meta.describedRefusedSha } : {}),
      sheetSha: sha256(png),
    });
    out[p.id] = { file: pngFile, mode, ...(fallback ? { fallback } : {}) };
  }
  d.tracker?.end("sheets");
  return out;
}
