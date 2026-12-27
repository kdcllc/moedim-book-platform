// The API cannot import runtime values from src/create, so core/waitlist.ts copies them; this keeps the copies equal.
import { describe, expect, it } from "vitest";
import * as contract from "../../src/create/api-types.js";
import * as api from "../src/core/waitlist.js";

describe("waiting-list values", () => {
  it("equal the contract", () => {
    expect(api.WAITLIST_LISTS).toEqual(contract.WAITLIST_LISTS);
    expect(api.WAITLIST_DEFAULT_LIST).toEqual(contract.WAITLIST_DEFAULT_LIST);
    expect(api.WAITLIST_VARIANTS).toEqual(contract.WAITLIST_VARIANTS);
    expect(api.WAITLIST_DEFAULT_VARIANT).toEqual(contract.WAITLIST_DEFAULT_VARIANT);
    expect(api.WAITLIST_CHOICES).toEqual(contract.WAITLIST_CHOICES);
    expect(api.WAITLIST_LIMITS).toEqual(contract.WAITLIST_LIMITS);
  });
});
