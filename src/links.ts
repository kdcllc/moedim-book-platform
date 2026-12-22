import type { LinkSettings } from "./types";

/** Turns a reference such as "1 Maccabees 4:36–40" into a link to the text online.
 *  Bible and Maccabees references open on bible.com (YouVersion); Talmud references on Sefaria.
 *  Returns null when no link can be made (the reference is then shown as plain text). */

// Book name (lower case, as written in references) -> bible.com book code.
const BOOKS: Array<[RegExp, string]> = [
  [/^1 ?macc/, "1MA"],
  [/^2 ?macc/, "2MA"],
  [/^gen/, "GEN"],
  [/^exod?/, "EXO"],
  [/^lev/, "LEV"],
  [/^num/, "NUM"],
  [/^deut/, "DEU"],
  [/^josh/, "JOS"],
  [/^judg/, "JDG"],
  [/^ruth/, "RUT"],
  [/^1 ?sam/, "1SA"],
  [/^2 ?sam/, "2SA"],
  [/^1 ?ki?n?gs?/, "1KI"],
  [/^2 ?ki?n?gs?/, "2KI"],
  [/^1 ?chr/, "1CH"],
  [/^2 ?chr/, "2CH"],
  [/^ezra?/, "EZR"],
  [/^neh/, "NEH"],
  [/^esth?/, "EST"],
  [/^job/, "JOB"],
  [/^ps/, "PSA"],
  [/^prov/, "PRO"],
  [/^eccl/, "ECC"],
  [/^song/, "SNG"],
  [/^isa/, "ISA"],
  [/^jer/, "JER"],
  [/^lam/, "LAM"],
  [/^ezek?/, "EZK"],
  [/^dan/, "DAN"],
  [/^hos/, "HOS"],
  [/^joel/, "JOL"],
  [/^amos/, "AMO"],
  [/^obad/, "OBA"],
  [/^jonah?/, "JON"],
  [/^mic/, "MIC"],
  [/^nah/, "NAM"],
  [/^hab/, "HAB"],
  [/^zeph/, "ZEP"],
  [/^hag/, "HAG"],
  [/^zech/, "ZEC"],
  [/^mal/, "MAL"],
  [/^matt?/, "MAT"],
  [/^mark/, "MRK"],
  [/^luke/, "LUK"],
  [/^john/, "JHN"],
  [/^acts/, "ACT"],
  [/^rom/, "ROM"],
  [/^1 ?cor/, "1CO"],
  [/^2 ?cor/, "2CO"],
  [/^gal/, "GAL"],
  [/^eph/, "EPH"],
  [/^phil(?!e)/, "PHP"],
  [/^col/, "COL"],
  [/^1 ?thess?/, "1TH"],
  [/^2 ?thess?/, "2TH"],
  [/^1 ?tim/, "1TI"],
  [/^2 ?tim/, "2TI"],
  [/^tit/, "TIT"],
  [/^phile/, "PHM"],
  [/^heb/, "HEB"],
  [/^ja(me)?s/, "JAS"],
  [/^1 ?pet/, "1PE"],
  [/^2 ?pet/, "2PE"],
  [/^1 ?john/, "1JN"],
  [/^2 ?john/, "2JN"],
  [/^3 ?john/, "3JN"],
  [/^jude/, "JUD"],
  [/^rev/, "REV"],
];

const DEFAULTS: Required<LinkSettings> = {
  bible: { id: 314, abbr: "TLV" }, // Tree of Life Version (Messianic Jewish Family Bible Society)
  apocrypha: { id: 3523, abbr: "NRSVUE" }, // includes 1 and 2 Maccabees
};

export function referenceUrl(ref: string, settings?: LinkSettings): string | null {
  const text = ref.trim().replace(/[–—]/g, "-");

  // Babylonian Talmud, e.g. "b. Shabbat 21b"
  const talmud = text.match(/^b\.\s*([A-Za-z ]+?)\s+(\d+[ab])\b/i);
  if (talmud?.[1] && talmud[2]) {
    return `https://www.sefaria.org/${talmud[1].trim().replace(/\s+/g, "_")}.${talmud[2]}`;
  }

  // "Book chapter" or "Book chapter:verse" or "Book chapter:verse-verse"
  const m = text.match(/^((?:[123] ?)?[A-Za-z]+(?: of [A-Za-z]+)?)\.?\s+(\d+)(?::(\d+)(?:-(\d+))?)?(.*)$/);
  if (!m?.[1] || !m[2]) return null;
  const name = m[1].toLowerCase();
  const code = BOOKS.find(([re]) => re.test(name))?.[1];
  if (!code) return null;

  const isMaccabees = code === "1MA" || code === "2MA";
  const version = isMaccabees ? (settings?.apocrypha ?? DEFAULTS.apocrypha) : (settings?.bible ?? DEFAULTS.bible);

  const [, , chapter, from, to, rest = ""] = m;
  // A range that runs into another chapter ("3:38-4:25") or a list ("6:3, 15") opens the whole chapter.
  const simple = rest.trim() === "";
  const verses = from && simple ? `.${from}${to ? `-${to}` : ""}` : "";
  return `https://www.bible.com/bible/${version.id}/${code}.${chapter}${verses}.${version.abbr}`;
}
