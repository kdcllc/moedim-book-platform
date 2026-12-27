// biome-ignore-all lint/style/useNamingConvention: wire field names fixed by docs/family-book/waitlist.md
import { describe, expect, it } from "vitest";
import { WAITLIST_CHOICES, type WaitlistAnswers } from "../../src/create/api-types";
import {
  buildAnswers,
  validateAnswers,
  validateEmail,
  type WaitlistFormState,
  waitlistParams,
} from "../../src/waitlist/params";

const BAD_EMAIL = "Enter an email address like name@example.com.";

const state = (over: Partial<WaitlistFormState> = {}): WaitlistFormState => ({
  choices: {
    situation: ["Parent"],
    outcome: [WAITLIST_CHOICES.outcome[0]],
    obstacle: [WAITLIST_CHOICES.obstacle[0]],
    budget: [WAITLIST_CHOICES.budget[0]],
    format: [WAITLIST_CHOICES.format[0]],
    language: [WAITLIST_CHOICES.language[0]],
    ages: [WAITLIST_CHOICES.ages[0]],
    stories: [WAITLIST_CHOICES.stories[0]],
  },
  other: {},
  text: "",
  ...over,
});
const answers = (over: Record<string, unknown> = {}): WaitlistAnswers =>
  ({ ...buildAnswers(state()), ...over }) as WaitlistAnswers;

describe("waitlistParams", () => {
  it("gives the defaults with no query", () => {
    expect(waitlistParams("")).toEqual({ list: "family-books-2027", variant: "a" });
  });
  it("keeps allowed values", () => {
    expect(waitlistParams("?list=family-books-2027&v=b")).toEqual({ list: "family-books-2027", variant: "b" });
  });
  it("falls back to the defaults for values off the allow-lists", () => {
    expect(waitlistParams("?list=other&v=z")).toEqual({ list: "family-books-2027", variant: "a" });
    expect(waitlistParams("?list=&v=B")).toEqual({ list: "family-books-2027", variant: "a" });
  });
});

describe("validateEmail", () => {
  it("accepts an address, also with spaces around it", () => {
    expect(validateEmail("name@example.com")).toBeNull();
    expect(validateEmail("  Name@Example.COM ")).toBeNull();
  });
  it("asks for an address when empty", () => {
    expect(validateEmail("   ")).toBe("Enter your email address.");
  });
  it.each(["name.example.com", "a@b@example.com", "name@example", "@example.com", "name@.com", "na me@example.com"])(
    "rejects %s",
    (value) => {
      expect(validateEmail(value)).toBe(BAD_EMAIL);
    },
  );
  it("takes 254 characters and refuses 255", () => {
    const of = (n: number): string => `${"a".repeat(n - "@example.com".length)}@example.com`;
    expect(validateEmail(of(254))).toBeNull();
    expect(validateEmail(of(255))).toBe("Use at most 254 characters.");
  });
});

describe("buildAnswers", () => {
  it("makes single answers strings, multiple ones arrays, and leaves an empty text out", () => {
    const out = buildAnswers(state({ text: "   " }));
    expect(out.situation).toBe("Parent");
    expect(out.ages).toEqual([WAITLIST_CHOICES.ages[0]]);
    expect(out).not.toHaveProperty("anything_else");
    expect(buildAnswers(state({ text: " hello " })).anything_else).toBe("hello");
  });
  it("keeps the Other words only with Other", () => {
    const without = buildAnswers(state({ other: { situation: "Aunt" } }));
    expect(without).not.toHaveProperty("situation_other");
    const base = state();
    const picked = buildAnswers({
      ...base,
      choices: { ...base.choices, situation: ["Other"] },
      other: { situation: " Aunt " },
    });
    expect(picked).toMatchObject({ situation: "Other", situation_other: "Aunt" });
  });
  it("omits <field>_other when Other is chosen with an empty box", () => {
    const base = state();
    const out = buildAnswers({
      ...base,
      choices: { ...base.choices, situation: ["Other"] },
      other: { situation: "  " },
    });
    expect(out.situation).toBe("Other");
    expect(out).not.toHaveProperty("situation_other");
  });
});

describe("validateAnswers", () => {
  it("accepts a complete set", () => {
    expect(validateAnswers(answers())).toEqual({});
  });
  it("asks for every question that has no choice", () => {
    const out = validateAnswers(buildAnswers(state({ choices: {} })));
    expect(out).toEqual({
      situation: "Choose one.",
      outcome: "Choose one.",
      obstacle: "Choose one.",
      budget: "Choose one.",
      format: "Choose one.",
      language: "Choose at least one.",
      ages: "Choose at least one.",
      stories: "Choose at least one.",
    });
  });
  it("refuses unknown choices and repeated multiple choices", () => {
    expect(validateAnswers(answers({ situation: "Robot" }))).toEqual({ situation: "Choose one." });
    expect(validateAnswers(answers({ ages: ["nope"] }))).toEqual({ ages: "Choose at least one." });
    const age = WAITLIST_CHOICES.ages[0];
    expect(validateAnswers(answers({ ages: [age, age] }))).toEqual({ ages: "Choose at least one." });
  });
  it("limits the Other words to 1 to 100 characters, and only with Other", () => {
    const other = (words: string) => validateAnswers(answers({ situation: "Other", situation_other: words }));
    expect(other("x".repeat(100))).toEqual({});
    expect(other("x".repeat(101))).toEqual({ situation_other: "Write 1 to 100 characters." });
    expect(other("  ")).toEqual({ situation_other: "Write 1 to 100 characters." });
    expect(validateAnswers(answers({ situation_other: "Aunt" }))).toEqual({
      situation_other: 'Choose "Other" to add your own words.',
    });
  });
  it("limits the open text to 1000 characters", () => {
    expect(validateAnswers(answers({ anything_else: "x".repeat(1000) }))).toEqual({});
    expect(validateAnswers(answers({ anything_else: "x".repeat(1001) }))).toEqual({
      anything_else: "Use at most 1000 characters.",
    });
  });
});
