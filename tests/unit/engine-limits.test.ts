// What the engine proposes must be savable by the admin unchanged: every limit in an engine answer schema (and in the
// upload splitter) is at most the API's limit for the same field. Both sides are read from code.
import { describe, expect, it } from "vitest";
import * as api from "../../src/create/api-types";

// @ts-expect-error plain .mjs script, no type declarations
const setup = await import("../../scripts/engine/setup.mjs");
// @ts-expect-error plain .mjs script, no type declarations
const text = await import("../../scripts/engine/text.mjs");
// @ts-expect-error plain .mjs script, no type declarations
const manuscript = await import("../../scripts/engine/manuscript.mjs");

type Node = { maxLength?: number; maxItems?: number; items?: Node; properties?: Record<string, Node> };
const at = (n: Node, path: string): Node => {
  let cur: Node | undefined = n;
  for (const part of path.split(".")) cur = part === "[]" ? cur?.items : cur?.properties?.[part];
  if (!cur) throw new Error(`no ${path} in the schema`);
  return cur;
};
const maxLen = (n: Node, path: string): number => {
  const v = at(n, path).maxLength;
  if (v === undefined) throw new Error(`${path} has no maxLength`);
  return v;
};
const maxItems = (n: Node, path: string): number => {
  const v = at(n, path).maxItems;
  if (v === undefined) throw new Error(`${path} has no maxItems`);
  return v;
};
const castIdMax = Number(/\{0,(\d+)\}/.exec(api.BOOK_CAST_ID.source)?.[1]) + 1;

describe("engine answer limits are within the API's", () => {
  it("setup", () => {
    const s: Node = setup.SETUP_SCHEMA;
    expect(maxLen(s, "imageStyle")).toBeLessThanOrEqual(api.BOOK_BRIEF_FIELD_MAX);
    expect(maxLen(s, "coloringStyle")).toBeLessThanOrEqual(api.BOOK_BRIEF_FIELD_MAX);
    // The safety rules are added to what the model proposes, so they count in.
    expect(maxItems(s, "promptRules") + setup.SAFETY_RULES.length).toBeLessThanOrEqual(api.BOOK_RULES_MAX);
    expect(maxLen(s, "promptRules.[]")).toBeLessThanOrEqual(api.BOOK_RULE_MAX);
    for (const r of setup.SAFETY_RULES) expect(r.length).toBeLessThanOrEqual(api.BOOK_RULE_MAX);
    expect(maxItems(s, "cast")).toBeLessThanOrEqual(api.BOOK_CAST_MAX);
    expect(maxLen(s, "cast.[].id")).toBeLessThanOrEqual(castIdMax);
    expect(maxLen(s, "cast.[].description")).toBeLessThanOrEqual(api.BOOK_CAST_DESCRIPTION_MAX);
    expect(maxItems(s, "glossary")).toBeLessThanOrEqual(api.BOOK_GLOSSARY_MAX);
    expect(maxLen(s, "glossary.[].term")).toBeLessThanOrEqual(api.BOOK_TERM_MAX);
    expect(maxLen(s, "glossary.[].definition")).toBeLessThanOrEqual(api.BOOK_DEFINITION_MAX);
    expect(maxLen(s, "family.setting")).toBeLessThanOrEqual(api.BOOK_FAMILY_SETTING_MAX);
    expect(maxLen(s, "family.clothing")).toBeLessThanOrEqual(api.BOOK_FAMILY_CLOTHING_MAX);
    expect(maxItems(s, "family.heroes")).toBeLessThanOrEqual(api.BOOK_FAMILY_HEROES_MAX);
    expect(maxLen(s, "family.heroes.[]")).toBeLessThanOrEqual(castIdMax);
    expect(maxItems(s, "family.notes")).toBeLessThanOrEqual(api.BOOK_FAMILY_NOTES_MAX);
    expect(maxLen(s, "family.notes.[]")).toBeLessThanOrEqual(api.BOOK_FAMILY_NOTE_MAX);
    expect(maxLen(s, "family.mouse.name")).toBeLessThanOrEqual(api.BOOK_FAMILY_MOUSE_NAME_MAX);
    expect(maxLen(s, "family.mouse.look")).toBeLessThanOrEqual(api.BOOK_FAMILY_MOUSE_LOOK_MAX);
    expect(setup.FAMILY_CAST_IDS).toEqual([...api.BOOK_FAMILY_CAST_IDS]);
  });

  it("scenes", () => {
    const s: Node = setup.sceneSchema(["a"]);
    expect(maxLen(s, "prompt")).toBeLessThanOrEqual(api.BOOK_PROMPT_MAX);
    expect(maxLen(s, "alt")).toBeLessThanOrEqual(api.BOOK_ALT_MAX);
    expect(maxItems(s, "cast")).toBeLessThanOrEqual(api.BOOK_CAST_MAX);
    expect(maxLen(setup.sceneSchema([]), "cast.[]")).toBeLessThanOrEqual(castIdMax);
  });

  it("outline and page drafts", () => {
    const o: Node = text.outlineSchema(api.BOOK_MAX_PAGES);
    expect(maxItems(o, "outline")).toBeLessThanOrEqual(api.BOOK_MAX_PAGES);
    expect(maxLen(o, "outline.[].title")).toBeLessThanOrEqual(api.BOOK_PAGE_TITLE_MAX);
    expect(maxLen(o, "outline.[].summary")).toBeLessThanOrEqual(api.BOOK_SUMMARY_MAX);
    expect(maxItems(o, "outline.[].references")).toBeLessThanOrEqual(api.BOOK_REFERENCES_MAX);
    expect(maxLen(o, "outline.[].references.[]")).toBeLessThanOrEqual(api.BOOK_REFERENCE_MAX);
    const d: Node = text.draftSchema(true);
    expect(maxItems(d, "text")).toBeLessThanOrEqual(api.BOOK_TEXT_PARAGRAPHS_MAX);
    expect(maxLen(d, "text.[]")).toBeLessThanOrEqual(api.BOOK_PARAGRAPH_MAX);
    expect(maxItems(d, "references")).toBeLessThanOrEqual(api.BOOK_REFERENCES_MAX);
    expect(maxLen(d, "references.[]")).toBeLessThanOrEqual(api.BOOK_REFERENCE_MAX);
    expect(maxItems(d, "questions")).toBeLessThanOrEqual(api.BOOK_QUESTIONS_MAX);
    expect(maxLen(d, "questions.[]")).toBeLessThanOrEqual(api.BOOK_QUESTION_MAX);
  });

  it("the upload splitter", () => {
    const l = manuscript.PAGE_LIMITS;
    // The cover is the book's first page and is not part of an upload.
    expect(l.pages).toBeLessThanOrEqual(api.BOOK_MAX_PAGES - 1);
    expect(l.paragraphs).toBeLessThanOrEqual(api.BOOK_TEXT_PARAGRAPHS_MAX);
    expect(l.paragraph).toBeLessThanOrEqual(api.BOOK_PARAGRAPH_MAX);
    expect(l.title).toBeLessThanOrEqual(api.BOOK_PAGE_TITLE_MAX);
    expect(l.questions).toBeLessThanOrEqual(api.BOOK_QUESTIONS_MAX);
    expect(l.question).toBeLessThanOrEqual(api.BOOK_QUESTION_MAX);
  });
});
