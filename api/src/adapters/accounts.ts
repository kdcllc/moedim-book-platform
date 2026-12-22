// Account records as the rest of the API expects them, shared by the Cosmos and file stores.
import type { AccountRecord } from "../ports.js";

/** A stored account whose `email` or `orderIds` is missing or of the wrong type reads as no email and no books. */
export function asAccount(a: AccountRecord): AccountRecord {
  return {
    ...a,
    email: typeof a.email === "string" ? a.email : null,
    orderIds: Array.isArray(a.orderIds) ? a.orderIds : [],
  };
}
