// Family book: the facts of one base book's time and place (its "family profile").
// A book carries its own `family` in book.json and every family prompt is built from it (profileFacts). The only
// exception is the legacy rule of docs/family-book/book-engine.md, whose values are in a data file next to this one.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RISKY_WORDS } from "../book-utils.mjs";

/** The profile fields that hold text (checked for risky words). */
const TEXT_FIELDS = ["setting", "clothing", "notes", "mouse.name", "mouse.look"];

const readData = (name) => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), name), "utf8"));

/** The family details of the book versions stored before `family` and `checks` (the legacy rule); they keep the lampstand rules. */
export const LEGACY_HANUKKAH_PROFILE = {
  ...readData("legacy-hanukkah-profile.json"),
  lampstand: true,
};

/**
 * The two texts in the resume keys of orders pinned to those versions (the mouse sentence of scenes.json, the outfit of
 * a picture's promptSha): they keep their old wording, so a resumed order repeats no paid call.
 */
const LEGACY_FACTS = readData("legacy-hanukkah-facts.json");
/** The profiles that came from the legacy rule (a mark no book.json can set). */
const legacyProfiles = new WeakSet();

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A cast id as a readable name: hyphens and underscores to spaces, first letter capitalised. */
const readable = (id) => {
  const t = String(id).replace(/[-_]+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const noDot = (s) =>
  String(s)
    .trim()
    .replace(/[.\s]+$/, "");
const field = (profile, path) => path.split(".").reduce((o, k) => o?.[k], profile);

/** The first word of RISKY_WORDS that a profile field holds, as { field, word }, or null. */
function riskyField(profile) {
  for (const path of TEXT_FIELDS) {
    const v = field(profile, path);
    for (const text of Array.isArray(v) ? v : [v]) {
      for (const re of RISKY_WORDS) {
        const m = String(text ?? "").match(re);
        if (m) return { field: path, word: m[0] };
      }
    }
  }
  return null;
}

/**
 * The profile of a base book: its own `family`, else the legacy one (see below), with `lampstand` from the
 * book's `checks`. Throws a plain error (before any spend) when the book is not ready for families or a profile
 * field holds a risky word. `baseBook` is the id the order names.
 */
export function familyProfile(book, baseBook) {
  const own = book?.family && typeof book.family === "object" ? book.family : null;
  // Legacy rule (docs/family-book/book-engine.md): Hanukkah versions stored before `family` use the data file.
  const legacy = !own && baseBook === "hanukkah";
  const profile = own ?? (legacy ? LEGACY_HANUKKAH_PROFILE : null);
  if (!profile) throw new Error(`the book "${baseBook}" is not ready for families: it has no family profile yet`);
  const bad = riskyField(profile);
  if (bad)
    throw new Error(`the family profile of "${baseBook}" cannot be used: ${bad.field} holds the word "${bad.word}"`);
  // Those old versions have no `checks` either, and their pictures have the lampstand.
  const lampstand = legacy && book?.checks === undefined ? true : book?.checks?.lampstand === true;
  const result = { ...profile, lampstand };
  if (legacy) legacyProfiles.add(result);
  return result;
}

/** The words of a book's own setting that a modern page must not use (proper names, years, BC/AD). */
function settingWords(setting) {
  const words = new Set();
  for (const m of String(setting).matchAll(/\b[A-Z][a-z]{3,}\b/g)) words.add(m[0]);
  for (const m of String(setting).matchAll(/\b\d{3,4}\b/g)) words.add(m[0]);
  for (const m of String(setting).matchAll(/\b(?:BCE?|AD|CE)\b/g)) words.add(m[0]);
  return [...words].map((w) => (/^\d/.test(w) ? w : `\\b${escapeRe(w)}\\b`));
}

/** The lampstand texts of the prompts: all empty for a book without `checks.lampstand`. */
function lampstandFacts(on) {
  const text = (value) => (on ? value : "");
  return {
    lampSceneRule: text("- When the scene is in or near the Temple, the seven-branched lampstand is shown."),
    lampCountRule: text(
      "- The Temple lampstand (menorah) has exactly seven lamps on seven branches: one central stem and three branches on each side, with the seven lamps at the same height, and belongs to historical and Temple scenes.",
    ),
    lampAnswer: text(" and lampstand (see below)"),
    lampQcRule: text(
      "The lampstand: lampstand is an object with present (true when a Temple lampstand with any number of branches is visible in the picture, even a wrong one) and branches (when present, how many branches or lamps the Temple lampstand has, counted one by one from left to right, the central stem included; null when it is not present). Count what is drawn, not what the scene asks for. A correct lampstand has seven: one central stem and three branches on each side, seven lamps at the same height. Report the count only; the program decides what it means.\n",
    ),
    lampColoring: text(
      " A Temple lampstand keeps exactly seven lamps on the seven branches of the picture (one central stem and three branches on each side); never add or drop a branch.",
    ),
  };
}

/** The prompt facts of a profile: every `[[token]]` of prompts/family/*.md, and the checks' word lists. */
export function profileFacts(profile) {
  const wears = noDot(profile.clothing);
  const heroes = (profile.heroes ?? []).map(String);
  const name = profile.mouse.name;
  const look = noDot(profile.mouse.look);
  const notes = (profile.notes ?? []).map(noDot).filter(Boolean);
  const lamp = profile.lampstand === true;
  const old = legacyProfiles.has(profile) ? LEGACY_FACTS : null;
  const periodDetails = [
    lamp &&
      "the Temple lampstand has exactly seven branches, and a Temple scene without the seven-branched lampstand is a problem",
    ...notes,
    lamp && "a Temple lampstand without exactly seven lamps is a problem",
    "a statue that is not fully covered (draped in cloth or in a long robe from neck to feet) is a problem",
    `historical pages show ${wears}.`,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    ...lampstandFacts(lamp),
    picturebook: "picture book",
    storybook: "storybook",
    clothing: wears,
    wears,
    outfit: old?.wears ?? wears,
    heroList: heroes.length ? heroes.map(readable).join(", ") : "the book's own heroes",
    heroNames: heroes.length ? heroes.map(readable).join(", ") : "the book's own heroes",
    heroRe: [...heroes.map(escapeRe), "Yeshua"].join("|"),
    modernBan: `the story's ancient setting (${noDot(profile.setting)})`,
    historicalSetting: noDot(profile.setting),
    noteLines: notes.map((n) => `- ${n}.`).join("\n"),
    mouseName: name,
    mouseDesc: look,
    mouseShowing: "head and ears",
    mouseParts: old?.mouseParts ?? "its head and ears",
    mouseQcLook: look,
    mouseColoring: `(${look})`,
    periodDetails,
    lampNotList: "a single candle or a lamp on a table does not count",
    modernBad: settingWords(profile.setting),
    historicalBad: ["\\bmodern\\b", "\\btoday\\b"],
  };
}

/** Marks a brace pair of profile text until the caller has filled its own {{values}} (see unshield). */
const SHIELD = "\uE000";

/** Takes the marks of `renderPrompt(..., { shield: true })` out again. */
export const unshield = (text) => text.replaceAll(SHIELD, "");

/**
 * Fills the `[[token]]` placeholders of a prompt. A line that holds only a token with an empty value is
 * dropped. A token with no fact is an error (a typo in a prompt file must not reach a model).
 */
export function renderPrompt(text, profile, { shield = false } = {}) {
  let facts; // built on the first token: a prompt without tokens needs no profile
  const value = (key) => {
    facts ??= profileFacts(profile);
    if (typeof facts[key] !== "string") throw new Error(`unknown prompt token [[${key}]]`);
    // A text that is filled afterwards with {{name}} values must not see braces of the profile's own words.
    return shield ? facts[key].replaceAll("{{", `{${SHIELD}{`) : facts[key];
  };
  return text
    .replace(/^\[\[(\w+)\]\]\n/gm, (all, key) => (value(key) === "" ? "" : all))
    .replace(/\[\[(\w+)\]\]/g, (_all, key) => value(key));
}

/** The forbidden words of a modern page and of a historical page, one entry per word: { kind, word, re }. */
export function pageBadWords(profile) {
  const f = profileFacts(profile);
  const entry = (kind) => (source) => ({
    kind,
    word: source.replace(/\\b/g, "").replace(/\\/g, ""),
    re: new RegExp(source, "i"),
  });
  return [...f.modernBad.map(entry("modern")), ...f.historicalBad.map(entry("historical"))];
}

/** The regexes of the scene check: hero names, a member taking a hero's place, and each kind's bad words (first match). */
export function sceneChecks(profile) {
  const f = profileFacts(profile);
  const alt = f.heroRe;
  const join = (list) => (list.length ? new RegExp(list.join("|"), "i") : null);
  return {
    hero: new RegExp(`\\b(?:${alt})\\b`, "i"),
    rolePhrase: new RegExp(
      `\\b(?:as|is)\\s+(?:a\\s+|the\\s+)?(?:${alt})\\b|\\bplaying\\b|\\bdressed as\\b|\\bin place of\\b`,
      "i",
    ),
    modernBad: join(f.modernBad),
    historicalBad: join(f.historicalBad),
  };
}

/** The line that tells the picture model which outfit a scene needs. */
export function outfitNote(profile, kind) {
  return kind === "modern" ? "modern clothing" : profileFacts(profile).outfit;
}

/** The cast ids that are the book's own heroes (shown with a face; they use up places on a page). */
export function heroCastIds(profile) {
  return [...(profile.heroes ?? [])];
}

/** The mouse's name for the reader's question. */
export function mouseNameOf(profile) {
  return profile.mouse.name;
}
