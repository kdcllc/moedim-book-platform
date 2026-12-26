// Account records as the rest of the API expects them, shared by the Cosmos and file stores.
import type { AccountRecord, ProfileRecord } from "../ports.js";

// Duplicate of HEARD_FROM (src/create/api-types.ts): the API cannot import runtime values from src/create.
const HEARD: readonly unknown[] = ["friend", "congregation", "moedim", "search", "other"];

/** PROFILE_NAME_MAX and PROFILE_PLACE_MAX of the contract. */
const TEXT_MAX = 80;

function asProfile(p: unknown): ProfileRecord | null {
  if (typeof p !== "object" || p === null) return null;
  const r = p as Record<string, unknown>;
  const ok =
    typeof r.name === "string" &&
    (r.heardFrom === null || HEARD.includes(r.heardFrom)) &&
    (r.place === null || typeof r.place === "string") &&
    typeof r.updatesOptIn === "boolean" &&
    typeof r.updatedAt === "string";
  if (!ok) return null;
  const v = p as ProfileRecord;
  // only the known fields leave the store, with the length caps
  return {
    name: v.name.slice(0, TEXT_MAX),
    heardFrom: v.heardFrom,
    place: v.place === null ? null : v.place.slice(0, TEXT_MAX),
    updatesOptIn: v.updatesOptIn,
    updatedAt: v.updatedAt,
  };
}

/**
 * A stored account whose `email` or `orderIds` is missing or of the wrong type reads as no email and no books; a
 * missing or malformed `profile` reads as null.
 */
export function asAccount(a: AccountRecord): AccountRecord {
  return {
    ...a,
    email: typeof a.email === "string" ? a.email : null,
    orderIds: Array.isArray(a.orderIds) ? a.orderIds : [],
    profile: asProfile(a.profile),
  };
}
