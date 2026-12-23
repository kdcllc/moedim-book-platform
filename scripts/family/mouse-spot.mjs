// Family book: where the hidden little mouse goes on each page.
// A pure module (no I/O): the spot is picked in code, from a seed and the page list, so that the spots
// differ across the pages of one book and stay the same when a page is redrawn. The page-scene prompt
// is told the spot (mouseHidingSpot in its request) and writes the mouse sentence for it.

import { createHash } from "node:crypto";
import { profileFacts } from "./profile.mjs";

/**
 * The 8 outer cells of a 3x3 grid over the picture (never the centre).
 * @type {ReadonlyArray<{ id: string, words: string }>}
 */
export const MOUSE_REGIONS = [
  { id: "top-left", words: "in the top left corner" },
  { id: "top", words: "along the top edge" },
  { id: "top-right", words: "in the top right corner" },
  { id: "left", words: "on the left side" },
  { id: "right", words: "on the right side" },
  { id: "bottom-left", words: "in the bottom left corner" },
  { id: "bottom", words: "along the bottom edge" },
  { id: "bottom-right", words: "in the bottom right corner" },
];

/**
 * Objects the mouse hides behind. They fit historical and modern scenes alike; none is a person, a body
 * part, a lamp, a menorah or a hanukkiyah (the lights must stay countable).
 * @type {ReadonlyArray<string>}
 */
export const MOUSE_HIDING_PLACES = [
  "a clay jar",
  "a woven basket",
  "a rolled-up rug",
  "a curtain",
  "a cushion",
  "a wooden crate",
  "a potted plant",
  "a sack of flour",
  "a low stool",
  "a folded blanket",
  "a wooden bench",
  "a stone water jug",
  "a heap of cushions",
  "a bundle of herbs",
  "a bag of grain",
  "a water pitcher",
  "a stack of folded cloth",
  "a stack of baskets",
];

/** A number below `n`, derived only from the seed text (sha256). */
function pickIndex(text, n) {
  const digest = createHash("sha256").update(text).digest();
  return digest.readUInt32BE(0) % n;
}

/**
 * Picks one mouse spot per page. Deterministic for (seed, page numbers): the pages are taken in ascending
 * order; consecutive pages never share a region (with two or more pages); no two pages share the same
 * region and object (while the pages fit in the 8 x objects pairs).
 * @param {string} seed  e.g. the order id
 * @param {number[]} pageNumbers
 * @param {string} [parts]  what of the mouse peeks out (the book's profile gives it; Hanukkah's is the default)
 * @returns {Record<number, { region: string, place: string, sentence: string }>}
 */
export function pickMouseSpots(seed, pageNumbers, parts = profileFacts().mouseParts) {
  const pages = [...new Set(pageNumbers.map(Number))].sort((a, b) => a - b);
  const key = `${seed}|${pages.join(",")}`;
  const used = new Set();
  const out = {};
  let previous = null;
  pages.forEach((n, i) => {
    const allowed = MOUSE_REGIONS.filter((r) => r.id !== previous);
    // Only the allowed regions with the most free objects: the pairs then run out evenly, never early.
    const freeOf = (r) => MOUSE_HIDING_PLACES.filter((p) => !used.has(`${r.id}|${p}`)).length;
    const most = Math.max(...allowed.map(freeOf));
    const open = most > 0 ? allowed.filter((r) => freeOf(r) === most) : [];
    const regions = open.length ? open : allowed;
    const region = regions[pickIndex(`${key}|${i}|region`, regions.length)];
    const free = MOUSE_HIDING_PLACES.filter((p) => !used.has(`${region.id}|${p}`));
    const places = free.length ? free : MOUSE_HIDING_PLACES;
    const place = places[pickIndex(`${key}|${i}|place`, places.length)];
    used.add(`${region.id}|${place}`);
    previous = region.id;
    out[n] = {
      region: region.id,
      place,
      sentence: `Hide the mouse ${region.words}, half hidden behind ${place}, so only ${parts} peek out.`,
    };
  });
  return out;
}
