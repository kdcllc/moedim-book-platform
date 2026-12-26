// The per-person free allowance (default $20 across all of a person's books, deleted ones included), the settings that
// replace the deploy fallbacks, one running book per person and the account record behind them. Through the core
// handler over fs stores, a fake workflow and no network.
import { afterAll, describe, expect, it } from "vitest";
import type { AccountRecord } from "../src/ports.js";
import { cleanTempRoots, type Harness, makeHarness, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const MIN = 60_000;
const RUN = { until: "book" } as const;

async function spend(h: Harness, orderId: string, usd: number): Promise<void> {
  await h.stores.costs.add({
    orderId,
    at: "2026-12-01T11:00:00Z",
    kind: "image",
    model: null,
    images: 1,
    latencyMs: null,
    outcome: "ok",
    usd,
  });
}

/** A finished earlier book of `who` that cost `usd`, made straight in the store (as the pipeline's cost log would show). */
async function earlierBook(h: Harness, id: string, usd: number, who = "alice"): Promise<void> {
  await seedOrder(h.stores, { id, ownerId: who });
  await spend(h, id, usd);
}

const run = (h: Harness, id: string, who = "alice", json: unknown = RUN) =>
  h.call("POST", `/api/orders/${id}/run`, { who, json });
const stored = async (h: Harness, id: string) => (await h.stores.orders.get(id))!;
const accountOf = async (h: Harness, who = "alice"): Promise<AccountRecord> => (await h.stores.accounts.get(who))!;

describe("the default allowance", () => {
  it("a first run's cap is the smaller of the book cap and the $20 allowance", async () => {
    const big = makeHarness({ env: { FAMILY_ORDER_CAP: "50" } });
    const a = await big.makeFamilyOrder();
    expect((await run(big, a)).status).toBe(202);
    expect(big.workflow.started[0]!.req.capUsd).toBe(20);
    expect((await stored(big, a)).run.capUsd).toBe(20);

    const small = makeHarness({ env: { FAMILY_ORDER_CAP: "8" } });
    const b = await small.makeFamilyOrder();
    expect((await run(small, b)).status).toBe(202);
    expect(small.workflow.started[0]!.req.capUsd).toBe(8);
  });

  it("USER_CAP_USD and FAMILY_ORDER_CAP are the fallbacks while nothing is saved in the database", async () => {
    const h = makeHarness({ env: { USER_CAP_USD: "12", FAMILY_ORDER_CAP: "30" } });
    const id = await h.makeFamilyOrder();
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(12);
    expect(est.capUsd).toBe(12);
    expect((await h.call("GET", `/api/orders/${id}`)).json.cost.capUsd).toBe(30);
  });

  it("an unset, empty or invalid USER_CAP_USD means $20", async () => {
    for (const v of [undefined, "", "abc", "0", "-5"]) {
      const h = makeHarness({ env: { USER_CAP_USD: v, FAMILY_ORDER_CAP: "50" } });
      const id = await h.makeFamilyOrder();
      expect((await h.call("GET", `/api/orders/${id}/estimate`)).json.allowanceLeftUsd, String(v)).toBe(20);
    }
  });
});

describe("refusing a run when the allowance is used up (402)", () => {
  it("answers 402 with the free-allowance message and leaves the order idle when $19.995 is spent in another book", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 19.995);
    const id = await h.makeFamilyOrder();
    const r = await run(h, id);
    expect(r.status).toBe(402);
    expect(r.json.error).toContain("free allowance");
    expect(r.json.error).toContain("$20.00");
    const o = await stored(h, id);
    expect(o.run.state).toBe("idle");
    expect(o.run.startedAt).toBeNull();
    expect(h.workflow.started).toEqual([]);
  });

  it("at exactly one cent left the run is allowed and capped at one cent", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 19.99);
    const id = await h.makeFamilyOrder();
    const r = await run(h, id);
    expect(r.status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(0.01);
  });

  it("a person with nothing left is refused, and the estimate says nothing is left", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 25);
    const id = await h.makeFamilyOrder();
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(0);
    expect(est.capUsd).toBe(0);
    expect((await run(h, id)).status).toBe(402);
  });

  it("one person's spend does not limit another person", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 25, "alice");
    const id = await h.makeFamilyOrder("bob");
    expect((await run(h, id, "bob")).status).toBe(202);
  });

  it("a deleted book's spend still counts", async () => {
    const h = makeHarness();
    const first = await h.makeFamilyOrder();
    await spend(h, first, 20);
    expect((await h.call("DELETE", `/api/orders/${first}`)).status).toBe(204);
    expect(await h.stores.orders.get(first)).toBeNull();
    expect((await accountOf(h)).orderIds).toContain(first);
    const second = await h.makeFamilyOrder();
    expect((await run(h, second)).status).toBe(402);
    expect((await stored(h, second)).run.state).toBe("idle");
  });
});

describe("the run's cap", () => {
  it("is this book's ledger spend plus what the person has left: $15 elsewhere and $2 here leave $3, so the cap is $5", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 15);
    const id = await h.makeFamilyOrder();
    await h.putWork(id, "ledger.json", { spentUsd: 2 });
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(5);
    expect((await stored(h, id)).run.capUsd).toBe(5);
  });

  it("a requested cap above that is lowered to it, and one below it is kept", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 15);
    const a = await h.makeFamilyOrder();
    expect((await run(h, a, "alice", { until: "book", capUsd: 12 })).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(5);

    const h2 = makeHarness();
    await earlierBook(h2, "fam-aaaaaaaa", 15);
    const b = await h2.makeFamilyOrder();
    expect((await run(h2, b, "alice", { until: "book", capUsd: 3 })).status).toBe(202);
    expect(h2.workflow.started[0]!.req.capUsd).toBe(3);
  });

  it("is rounded down to whole cents", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 7.12345);
    const id = await h.makeFamilyOrder();
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(12.87);
  });
});

describe("one running book per person (409)", () => {
  it("a second book cannot run while the first is running, and is not marked running", async () => {
    const h = makeHarness();
    const first = await h.makeFamilyOrder();
    const second = await h.makeFamilyOrder();
    expect((await run(h, first)).status).toBe(202);
    const r = await run(h, second);
    expect(r.status).toBe(409);
    expect(r.json.error).toBe("You already have a book being made. Wait for it to finish, then try again.");
    const o = await stored(h, second);
    expect(o.run.state).toBe("idle");
    expect(o.run.instanceId).toBeNull();
    expect(h.workflow.started.map((s) => s.orderId)).toEqual([first]);
  });

  it("another person's running book does not block, and the second book runs once the first has ended", async () => {
    const h = makeHarness();
    const first = await h.makeFamilyOrder("alice");
    const second = await h.makeFamilyOrder("alice");
    const other = await h.makeFamilyOrder("bob");
    expect((await run(h, first)).status).toBe(202);
    expect((await run(h, other, "bob")).status).toBe(202);
    expect((await run(h, second)).status).toBe(409);
    h.workflow.statusValue = "done";
    expect((await run(h, second)).status).toBe(202);
    expect((await stored(h, first)).run.state).toBe("done");
    expect((await stored(h, second)).run.state).toBe("running");
  });
});

describe("the account record", () => {
  it("orders made before the account existed are merged on first tracking and count toward the spend", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 5);
    expect(await h.stores.accounts.get("alice")).toBeNull();
    const id = await h.makeFamilyOrder();
    const acc = await accountOf(h);
    expect(acc.orderIds).toContain("fam-aaaaaaaa");
    expect(acc.orderIds).toContain(id);
    expect(acc.orderIds).toHaveLength(2);
    expect((await h.call("GET", `/api/orders/${id}/estimate`)).json.allowanceLeftUsd).toBe(15);
  });

  it("gains each created order once, in order", async () => {
    const h = makeHarness();
    const a = await h.makeOrder();
    const b = await h.makeOrder();
    await h.call("GET", `/api/orders/${a}`);
    expect((await accountOf(h)).orderIds).toEqual([a, b]);
    expect((await accountOf(h)).capOverrideUsd).toBeNull();
    expect(await h.stores.accounts.get("bob")).toBeNull();
  });

  it("lastSeen is refreshed only after more than 5 minutes, and the email is kept when a later request has none", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    const first = await accountOf(h);
    expect(first.firstSeen).toBe("2026-12-01T12:00:00.000Z");
    expect(first.lastSeen).toBe(first.firstSeen);
    expect(first.email).toBeNull();

    h.clock.t += 5 * MIN; // exactly 5 minutes: not yet
    await h.call("GET", `/api/orders/${id}`, { email: "dana@example.com" });
    expect((await accountOf(h)).lastSeen).toBe(first.lastSeen);
    expect((await accountOf(h)).email).toBeNull();

    h.clock.t += 1; // just over 5 minutes
    await h.call("GET", `/api/orders/${id}`, { email: "dana@example.com" });
    const second = await accountOf(h);
    expect(second.lastSeen).toBe("2026-12-01T12:05:00.001Z");
    expect(second.firstSeen).toBe(first.firstSeen);
    expect(second.email).toBe("dana@example.com");

    h.clock.t += 6 * MIN;
    await h.call("GET", `/api/orders/${id}`);
    const third = await accountOf(h);
    expect(third.lastSeen).toBe("2026-12-01T12:11:00.001Z");
    expect(third.email).toBe("dana@example.com");
  });

  it("an account failure does not fail the request and is reported to onError", async () => {
    const boom = new Error("accounts store is down");
    const h = makeHarness({
      wrapStores: (s) => ({
        ...s,
        accounts: {
          get: async () => {
            throw boom;
          },
          put: async () => {
            throw boom;
          },
          list: async () => {
            throw boom;
          },
          delete: async () => {
            throw boom;
          },
        },
      }),
    });
    const id = await h.makeOrder(); // creating still works
    expect(h.errors.length).toBeGreaterThan(0);
    h.errors.length = 0;
    const r = await h.call("GET", `/api/orders/${id}`);
    expect(r.status).toBe(200);
    expect(r.json.orderId).toBe(id);
    expect(h.errors).toContain(boom);
  });
});

describe("limits saved in the database and per-person overrides", () => {
  it("capOverrideUsd replaces the default allowance, for the estimate and the run", async () => {
    const h = makeHarness({ env: { FAMILY_ORDER_CAP: "50" } });
    const id = await h.makeFamilyOrder();
    const acc = await accountOf(h);
    await h.stores.accounts.put({ ...acc, capOverrideUsd: 5 });
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(5);
    expect(est.capUsd).toBe(5);
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(5);
  });

  it("a larger override lifts the allowance but the book cap still applies", async () => {
    const h = makeHarness({ env: { FAMILY_ORDER_CAP: "20" } });
    await earlierBook(h, "fam-aaaaaaaa", 25); // over the default $20
    const id = await h.makeFamilyOrder();
    expect((await run(h, id)).status).toBe(402);
    await h.stores.accounts.put({ ...(await accountOf(h)), capOverrideUsd: 100 });
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(75);
    expect(est.capUsd).toBe(20);
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(20);
  });

  it("after a run was cut to the allowance, raising the person's override gives the next run the book cap again", async () => {
    const h = makeHarness({ env: { FAMILY_ORDER_CAP: "20" } });
    await earlierBook(h, "fam-aaaaaaaa", 15);
    const id = await h.makeFamilyOrder();
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(5); // cut to what was left
    expect((await stored(h, id)).run.capUsd).toBe(5);
    h.workflow.statusValue = "done";
    await h.putWork(id, "ledger.json", { spentUsd: 2 });
    expect((await h.call("GET", `/api/orders/${id}`)).json.run.state).toBe("done");

    await h.stores.accounts.put({ ...(await accountOf(h)), capOverrideUsd: 50 });
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(33);
    expect(est.capUsd).toBe(20); // the book cap, not the old $5
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[1]!.req.capUsd).toBe(20);
    expect((await stored(h, id)).run.capUsd).toBe(20);
  });

  it("an override lower than the spend so far refuses the run", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 4);
    const id = await h.makeFamilyOrder();
    await h.stores.accounts.put({ ...(await accountOf(h)), capOverrideUsd: 3 });
    const r = await run(h, id);
    expect(r.status).toBe(402);
    expect(r.json.error).toContain("$3.00");
  });

  it("database settings replace USER_CAP_USD and FAMILY_ORDER_CAP, and later saves take effect at once", async () => {
    const h = makeHarness({ env: { USER_CAP_USD: "30", FAMILY_ORDER_CAP: "25" } });
    const id = await h.makeFamilyOrder();
    let est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect([est.allowanceLeftUsd, est.capUsd]).toEqual([30, 25]);

    const rec = await h.stores.settings.put({
      id: "global",
      userCapUsd: 6,
      orderCapUsd: 4,
      admins: [],
      updatedAt: "t",
      updatedBy: null,
    });
    est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect([est.allowanceLeftUsd, est.capUsd]).toEqual([6, 4]);
    expect((await h.call("GET", `/api/orders/${id}`)).json.cost.capUsd).toBe(4);

    await h.stores.settings.put({ ...rec, userCapUsd: 3, orderCapUsd: 10 });
    est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect([est.allowanceLeftUsd, est.capUsd]).toEqual([3, 3]);
    expect((await run(h, id)).status).toBe(202);
    expect(h.workflow.started[0]!.req.capUsd).toBe(3);
  });

  it("a settings store that fails is reported and the deploy fallbacks are used", async () => {
    const boom = new Error("settings store is down");
    const h = makeHarness({
      env: { USER_CAP_USD: "9", FAMILY_ORDER_CAP: "50" },
      wrapStores: (s) => ({
        ...s,
        settings: {
          get: async () => {
            throw boom;
          },
          put: async () => {
            throw boom;
          },
        },
      }),
    });
    const id = await h.makeFamilyOrder();
    const est = await h.call("GET", `/api/orders/${id}/estimate`);
    expect(est.status).toBe(200);
    expect([est.json.allowanceLeftUsd, est.json.capUsd]).toEqual([9, 9]);
    expect(h.errors).toContain(boom);
  });
});

describe("the estimate", () => {
  it("allowanceLeftUsd is rounded to cents while capUsd is clamped down to whole cents", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 7.12345);
    const id = await h.makeFamilyOrder();
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(12.88);
    expect(est.capUsd).toBe(12.87);
    expect(est.expectedUsd).toBeGreaterThan(0);
    expect(est.worstUsd).toBeGreaterThanOrEqual(est.expectedUsd);
  });

  it("counts this book's ledger spend against the allowance and keeps the cap at ledger + left", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.putWork(id, "ledger.json", { spentUsd: 4 });
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(16);
    expect(est.capUsd).toBe(20);
  });

  it("never reports a negative allowance", async () => {
    const h = makeHarness();
    await earlierBook(h, "fam-aaaaaaaa", 30);
    const id = await h.makeFamilyOrder();
    const est = (await h.call("GET", `/api/orders/${id}/estimate`)).json;
    expect(est.allowanceLeftUsd).toBe(0);
    expect(est.capUsd).toBe(0);
  });
});
