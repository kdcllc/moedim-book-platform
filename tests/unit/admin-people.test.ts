import { describe, expect, it } from "vitest";
import { filterPeople, sortPeople } from "../../src/admin/views/people";
import type { AdminPerson } from "../../src/create/api-types";

const p = (userId: string, over: Partial<AdminPerson> = {}): AdminPerson => ({
  userId,
  email: `${userId}@example.com`,
  firstSeen: "2026-01-01T00:00:00.000Z",
  lastSeen: "2026-01-01T00:00:00.000Z",
  books: 0,
  spentUsd: 0,
  capUsd: 20,
  capOverrideUsd: null,
  admin: false,
  owner: false,
  name: null,
  heardFrom: null,
  place: null,
  updatesOptIn: false,
  ...over,
});

describe("filterPeople", () => {
  const list = [p("u-dana", { email: "Dana@Example.com" }), p("u-noa"), p("entra-1", { email: null })];
  it("keeps everyone for an empty or blank query", () => {
    expect(filterPeople(list, "")).toHaveLength(3);
    expect(filterPeople(list, "   ")).toHaveLength(3);
  });
  it("matches email case-insensitively", () => {
    expect(filterPeople(list, "DANA").map((x) => x.userId)).toEqual(["u-dana"]);
  });
  it("matches userId, including people without an email", () => {
    expect(filterPeople(list, "ENTRA").map((x) => x.userId)).toEqual(["entra-1"]);
  });
  it("returns nothing when nothing matches and does not mutate", () => {
    expect(filterPeople(list, "zzz")).toEqual([]);
    expect(list).toHaveLength(3);
  });
});

describe("sortPeople", () => {
  const list = [
    p("a", { lastSeen: "2026-03-01T00:00:00.000Z", spentUsd: 5, books: 1 }),
    p("b", { lastSeen: "2026-05-01T00:00:00.000Z", spentUsd: 1, books: 3 }),
    p("c", { lastSeen: "2026-04-01T00:00:00.000Z", spentUsd: 5, books: 2 }),
    p("d", { lastSeen: "not a date", spentUsd: 0, books: 2 }),
  ];
  const ids = (x: AdminPerson[]) => x.map((y) => y.userId);
  it("sorts by last seen, newest first", () => {
    expect(ids(sortPeople(list, "lastSeen", "desc"))).toEqual(["b", "c", "a", "d"]);
    expect(ids(sortPeople(list, "lastSeen", "asc"))).toEqual(["d", "a", "c", "b"]);
  });
  it("keeps ties in their original order in both directions", () => {
    expect(ids(sortPeople(list, "spent", "desc"))).toEqual(["a", "c", "b", "d"]);
    expect(ids(sortPeople(list, "spent", "asc"))).toEqual(["d", "b", "a", "c"]);
    expect(ids(sortPeople(list, "books", "desc"))).toEqual(["b", "c", "d", "a"]);
  });
  it("returns a copy", () => {
    const out = sortPeople(list, "books", "asc");
    expect(out).not.toBe(list);
    expect(ids(list)).toEqual(["a", "b", "c", "d"]);
  });
});
