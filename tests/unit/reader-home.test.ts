import { describe, expect, it } from "vitest";
import { isHome } from "../../src/data";

const HOME: [string, string][] = [
  ["", ""],
  ["?v=b", ""],
  ["?list=x", ""],
  ["", "#x=1"],
];
const READER: [string, string][] = [
  ["?book=hanukkah", ""],
  ["?book=", ""],
  ["?order=x", ""],
  ["?share=x", ""],
  ["?preview=x", ""],
  ["", "#p=5"],
  ["", "#p=dedication"],
];

describe("isHome", () => {
  it.each(HOME)("opens the home page for %j %j", (search, hash) => {
    expect(isHome(search, hash, true)).toBe(true);
  });
  it.each(READER)("opens the reader for %j %j", (search, hash) => {
    expect(isHome(search, hash, true)).toBe(false);
  });
  it.each([...HOME, ...READER])("is never home without the wizard: %j %j", (search, hash) => {
    expect(isHome(search, hash, false)).toBe(false);
  });
});
