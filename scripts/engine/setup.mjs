// Book engine, setup stage: the picture plan of an approved book (style, cast, glossary, rules) and the
// picture scene of each page. Plain Node, no Azure. Same context and result shape as text.mjs:
//   ctx = { client, model, ledger, onProgress?, log? }  ->  { status, items, error, spentUsd }
// Uploaded and typed text is sent wrapped and labelled as data (design rule 10).

import { RISKY_WORDS, textHash } from "../book-utils.mjs";
import { asData, askChecked, loadEnginePrompt, runItems } from "./text.mjs";

/** The general safety rules every book follows (carried over from the Hanukkah promptRules). */
export const WORDS_RULE = "Never use the words kill, blood, dead, attack, stab or torture.";

export const SAFETY_RULES = [
  "Keep it gentle for children. Never show anyone hurt, wounds, executions, fire burning books or people, or animals being sacrificed. Show danger through worried faces, soldiers in the distance, or what was left behind.",
  WORDS_RULE,
  "Never show God; show His presence only as light.",
  "Never show Yeshua's face: show him from behind or far away, with a soft warm glow.",
  "No words, letters, numbers or readable writing anywhere in the picture (scrolls and decrees show no readable writing).",
  "At most four people with clearly visible faces in the front of the picture.",
];

// Limits of the family profile: the same as BOOK_FAMILY_* in src/create/api-types.ts (the API checks what it saves).
const FAMILY_LIMITS = { setting: 300, clothing: 500, heroes: 12, notes: 10, note: 300, mouseName: 40, mouseLook: 300 };
/** The cast ids that make a page a family page (design, "Family profile"). */
export const FAMILY_CAST_IDS = ["family", "modern"];

const ID = /^[a-z][a-z0-9-]{1,23}$/;
const STYLE_WORDS = /\b(STYLE:|watercolor)\b/i;

const riskyIn = (text) => RISKY_WORDS.filter((r) => r.test(text)).map((r) => r.source.replace(/\\b/g, ""));
const bullets = (list) => list.map((r) => `- ${r}`).join("\n");

const pagesText = (pages) =>
  pages
    .map((p) => `[Page ${p.number}] ${p.title ?? ""}: ${[...(p.text ?? []), ...(p.questions ?? [])].join(" ")}`)
    .join("\n");

/** The shape of the answer to the setup call. Every limit is at most the API's (BOOK_LIMITS), so the admin can save what it proposes. */
export const SETUP_SCHEMA = {
  type: "object",
  required: ["imageStyle", "coloringStyle", "promptRules", "cast", "glossary"],
  properties: {
    imageStyle: { type: "string", minLength: 40, maxLength: 1000 },
    coloringStyle: { type: "string", minLength: 40, maxLength: 1000 },
    promptRules: {
      type: "array",
      maxItems: 20 - SAFETY_RULES.length,
      items: { type: "string", minLength: 5, maxLength: 800 },
    },
    cast: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        required: ["id", "description", "main"],
        properties: {
          id: { type: "string", minLength: 2, maxLength: 24 },
          description: { type: "string", minLength: 10, maxLength: 900 },
          main: { type: "boolean" },
        },
      },
    },
    family: {
      type: "object",
      required: ["setting", "clothing", "heroes", "notes", "mouse"],
      properties: {
        setting: { type: "string", minLength: 1, maxLength: FAMILY_LIMITS.setting },
        clothing: { type: "string", minLength: 1, maxLength: FAMILY_LIMITS.clothing },
        heroes: { type: "array", maxItems: FAMILY_LIMITS.heroes, items: { type: "string", maxLength: 24 } },
        notes: {
          type: "array",
          maxItems: FAMILY_LIMITS.notes,
          items: { type: "string", minLength: 1, maxLength: FAMILY_LIMITS.note },
        },
        mouse: {
          type: "object",
          required: ["name", "look"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: FAMILY_LIMITS.mouseName },
            look: { type: "string", minLength: 1, maxLength: FAMILY_LIMITS.mouseLook },
          },
        },
      },
    },
    glossary: {
      type: "array",
      maxItems: 60,
      items: {
        type: "object",
        required: ["term", "definition"],
        properties: {
          term: { type: "string", minLength: 1, maxLength: 60 },
          definition: { type: "string", minLength: 5, maxLength: 400 },
        },
      },
    },
  },
};

/**
 * The picture plan for an approved book. `brief` and `pages` are the project's; `title` its title.
 * Returns { status, items: [{ imageStyle, coloringStyle, promptRules, cast, glossary, family }] } with one item when done
 * (none when it failed). promptRules always start with SAFETY_RULES; cast ids are unique and at least one is main.
 * `family` is the book's family profile (null when the model gave none, and always null with `builtinFamily`: the book
 * keeps its built-in details); the cast ids `family` and `modern`, when the
 * story allows them, are never main.
 */
export async function proposeSetup({ title = "", brief = null, pages, builtinFamily = false }, ctx) {
  const schema = SETUP_SCHEMA;
  const system = loadEnginePrompt("setup", { safetyRules: bullets(SAFETY_RULES) }).trim();
  const content =
    `${asData("book title", title)}\n\n` +
    (brief ? `${asData("brief written by the author", JSON.stringify(brief, null, 1))}\n\n` : "") +
    `${asData("the approved page words", pagesText(pages))}\n\nPrepare the picture plan.`;
  const run = await runItems(
    ctx,
    "setup",
    [1],
    async () => {
      const ans = await askChecked(ctx, { system, content, schema, script: "engine-setup", step: "setup" }, (a) => {
        const out = [];
        const ids = a.cast.map((c) => c.id);
        for (const id of ids)
          if (!ID.test(id)) out.push(`cast id "${id}" must be lowercase letters, digits and hyphens`);
        if (new Set(ids).size !== ids.length) out.push("cast ids must be unique");
        const mains = a.cast.filter((c) => c.main && !FAMILY_CAST_IDS.includes(c.id));
        if (mains.length === 0) out.push("at least one cast member other than family and modern must be main");
        const hasFamilyCast = ids.some((id) => FAMILY_CAST_IDS.includes(id));
        if (hasFamilyCast && !a.family && !builtinFamily)
          out.push("a book with the cast member family or modern needs the family profile");
        const kept = ids.slice(0, 12); // the cast is cut to 12 below
        for (const h of a.family?.heroes ?? [])
          if (!kept.includes(h)) out.push(`family.heroes names "${h}", who is not in the cast`);
        for (const [name, v] of [
          ["setting", a.family?.setting],
          ["clothing", a.family?.clothing],
          ["mouse.name", a.family?.mouse?.name],
          ["mouse.look", a.family?.mouse?.look],
        ])
          if (a.family && !String(v ?? "").trim()) out.push(`family.${name} is empty`);
        const riskyFamily = riskyIn(
          [
            a.family?.setting,
            a.family?.clothing,
            ...(a.family?.notes ?? []),
            a.family?.mouse?.name,
            a.family?.mouse?.look,
          ]
            .filter(Boolean)
            .join(" "),
        );
        if (riskyFamily.length) out.push(`do not use the words in the family profile: ${riskyFamily.join(", ")}`);
        // A rule with a risky word is left out of every picture prompt, so the model must not write one.
        const riskyRules = riskyIn(a.promptRules.filter((r) => !SAFETY_RULES.includes(r.trim())).join(" "));
        if (riskyRules.length) out.push(`do not use the words in the rules: ${riskyRules.join(", ")}`);
        const risky = riskyIn([a.imageStyle, a.coloringStyle, ...a.cast.map((c) => c.description)].join(" "));
        if (risky.length) out.push(`do not use the words: ${risky.join(", ")}`);
        return out;
      });
      const own = ans.promptRules
        .map((r) => r.trim())
        .filter((r) => r && !SAFETY_RULES.includes(r))
        .slice(0, 20 - SAFETY_RULES.length);
      return {
        imageStyle: ans.imageStyle.trim(),
        coloringStyle: ans.coloringStyle.trim(),
        promptRules: [...SAFETY_RULES, ...own],
        cast: ans.cast.slice(0, 12).map((c) => ({
          id: c.id,
          description: c.description.trim(),
          main: c.main && !FAMILY_CAST_IDS.includes(c.id),
        })),
        family: builtinFamily ? null : profileOf(ans.family, ans.cast.slice(0, 12)),
        glossary: ans.glossary.slice(0, 60).map((g) => ({ term: g.term.trim(), definition: g.definition.trim() })),
      };
    },
    () => "setup",
  );
  return run;
}

/** The family profile as saved: trimmed, heroes only from the cast, no more than the limits. Null when the model gave none. */
function profileOf(f, cast) {
  if (!f) return null;
  const ids = cast.map((c) => c.id);
  const clip = (v, max) =>
    String(v ?? "")
      .trim()
      .slice(0, max);
  return {
    setting: clip(f.setting, FAMILY_LIMITS.setting),
    clothing: clip(f.clothing, FAMILY_LIMITS.clothing),
    heroes: [...new Set((f.heroes ?? []).filter((h) => ids.includes(h)))].slice(0, FAMILY_LIMITS.heroes),
    notes: (f.notes ?? [])
      .map((n) => clip(n, FAMILY_LIMITS.note))
      .filter(Boolean)
      .slice(0, FAMILY_LIMITS.notes),
    mouse: { name: clip(f.mouse?.name, FAMILY_LIMITS.mouseName), look: clip(f.mouse?.look, FAMILY_LIMITS.mouseLook) },
  };
}

/** The shape of the answer to one scene call; every limit is at most the API's. */
export const sceneSchema = (castIds) => ({
  type: "object",
  required: ["alt", "cast", "prompt"],
  properties: {
    alt: { type: "string", minLength: 1, maxLength: 200 },
    cast: {
      type: "array",
      maxItems: 12,
      items: castIds.length ? { type: "string", enum: castIds } : { type: "string", maxLength: 24 },
    },
    prompt: { type: "string", minLength: 100, maxLength: 1600 },
  },
});

function sceneProblems(a, castIds) {
  const out = [];
  const unknown = (a.cast ?? []).filter((id) => !castIds.includes(id));
  if (unknown.length) out.push(`unknown cast ids: ${unknown.join(", ")}`);
  if (!a.alt.trim() || a.alt.length > 200) out.push("alt must be one short sentence");
  if (a.prompt.trim().length < 150) out.push("the scene is too short; describe it in 60 to 140 words");
  if (a.prompt.length > 1600) out.push("the scene is too long; use at most 140 words");
  const risky = riskyIn(`${a.prompt} ${a.alt}`);
  if (risky.length) out.push(`do not use the words: ${risky.join(", ")}`);
  if (STYLE_WORDS.test(a.prompt)) out.push("do not describe the art style; it is added automatically");
  return out;
}

/**
 * Picture scenes. `pages` is every page of the book (cover included), each with its words and, if written, a
 * `scene` { prompt, alt, cast, forText }; `style` is { promptRules }; `cast` is [{ id, description }].
 * A page needs a scene when it has none, or when its words changed since (scene.forText !== textHash), or when
 * named in `only` together with `redo`. Finished pages are skipped, so a run can be resumed.
 * Returns { status, items: [{ number, title (the page's own, kept), scene: { prompt, alt, cast, forText } }] }.
 */
export async function writeBookScenes({ title = "", pages, style, cast, only = null, redo = false }, ctx) {
  const castIds = cast.map((c) => c.id);
  const wanted = pages.filter((p) => {
    if (only && !only.includes(p.number)) return false;
    const hash = textHash(p);
    return (redo && only) || !p.scene?.prompt?.trim() || p.scene.forText !== hash;
  });
  const system = loadEnginePrompt("scenes", {
    rules: asData("rules of this book", bullets(style?.promptRules ?? SAFETY_RULES)),
  }).trim();
  const castText = cast.map((c) => `- ${c.id}: ${c.description}`).join("\n");
  const story = pagesText(pages.filter((p) => p.number !== 0));
  const done = new Map(pages.filter((p) => p.scene?.prompt).map((p) => [p.number, p.scene.prompt]));

  return runItems(
    ctx,
    "scenes",
    wanted,
    async (p) => {
      const schema = sceneSchema(castIds);
      const near = pages
        .filter((q) => q.number !== p.number && Math.abs(q.number - p.number) <= 2 && done.has(q.number))
        .map((q) => `[Page ${q.number}] ${q.title}: ${done.get(q.number)}`)
        .join("\n");
      const content =
        `${asData("book title", title)}\n\n${asData("the whole story", story)}\n\n` +
        `${asData("recurring characters and places (cast ids you may use)", castText)}\n\n` +
        `${asData("scenes on nearby pages", near || "(none yet)")}\n\n` +
        `${asData(`words of page ${p.number}`, `${p.title ?? ""}\n${[...(p.text ?? []), ...(p.questions ?? [])].join("\n")}`)}\n\n` +
        `Write the scene for page ${p.number}.`;
      const ans = await askChecked(
        ctx,
        { system, content, schema, script: "engine-setup", step: `scene-${p.number}` },
        (a) => sceneProblems(a, castIds),
      );
      const scene = {
        prompt: ans.prompt.trim(),
        alt: ans.alt.trim(),
        cast: [...new Set(ans.cast)],
        forText: textHash(p),
      };
      done.set(p.number, scene.prompt);
      return { number: p.number, title: p.title ?? "", scene };
    },
    (p) => p.number,
  );
}
