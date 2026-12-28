import { describe, expect, it } from "vitest";

// biome-ignore format: @ts-expect-error must stay on the line it covers
// @ts-expect-error plain .mjs script, no type declarations
const { MOUSE_REGIONS, MOUSE_HIDING_PLACES, pickMouseSpots } = (await import("../../scripts/family/mouse-spot.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { RISKY_WORDS } = (await import("../../scripts/book-utils.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE, pageBadWords } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;
const PAGE_BAD_WORDS = pageBadWords(LEGACY_HANUKKAH_PROFILE);

const pages = (n: number) => Array.from({ length: n }, (_, i) => i * 2);
const regionWords = Object.fromEntries(MOUSE_REGIONS.map((r: any) => [r.id, r.words]));

describe("mouse regions and hiding places", () => {
  it("has the 8 outer cells of a 3x3 grid, never the centre", () => {
    expect(MOUSE_REGIONS).toHaveLength(8);
    expect(MOUSE_REGIONS.map((r: any) => r.id)).not.toContain("center");
    expect(new Set(MOUSE_REGIONS.map((r: any) => r.id)).size).toBe(8);
  });
  it("has at least 16 distinct objects, none a person, face, body part, lap or light", () => {
    expect(MOUSE_HIDING_PLACES.length).toBeGreaterThanOrEqual(16);
    expect(new Set(MOUSE_HIDING_PLACES).size).toBe(MOUSE_HIDING_PLACES.length);
    for (const p of MOUSE_HIDING_PLACES)
      expect(p, p).not.toMatch(
        /\b(person|people|face|faces|lap|hand|hands|arm|arms|leg|legs|foot|feet|head|body|man|woman|girl|boy|child|lamp|lamps|menorah|hanukkiyah|candle|candles|light|lights)\b/i,
      );
  });
});

describe("pickMouseSpots", () => {
  it("is deterministic for the same seed and pages, and different seeds differ on a 10-page list", () => {
    const a = pickMouseSpots("order-a", pages(10));
    expect(pickMouseSpots("order-a", pages(10))).toEqual(a);
    expect(pickMouseSpots("order-a", [...pages(10)].reverse())).toEqual(a);
    expect(pickMouseSpots("order-b", pages(10))).not.toEqual(a);
  });
  it("covers exactly the given pages, in each spot's shape", () => {
    const s = pickMouseSpots("x", [4, 14, 19]);
    expect(Object.keys(s)).toEqual(["4", "14", "19"]);
    for (const v of Object.values<any>(s)) expect(Object.keys(v).sort()).toEqual(["place", "region", "sentence"]);
  });
  it("never picks the centre and never repeats a region on consecutive pages", () => {
    for (const seed of ["a", "b", "c", "family-1", "z9"]) {
      const list = pages(20);
      const s = pickMouseSpots(seed, list);
      list.forEach((n, i) => {
        expect(regionWords[s[n].region], `${seed} page ${n}`).toBeTruthy();
        if (i) expect(s[n].region, `${seed} page ${n}`).not.toBe(s[list[i - 1]!].region);
      });
    }
  });
  it("gives every page of a 20-page list its own region+object pair", () => {
    for (const seed of ["a", "b", "c"]) {
      const s = Object.values<any>(pickMouseSpots(seed, pages(20)));
      expect(new Set(s.map((v) => `${v.region}|${v.place}`)).size).toBe(20);
    }
  });
  it("keeps every region+object pair unique up to 8 x objects pages, with no consecutive region", () => {
    const n = MOUSE_REGIONS.length * MOUSE_HIDING_PLACES.length;
    for (const seed of ["a", "b", "c", "order-7", "z9", "k"]) {
      const list = pages(n);
      const s = pickMouseSpots(seed, list);
      expect(new Set(list.map((p) => `${s[p].region}|${s[p].place}`)).size, seed).toBe(n);
      list.forEach((p, i) => {
        if (i) expect(s[p].region, `${seed} page ${p}`).not.toBe(s[list[i - 1]!].region);
      });
    }
  });
  it("the sentence has the region words and the object, and trips no risky or forbidden page word", () => {
    const s = pickMouseSpots("sentences", pages(20));
    for (const v of Object.values<any>(s)) {
      expect(v.sentence).toContain(regionWords[v.region]);
      expect(v.sentence).toContain(v.place);
      for (const r of RISKY_WORDS) expect(r.test(v.sentence), v.sentence).toBe(false);
      for (const w of PAGE_BAD_WORDS) expect(w.re.test(v.sentence), `${w.word}: ${v.sentence}`).toBe(false);
    }
  });
  it("handles a single page and an empty list", () => {
    expect(Object.keys(pickMouseSpots("s", [3]))).toEqual(["3"]);
    expect(pickMouseSpots("s", [])).toEqual({});
  });
});
