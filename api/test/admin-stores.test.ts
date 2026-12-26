// The fs adapter's accounts, settings, listByOwner and sumByOrders (the stores behind the admin portal and the allowance).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { type AccountRecord, ConflictError, type CostEntry, NotFoundError, type SettingsRecord } from "../src/ports.js";
import { cleanTempRoots, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const fresh = () => {
  const root = tempRoot();
  return { root, s: createFsStores(root) };
};

const account = (over: Partial<AccountRecord> = {}): AccountRecord => ({
  id: "user-dana-1",
  email: "dana@example.com",
  firstSeen: "2026-12-01T12:00:00.000Z",
  lastSeen: "2026-12-01T12:00:00.000Z",
  orderIds: [],
  capOverrideUsd: null,
  ...over,
});

const settings = (over: Partial<SettingsRecord> = {}): SettingsRecord => ({
  id: "global",
  userCapUsd: 20,
  orderCapUsd: 20,
  admins: [],
  updatedAt: "2026-12-01T12:00:00.000Z",
  updatedBy: null,
  ...over,
});

const cost = (orderId: string, usd: number | undefined, at = "2026-12-01T12:00:00Z"): CostEntry =>
  ({ orderId, at, kind: "claude", model: "m", latencyMs: 1, outcome: "ok", usd }) as CostEntry;

describe("fs account store", () => {
  it("create assigns an etag and get returns the record; an unknown person is null", async () => {
    const { s } = fresh();
    const made = await s.accounts.put(account({ orderIds: ["fam-aaaaaaaa"] }));
    expect(made.etag).toBeTruthy();
    expect(made).toMatchObject({
      id: "user-dana-1",
      email: "dana@example.com",
      orderIds: ["fam-aaaaaaaa"],
      capOverrideUsd: null,
    });
    expect(await s.accounts.get("user-dana-1")).toEqual({ ...made, profile: null });
    expect(await s.accounts.get("user-noa-2")).toBeNull();
  });

  it("put with the current etag replaces and issues a new etag", async () => {
    const { s } = fresh();
    const made = await s.accounts.put(account());
    const next = await s.accounts.put({ ...made, capOverrideUsd: 35, orderIds: ["fam-aaaaaaaa"] });
    expect(next.etag).toBeTruthy();
    expect(next.etag).not.toBe(made.etag);
    const got = await s.accounts.get("user-dana-1");
    expect(got).toEqual({ ...next, profile: null });
    expect(got!.capOverrideUsd).toBe(35);
  });

  it("a duplicate create is ConflictError and the stored record is unchanged", async () => {
    const { s } = fresh();
    const made = await s.accounts.put(account());
    await expect(s.accounts.put(account({ capOverrideUsd: 99 }))).rejects.toBeInstanceOf(ConflictError);
    expect(await s.accounts.get("user-dana-1")).toEqual({ ...made, profile: null });
  });

  it("a stale etag is ConflictError and nothing is written", async () => {
    const { s } = fresh();
    const made = await s.accounts.put(account());
    const next = await s.accounts.put({ ...made, capOverrideUsd: 30 });
    await expect(s.accounts.put({ ...made, capOverrideUsd: 40 })).rejects.toBeInstanceOf(ConflictError);
    expect((await s.accounts.get("user-dana-1"))!.capOverrideUsd).toBe(30);
    expect((await s.accounts.get("user-dana-1"))!.etag).toBe(next.etag);
  });

  it("put with an etag for a record that does not exist is NotFoundError", async () => {
    const { s } = fresh();
    await expect(s.accounts.put(account({ etag: "never-issued" }))).rejects.toBeInstanceOf(NotFoundError);
    expect(await s.accounts.get("user-dana-1")).toBeNull();
  });

  it("list returns every account, and [] before any exists", async () => {
    const { s } = fresh();
    expect(await s.accounts.list()).toEqual([]);
    await s.accounts.put(account({ id: "user-dana-1" }));
    await s.accounts.put(account({ id: "user-noa-2", email: "noa@example.com" }));
    const list = await s.accounts.list();
    expect(list.map((a) => a.id).sort()).toEqual(["user-dana-1", "user-noa-2"]);
    expect(list.find((a) => a.id === "user-noa-2")!.email).toBe("noa@example.com");
  });

  it("the file name is the sha-256 of the userId, never the userId itself", async () => {
    const { root, s } = fresh();
    const id = "Dana/../Secret user id"; // not a safe path segment: hashing makes it one
    await s.accounts.put(account({ id }));
    const names = readdirSync(path.join(root, "accounts"));
    expect(names).toEqual([`${createHash("sha256").update(id).digest("hex")}.json`]);
    expect(names.join("")).not.toContain("Dana");
    expect(names.join("")).not.toContain("Secret");
    expect(JSON.parse(readFileSync(path.join(root, "accounts", names[0]!), "utf8")).id).toBe(id);
    expect((await s.accounts.get(id))!.id).toBe(id);
  });

  it("list ignores files that are not .json", async () => {
    const { root, s } = fresh();
    await s.accounts.put(account());
    writeFileSync(path.join(root, "accounts", "notes.txt"), "x");
    expect((await s.accounts.list()).map((a) => a.id)).toEqual(["user-dana-1"]);
  });
});

describe("fs settings store", () => {
  it("get is null before the first save; put creates, then replaces with the etag", async () => {
    const { s } = fresh();
    expect(await s.settings.get()).toBeNull();
    const made = await s.settings.put(settings({ userCapUsd: 25, admins: ["noa@example.com"] }));
    expect(made.etag).toBeTruthy();
    expect(await s.settings.get()).toEqual(made);
    const next = await s.settings.put({ ...made, userCapUsd: 30, orderCapUsd: 12 });
    expect(next.etag).not.toBe(made.etag);
    expect(await s.settings.get()).toMatchObject({
      id: "global",
      userCapUsd: 30,
      orderCapUsd: 12,
      admins: ["noa@example.com"],
    });
  });

  it("a second create and a stale etag are ConflictError", async () => {
    const { s } = fresh();
    const made = await s.settings.put(settings());
    await expect(s.settings.put(settings({ userCapUsd: 99 }))).rejects.toBeInstanceOf(ConflictError);
    await s.settings.put({ ...made, userCapUsd: 21 });
    await expect(s.settings.put({ ...made, userCapUsd: 22 })).rejects.toBeInstanceOf(ConflictError);
    expect((await s.settings.get())!.userCapUsd).toBe(21);
  });

  it("put with an etag when nothing is stored is NotFoundError", async () => {
    const { s } = fresh();
    await expect(s.settings.put(settings({ etag: "x" }))).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("fs orders.listByOwner", () => {
  it("returns only that owner's orders, any run state", async () => {
    const { s } = fresh();
    await seedOrder(s, { id: "fam-aaaaaaaa", ownerId: "dana" });
    await seedOrder(s, { id: "fam-bbbbbbbb", ownerId: "noa" });
    const running = await seedOrder(s, { id: "fam-cccccccc", ownerId: "dana" });
    await s.orders.put({ ...running, run: { ...running.run, state: "running" } });
    expect((await s.orders.listByOwner("dana")).map((o) => o.id).sort()).toEqual(["fam-aaaaaaaa", "fam-cccccccc"]);
    expect((await s.orders.listByOwner("noa")).map((o) => o.id)).toEqual(["fam-bbbbbbbb"]);
    expect(await s.orders.listByOwner("nobody")).toEqual([]);
  });

  it("is [] when no order was ever stored, and skips non-.json files", async () => {
    const { root, s } = fresh();
    expect(await s.orders.listByOwner("dana")).toEqual([]);
    await seedOrder(s, { id: "fam-aaaaaaaa", ownerId: "dana" });
    mkdirSync(path.join(root, "orders"), { recursive: true });
    writeFileSync(path.join(root, "orders", "readme.txt"), "x");
    expect((await s.orders.listByOwner("dana")).map((o) => o.id)).toEqual(["fam-aaaaaaaa"]);
  });
});

describe("fs costs.sumByOrders", () => {
  it("sums the usd of every entry of every listed order", async () => {
    const { s } = fresh();
    await s.costs.add(cost("fam-aaaaaaaa", 1.5));
    await s.costs.add(cost("fam-aaaaaaaa", 0.25));
    await s.costs.add(cost("fam-bbbbbbbb", 4));
    await s.costs.add(cost("fam-cccccccc", 100));
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa", "fam-bbbbbbbb"])).toBeCloseTo(5.75, 10);
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBeCloseTo(1.75, 10);
  });

  it("is 0 for an empty list and for orders without a cost file", async () => {
    const { s } = fresh();
    await s.costs.add(cost("fam-aaaaaaaa", 3));
    expect(await s.costs.sumByOrders([])).toBe(0);
    expect(await s.costs.sumByOrders(["fam-bbbbbbbb", "fam-cccccccc"])).toBe(0);
  });

  it("is 0 for orders whose entries carry no cost", async () => {
    const { s } = fresh();
    await s.costs.add(cost("fam-aaaaaaaa", 0));
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBe(0);
  });

  it("refuses a bad order id", async () => {
    const { s } = fresh();
    await expect(s.costs.sumByOrders(["../x"])).rejects.toThrow("bad path");
    await expect(s.costs.sumByOrders(["fam-aaaaaaaa", "A B"])).rejects.toThrow("bad path");
  });
});
