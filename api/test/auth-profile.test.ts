// PUT /api/auth/profile, needsProfile on GET /api/auth/me, and the profile fields of AdminPerson (ux-api.md § Sign-in).
// Synthetic people only.
import { afterAll, describe, expect, it } from "vitest";
import { ConflictError, type Stores } from "../src/ports.js";
import { cleanTempRoots, type Harness, makeHarness, must, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.test" };
const ADA = { who: "u-ada", email: "ada@example.test" };
// biome-ignore lint/style/useNamingConvention: environment variable name
const ENV = { OWNER_EMAIL: OWNER.email };

const me = (h: Harness, w = ADA) => h.call("GET", "/api/auth/me", { who: w.who, email: w.email });
const put = (h: Harness, json: unknown, w = ADA) =>
  h.call("PUT", "/api/auth/profile", { who: w.who, email: w.email, json });

describe("GET /api/auth/me needsProfile", () => {
  it("is true without a profile and false after one is saved", async () => {
    const h = makeHarness({ env: ENV });
    const before = await me(h);
    expect(before.status).toBe(200);
    expect(before.json).toEqual({ email: ADA.email, profile: null, needsProfile: true });
    expect((await put(h, { name: "Ada" })).status).toBe(200);
    const after = await me(h);
    expect(after.json.needsProfile).toBe(false);
    expect(after.json.profile.name).toBe("Ada");
  });
});

describe("PUT /api/auth/profile", () => {
  it("401 when signed out", async () => {
    const h = makeHarness({ env: ENV });
    const r = await h.call("PUT", "/api/auth/profile", { who: null, json: { name: "Ada" } });
    expect(r.status).toBe(401);
    expect(await h.stores.accounts.list()).toEqual([]);
  });

  it("trims, applies the defaults, stores on the account (made when missing, with the earlier orders)", async () => {
    const h = makeHarness({ env: ENV });
    await seedOrder(h.stores, { id: "fam-aaaaaaaa", ownerId: ADA.who });
    const r = await put(h, { name: "  Ada Test  ", extra: "ignored" });
    expect(r.status).toBe(200);
    const want = { name: "Ada Test", heardFrom: null, place: null, updatesOptIn: false, updatedAt: r.json.updatedAt };
    expect(r.json).toEqual(want);
    expect(Date.parse(r.json.updatedAt)).toBe(h.clock.t);
    const a = must(await h.stores.accounts.get(ADA.who));
    expect(a.profile).toEqual(want);
    expect(a.orderIds).toEqual(["fam-aaaaaaaa"]);
    expect(a.email).toBe(ADA.email);
  });

  it("keeps the other account fields, trims place, and treats a blank place as null", async () => {
    const h = makeHarness({ env: ENV });
    await h.stores.accounts.put({
      id: ADA.who,
      email: ADA.email,
      firstSeen: "t0",
      lastSeen: "t0",
      orderIds: ["fam-gone0000"],
      capOverrideUsd: 33,
    });
    const r = await put(h, { name: "Ada", place: "  Haifa ", heardFrom: "friend", updatesOptIn: true });
    expect(r.json).toMatchObject({ place: "Haifa", heardFrom: "friend", updatesOptIn: true });
    expect(await h.stores.accounts.get(ADA.who)).toMatchObject({ capOverrideUsd: 33, orderIds: ["fam-gone0000"] });
    expect((await put(h, { name: "Ada", place: "   " })).json.place).toBeNull();
  });

  it("accepts exactly 80 characters for name and place", async () => {
    const h = makeHarness({ env: ENV });
    const r = await put(h, { name: "n".repeat(80), place: "p".repeat(80) });
    expect(r.status).toBe(200);
    expect(r.json.name).toHaveLength(80);
    expect(r.json.place).toHaveLength(80);
  });

  it.each([
    ["empty name", { name: "" }],
    ["blank name", { name: "   " }],
    ["no name", {}],
    ["non-string name", { name: 5 }],
    ["81-character name", { name: "n".repeat(81) }],
    ["control character in the name", { name: "Ada\u0007b" }],
    ["newline in the name", { name: "Ada\nb" }],
    ["unknown heardFrom", { name: "Ada", heardFrom: "billboard" }],
    ["81-character place", { name: "Ada", place: "p".repeat(81) }],
    ["non-string place", { name: "Ada", place: 9 }],
    ["control character in the place", { name: "Ada", place: "Hai\u0007fa" }],
    ["newline in the place", { name: "Ada", place: "Hai\nfa" }],
    ["non-boolean updatesOptIn", { name: "Ada", updatesOptIn: "yes" }],
    ["a body that is not an object", ["Ada"]],
  ])("400 for %s, storing nothing", async (_label, body) => {
    const h = makeHarness({ env: ENV });
    const r = await put(h, body);
    expect(r.status).toBe(400);
    expect(typeof r.json.error).toBe("string");
    expect(await h.stores.accounts.get(ADA.who)).toBeNull();
  });

  /** Stores whose first `conflicts` account writes meet a concurrent change. */
  const conflicting = (conflicts: number) => {
    const seen = { puts: 0 };
    const h = makeHarness({
      env: ENV,
      wrapStores: (s: Stores) => ({
        ...s,
        accounts: {
          ...s.accounts,
          put: (a) => {
            if (++seen.puts <= conflicts) return Promise.reject(new ConflictError());
            return s.accounts.put(a);
          },
        },
      }),
    });
    return { h, seen };
  };

  it("retries once after one conflict", async () => {
    const { h, seen } = conflicting(1);
    expect((await put(h, { name: "Ada" })).status).toBe(200);
    expect(seen.puts).toBe(2);
  });

  it("409 after two conflicts", async () => {
    const { h, seen } = conflicting(2);
    const r = await put(h, { name: "Ada" });
    expect(r.status).toBe(409);
    expect(seen.puts).toBe(2);
    expect(await h.stores.accounts.get(ADA.who)).toBeNull();
  });
});

describe("AdminPerson profile fields", () => {
  it("are filled from the profile, and null or false without one", async () => {
    const h = makeHarness({ env: ENV });
    await put(h, { name: "Ada", heardFrom: "search", place: "Haifa", updatesOptIn: true });
    await h.stores.accounts.put({
      id: "u-noa",
      email: "noa@example.test",
      firstSeen: "t0",
      lastSeen: "t0",
      orderIds: [],
      capOverrideUsd: null,
    });
    const r = await h.call("GET", "/api/admin/people", { who: OWNER.who, email: OWNER.email });
    expect(r.status).toBe(200);
    const by = (id: string) => r.json.find((p: { userId: string }) => p.userId === id);
    expect(by(ADA.who)).toMatchObject({ name: "Ada", heardFrom: "search", place: "Haifa", updatesOptIn: true });
    expect(by("u-noa")).toMatchObject({ name: null, heardFrom: null, place: null, updatesOptIn: false });
  });
});
