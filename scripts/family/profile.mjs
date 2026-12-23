// Family book: the facts of one base book's time and place (its "family profile").
// The family pipeline was written for Hanukkah. Every Hanukkah-only fact (setting, clothing, heroes, soldiers,
// the Maccabee mouse, the hanukkiyah rule) now lives here: a book carries its own `family` in book.json, and
// the built-in profile keeps every Hanukkah prompt byte-identical to what it was. Pure module: no I/O.

import { RISKY_WORDS } from "../book-utils.mjs";

/** The id of the book that works without a `family` field. */
const BUILTIN_BOOK = "hanukkah";

/** The profile fields that hold text (checked for risky words). */
const TEXT_FIELDS = ["setting", "clothing", "notes", "mouse.name", "mouse.look"];

/** The built-in Hanukkah profile (a book's own `family` shape, plus the exact prompt texts it had before). */
export const HANUKKAH_PROFILE = {
  setting: "the ancient land of Israel, Judea, about 165 BC",
  clothing:
    "simple Judean clothing of about 165 BC (belted wool or linen tunic, a rectangular wool mantle, leather sandals; a mantle drawn over the hair for a woman or girl)",
  heroes: ["judah", "mattathias", "antiochus", "brothers", "priests"],
  notes: [
    "Any soldiers of the king are Greek (Seleucid) and shown far away, small in the picture. Write their dress exactly: bronze Greek helmets with cheek guards (no transverse or tall red crests), white linen corselets over short tunics, round bronze shields and long upright spears. Never segmented plate armour, rectangular curved shields or Roman legion standards.",
  ],
  mouse: {
    name: "Maccabee mouse",
    look: "a little Maccabee in a simple Judean tunic, with a tiny round shield and a small sword or spear held calmly at rest, pointing down",
  },
};

/** The prompt texts of the built-in profile (verbatim from the prompts as they were; see tests/fixtures/family-golden). */
const HANUKKAH_FACTS = {
  picturebook: "Hanukkah picture book",
  storybook: "Hanukkah storybook",
  clothing: HANUKKAH_PROFILE.clothing,
  wears: "Judean clothing of about 165 BC",
  heroList: "Judah, Mattathias, King Antiochus, the priests, the soldiers",
  heroNames: "Judah, Mattathias, the priests, the king",
  heroRe: "Judah|Mattathias|priests?|Yeshua",
  modernBan: "the Temple, Judea, 165 BC or Greek soldiers",
  daydream: " (for example the Temple in the daydream clouds of the book's last page)",
  historicalSetting: "the ancient land of Israel",
  noHanukkiyah: ", and never a nine-branched hanukkiyah",
  hanukkiyahRule:
    " A Hanukkah menorah (hanukkiyah) has nine lights: eight in a row plus a raised shamash, never seven lights; it appears only on modern pages.",
  noteLines: `- ${HANUKKAH_PROFILE.notes[0]}`,
  mouseName: "Maccabee mouse",
  mouseDesc: HANUKKAH_PROFILE.mouse.look,
  mouseShowing: "head, ears and tiny round shield",
  mouseParts: "its head, ears, tiny shield and the tip of its spear",
  mouseQcLook: "in a simple tunic with a tiny round shield and a small sword or spear held at rest",
  mouseWeapon: "; its small sword or spear held at rest is not frightening",
  mouseColoring: "(with its tunic, tiny round shield and small sword or spear held at rest)",
  hanukkiyahColoring: "; a hanukkiyah keeps nine lights: eight in a row plus a raised shamash",
  periodDetails:
    "the Temple lampstand has exactly seven branches, and a Temple scene without the seven-branched lampstand is a problem; the king's soldiers are Greek (bronze helmets, white linen corselets over short tunics, round bronze shields, long upright spears), never Roman or medieval; soldiers that look Roman (segmented plate armour, rectangular curved shields, red transverse crests, legion standards) are a problem; a Temple lampstand without exactly seven lamps, or a hanukkiyah without exactly nine lights (eight in a row plus a raised shamash), is a problem; a hanukkiyah appears only on modern pages, and a hanukkiyah on a historical or Temple page is a problem; a statue that is not fully covered (draped in cloth or in a long robe from neck to feet) is a problem; Judean pages show clothing of about 165 BC.",
  lampNotQc: "; a Hanukkah menorah (hanukkiyah) with its nine lights does not count",
  lampNotList: "a Hanukkah menorah (hanukkiyah) with nine lights, a single candle or a lamp on a table does not count",
  probeOutfit:
    "Everyone wears simple Judean clothes of 165 BC: a linen tunic, a woven belt, a wool mantle and leather sandals.",
  modernBad: ["\\bBC\\b", "165", "\\bTemple\\b", "\\bJudea\\b", "Greek soldier"],
  historicalBad: ["\\bmodern\\b", "\\btoday\\b", "\\bhanukkiyah\\b"],
};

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
 * The profile of a base book: its own `family`, else the built-in one when the base book is Hanukkah.
 * Throws a plain error (before any spend) when the book is not ready for families or a profile field holds a
 * risky word. `baseBook` is the id the order names (default: Hanukkah).
 */
export function familyProfile(book, baseBook = BUILTIN_BOOK) {
  // The Hanukkah book always uses the built-in profile and texts, even when its book.json carries a `family` field.
  const own = book?.family;
  const profile = baseBook === BUILTIN_BOOK ? HANUKKAH_PROFILE : own && typeof own === "object" ? own : null;
  if (!profile) throw new Error(`the book "${baseBook}" is not ready for families: it has no family profile yet`);
  const bad = riskyField(profile);
  if (bad)
    throw new Error(`the family profile of "${baseBook}" cannot be used: ${bad.field} holds the word "${bad.word}"`);
  return profile;
}

/** A profile is the built-in Hanukkah one (its prompt texts are fixed). */
const isBuiltin = (profile) => profile === HANUKKAH_PROFILE;

/** The words of a book's own setting that a modern page must not use (proper names, years, BC/AD). */
function settingWords(setting) {
  const words = new Set();
  for (const m of String(setting).matchAll(/\b[A-Z][a-z]{3,}\b/g)) words.add(m[0]);
  for (const m of String(setting).matchAll(/\b\d{3,4}\b/g)) words.add(m[0]);
  for (const m of String(setting).matchAll(/\b(?:BCE?|AD|CE)\b/g)) words.add(m[0]);
  return [...words].map((w) => (/^\d/.test(w) ? w : `\\b${escapeRe(w)}\\b`));
}

/** The prompt facts of a profile: every `[[token]]` of prompts/family/*.md, and the checks' word lists. */
export function profileFacts(profile = HANUKKAH_PROFILE) {
  if (isBuiltin(profile)) return HANUKKAH_FACTS;
  const wears = noDot(profile.clothing);
  const heroes = (profile.heroes ?? []).map(String);
  const name = profile.mouse.name;
  const look = noDot(profile.mouse.look);
  const notes = (profile.notes ?? []).map(noDot).filter(Boolean);
  return {
    picturebook: "picture book",
    storybook: "storybook",
    clothing: wears,
    wears,
    heroList: heroes.length ? heroes.map(readable).join(", ") : "the book's own heroes",
    heroNames: heroes.length ? heroes.map(readable).join(", ") : "the book's own heroes",
    heroRe: [...heroes.map(escapeRe), "Yeshua"].join("|"),
    modernBan: `the story's ancient setting (${noDot(profile.setting)})`,
    daydream: "",
    historicalSetting: noDot(profile.setting),
    noHanukkiyah: "",
    hanukkiyahRule: "",
    noteLines: notes.map((n) => `- ${n}.`).join("\n"),
    mouseName: name,
    mouseDesc: look,
    mouseShowing: "head and ears",
    mouseParts: "its head and ears",
    mouseQcLook: look,
    mouseWeapon: "",
    mouseColoring: `(${look})`,
    hanukkiyahColoring: "",
    periodDetails: `the Temple lampstand has exactly seven branches, and a Temple scene without the seven-branched lampstand is a problem; ${notes.length ? `${notes.join("; ")}; ` : ""}a Temple lampstand without exactly seven lamps is a problem; a statue that is not fully covered (draped in cloth or in a long robe from neck to feet) is a problem; historical pages show ${wears}.`,
    lampNotQc: "",
    lampNotList: "a single candle or a lamp on a table does not count",
    probeOutfit: `Everyone wears ${wears}.`,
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
export function renderPrompt(text, profile = HANUKKAH_PROFILE, { shield = false } = {}) {
  const facts = profileFacts(profile);
  const value = (key) => {
    if (typeof facts[key] !== "string") throw new Error(`unknown prompt token [[${key}]]`);
    // A text that is filled afterwards with {{name}} values must not see braces of the profile's own words.
    return shield ? facts[key].replaceAll("{{", `{${SHIELD}{`) : facts[key];
  };
  return text
    .replace(/^\[\[(\w+)\]\]\n/gm, (all, key) => (value(key) === "" ? "" : all))
    .replace(/\[\[(\w+)\]\]/g, (_all, key) => value(key));
}

/** The forbidden words of a modern page and of a historical page, one entry per word: { kind, word, re }. */
export function pageBadWords(profile = HANUKKAH_PROFILE) {
  const f = profileFacts(profile);
  const entry = (kind) => (source) => ({
    kind,
    word: source.replace(/\\b/g, "").replace(/\\/g, ""),
    re: new RegExp(source, "i"),
  });
  return [...f.modernBad.map(entry("modern")), ...f.historicalBad.map(entry("historical"))];
}

/** The regexes of Phase 0's scene check: hero names, a member taking a hero's place, and each kind's bad words (first match). */
export function sceneChecks(profile = HANUKKAH_PROFILE) {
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
  return kind === "modern" ? "modern clothing" : profileFacts(profile).wears;
}

/** The cast ids that are the book's own heroes (shown with a face; they use up places on a page). */
export function heroCastIds(profile = HANUKKAH_PROFILE) {
  return [...(profile.heroes ?? [])];
}

/** The mouse's name for the reader's question: only a book's own profile writes it (Hanukkah reads as today). */
export function mouseNameOf(profile) {
  return profile && !isBuiltin(profile) ? profile.mouse.name : null;
}
