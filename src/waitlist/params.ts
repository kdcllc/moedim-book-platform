// Pure helpers of the waiting-list form (no DOM). The checks mirror the contract (docs/family-book/ux-api.md,
// Waiting list) so people see problems early; the server stays the authority.
import {
  WAITLIST_CHOICES,
  WAITLIST_DEFAULT_LIST,
  WAITLIST_DEFAULT_VARIANT,
  WAITLIST_LIMITS,
  WAITLIST_LISTS,
  WAITLIST_QUESTIONS,
  WAITLIST_VARIANTS,
  type WaitlistAnswers,
} from "../create/api-types";

export type ChoiceField = keyof typeof WAITLIST_CHOICES;

/** What the question step holds: the ticked labels, the "Other" texts and the open text. */
export interface WaitlistFormState {
  choices: Partial<Record<ChoiceField, string[]>>;
  other: Partial<Record<ChoiceField, string>>;
  text: string;
}

/** Field name (`ages`, `ages_other`, `anything_else`) to the message shown beside it, in display order. */
export type WaitlistErrors = Record<string, string>;

const MULTI: ReadonlySet<ChoiceField> = new Set<ChoiceField>(["language", "ages", "stories"]);

export function isMultiChoice(field: ChoiceField): boolean {
  return MULTI.has(field);
}

function allowed<T extends string>(list: readonly T[], value: string | null, fallback: T): T {
  return list.find((item) => item === value) ?? fallback;
}

/** `?list=` and `?v=`; anything not on the allow-lists gives the default. */
export function waitlistParams(search: string): { list: string; variant: string } {
  const query = new URLSearchParams(search);
  return {
    list: allowed<string>(WAITLIST_LISTS, query.get("list"), WAITLIST_DEFAULT_LIST),
    variant: allowed<string>(WAITLIST_VARIANTS, query.get("v"), WAITLIST_DEFAULT_VARIANT),
  };
}

/** Null when the address is acceptable, else the message to show. */
export function validateEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!email) return "Enter your email address.";
  if (email.length > WAITLIST_LIMITS.email) return `Use at most ${WAITLIST_LIMITS.email} characters.`;
  const parts = email.split("@");
  const [local, domain] = parts;
  if (parts.length !== 2 || !local || !domain || !/^[^.\s].*\.[^\s]*[^.\s]$/.test(domain) || /\s/.test(local)) {
    return "Enter an email address like name@example.com.";
  }
  return null;
}

export function validateAnswers(answers: WaitlistAnswers): WaitlistErrors {
  const errors: WaitlistErrors = {};
  const values = answers as unknown as Record<string, string | string[] | undefined>;
  for (const field of Object.keys(WAITLIST_QUESTIONS) as (keyof typeof WAITLIST_QUESTIONS)[]) {
    const value = values[field];
    if (field === "anything_else") {
      if (typeof value === "string" && value.length > WAITLIST_LIMITS.anything_else) {
        errors[field] = `Use at most ${WAITLIST_LIMITS.anything_else} characters.`;
      }
      continue;
    }
    const choices: readonly string[] = WAITLIST_CHOICES[field];
    const picked = Array.isArray(value) ? value : value ? [value] : [];
    if (isMultiChoice(field)) {
      const valid = picked.length > 0 && new Set(picked).size === picked.length;
      if (!valid || !picked.every((item) => choices.includes(item))) errors[field] = "Choose at least one.";
    } else if (typeof value !== "string" || !choices.includes(value)) {
      errors[field] = "Choose one.";
    }
    const otherKey = `${field}_other`;
    const other = values[otherKey];
    if (typeof other !== "string") continue;
    const length = other.trim().length;
    if (!picked.includes("Other")) errors[otherKey] = 'Choose "Other" to add your own words.';
    else if (length < 1 || length > WAITLIST_LIMITS.other) {
      errors[otherKey] = `Write 1 to ${WAITLIST_LIMITS.other} characters.`;
    }
  }
  return errors;
}

/** The request body's `answers`. An empty text is left out, and `<field>_other` is sent only with "Other". */
export function buildAnswers(state: WaitlistFormState): WaitlistAnswers {
  const out: Record<string, string | string[]> = {};
  for (const field of Object.keys(WAITLIST_QUESTIONS) as (keyof typeof WAITLIST_QUESTIONS)[]) {
    if (field === "anything_else") {
      const text = state.text.trim();
      if (text) out[field] = text;
      continue;
    }
    const picked = state.choices[field] ?? [];
    out[field] = isMultiChoice(field) ? [...picked] : (picked[0] ?? "");
    const other = state.other[field]?.trim();
    if (other && picked.includes("Other")) out[`${field}_other`] = other;
  }
  return out as unknown as WaitlistAnswers;
}
