// The hosted API's contract (docs/family-book/ux-api.md): createCoreHandler over fs stores in a temp dir, a fake
// Workflow and a principal reader keyed by a test header. No network.
import { createHash } from "node:crypto";
import { utimesSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { textHash } from "../src/pipeline.js";
import { ConflictError } from "../src/ports.js";
import { bookRecord, cleanTempRoots, dec, enc, JPG, makeHarness, PEOPLE, PNG, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const UNKNOWN = "fam-00000000";

describe("sign-in and routing", () => {
  it("answers 401 sign in first without a principal, also for an unknown /api route", async () => {
    const h = makeHarness();
    for (const [m, p] of [
      ["GET", `/api/orders/${UNKNOWN}`],
      ["POST", "/api/orders"],
      ["GET", "/api/nothing"],
    ] as const) {
      const r = await h.call(m, p, { who: null });
      expect(r.status).toBe(401);
      expect(r.json).toEqual({ error: "sign in first" });
    }
  });

  it("answers 404 for a path outside /api and for unknown routes when signed in", async () => {
    const h = makeHarness();
    expect((await h.call("GET", "/other")).status).toBe(404);
    expect((await h.call("GET", "/api/nothing")).status).toBe(404);
    expect((await h.call("GET", "/api/orders")).status).toBe(404);
    expect((await h.call("PATCH", `/api/orders/${UNKNOWN}`)).status).toBe(404);
  });

  it("answers 400 for a malformed order id", async () => {
    const h = makeHarness();
    expect((await h.call("GET", "/api/orders/BAD_ID")).status).toBe(400);
    expect((await h.call("GET", "/api/orders/%E0%A4%A")).status).toBe(400);
  });

  it("answers a plain 500 without details and reports the cause to onError", async () => {
    const h = makeHarness({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          get: async () => {
            throw new Error("secret /srv/path key=abc");
          },
        },
      }),
    });
    const r = await h.call("GET", `/api/orders/${UNKNOWN}`);
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "something went wrong" });
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(h.errors).toHaveLength(1);
  });
});

describe("POST /api/orders", () => {
  it("creates an order (201) with the OrderView shape, an owner and an audit entry", async () => {
    const h = makeHarness();
    const r = await h.call("POST", "/api/orders", { json: { consent: true, adult: true } });
    expect(r.status).toBe(201);
    expect(Object.keys(r.json)).toEqual([
      "orderId",
      "step",
      "family",
      "photos",
      "checks",
      "descriptions",
      "sheets",
      "pages",
      "pagesTotal",
      "run",
      "cost",
      "readerUrl",
      "pdfUrl",
      "share",
      "baseBook",
    ]);
    expect(r.json.orderId).toMatch(/^fam-[0-9a-f]{8}$/);
    expect(r.json.step).toBe("start");
    expect(r.json.family).toEqual({ people: [], titleLine: null, dedication: null });
    expect(r.json.run.state).toBe("idle");
    expect(r.json.cost).toEqual({ spentUsd: 0, capUsd: 20 });
    expect(typeof r.json.pagesTotal).toBe("number");
    expect(r.json.readerUrl).toBeNull();
    expect(r.json.pdfUrl).toBeNull();
    expect(r.headers["cache-control"]).toBe("no-store");
    const stored = await h.stores.orders.get(r.json.orderId);
    expect(stored?.ownerId).toBe("alice");
    expect(stored?.consent.adult).toBe(true);
  });

  it("stores an optional termsVersion in consent and omits it when absent", async () => {
    const h = makeHarness();
    const a = await h.call("POST", "/api/orders", { json: { consent: true, adult: true, termsVersion: "2026-12" } });
    expect(a.status).toBe(201);
    const storedA = await h.stores.orders.get(a.json.orderId);
    expect(storedA?.consent).toEqual({ adult: true, at: expect.any(String), termsVersion: "2026-12" });
    const b = await h.call("POST", "/api/orders", { json: { consent: true, adult: true } });
    expect(b.status).toBe(201);
    const storedB = await h.stores.orders.get(b.json.orderId);
    expect(storedB?.consent).not.toHaveProperty("termsVersion");
  });

  it("400 for an empty, blank, non-string or too long termsVersion and creates no order", async () => {
    const h = makeHarness();
    for (const bad of ["", "   ", 5, null, "x".repeat(41)]) {
      const r = await h.call("POST", "/api/orders", { json: { consent: true, adult: true, termsVersion: bad } });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe("termsVersion must be a non-empty string of at most 40 characters");
    }
    expect(await h.stores.orders.listByOwner("alice")).toHaveLength(0);
    const ok = await h.call("POST", "/api/orders", {
      json: { consent: true, adult: true, termsVersion: "x".repeat(40) },
    });
    expect(ok.status).toBe(201);
  });

  it("400 without consent or adult, 415 for a non-JSON body, 400 for invalid JSON, 413 for a huge body", async () => {
    const h = makeHarness();
    expect((await h.call("POST", "/api/orders", { json: { consent: true, adult: false } })).status).toBe(400);
    expect((await h.call("POST", "/api/orders", { json: { consent: true } })).status).toBe(400);
    expect((await h.call("POST", "/api/orders", { json: [1] })).status).toBe(400);
    expect((await h.call("POST", "/api/orders", { type: "text/plain", body: enc("{}") })).status).toBe(415);
    expect((await h.call("POST", "/api/orders", { type: "application/json", body: enc("{nope") })).status).toBe(400);
    const big = enc(JSON.stringify({ consent: true, adult: true, pad: "x".repeat(1024 * 1024 + 1) }));
    expect((await h.call("POST", "/api/orders", { type: "application/json", body: big })).status).toBe(413);
  });

  it("writes an audit userHash of 64 lowercase hex characters that is not the user id", async () => {
    const h = makeHarness();
    const id = await h.makeOrder("alice-user-id");
    expect(h.audits).toHaveLength(1);
    const a = h.audits[0]!;
    expect(a.action).toBe("order.create");
    expect(a.orderId).toBe(id);
    expect(a.userHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.userHash).not.toBe("alice-user-id");
    expect(a.userHash).toBe(createHash("sha256").update("alice-user-id").digest("hex"));
    expect(JSON.stringify(a)).not.toContain("alice-user-id");
  });
});

describe("GET/DELETE /api/orders/:id", () => {
  it("gets the caller's order and answers 404 for an unknown one", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    const r = await h.call("GET", `/api/orders/${id}`);
    expect(r.status).toBe(200);
    expect(r.json.orderId).toBe(id);
    expect(r.json.pagesTotal).toBeGreaterThan(0);
    const miss = await h.call("GET", `/api/orders/${UNKNOWN}`);
    expect(miss.status).toBe(404);
    expect(miss.json).toEqual({ error: "unknown order" });
  });

  it("DELETE removes the order, its files and records an audit entry (204)", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.stores.files.put("photos", id, "ima/1.png", PNG, "image/png");
    await h.stores.files.put("pdf", id, "book.pdf", enc("%PDF"), "application/pdf");
    const r = await h.call("DELETE", `/api/orders/${id}`);
    expect(r.status).toBe(204);
    expect(r.body).toBeNull();
    expect(await h.stores.orders.get(id)).toBeNull();
    expect(await h.stores.files.list("photos", id)).toEqual([]);
    expect(await h.stores.files.list("pdf", id)).toEqual([]);
    expect(h.audits.map((a) => a.action)).toEqual(["order.create", "order.delete"]);
    expect((await h.call("GET", `/api/orders/${id}`)).status).toBe(404);
  });

  it("DELETE of another user's order is 403 and leaves it in place; an unknown order is 403 too", async () => {
    const h = makeHarness();
    const id = await h.makeOrder("alice");
    const r = await h.call("DELETE", `/api/orders/${id}`, { who: "mallory" });
    expect(r.status).toBe(403);
    expect(await h.stores.orders.get(id)).not.toBeNull();
    expect((await h.call("DELETE", `/api/orders/${UNKNOWN}`)).status).toBe(403);
  });

  it("DELETE while a run is in progress is 409", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    expect((await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } })).status).toBe(202);
    expect((await h.call("DELETE", `/api/orders/${id}`)).status).toBe(409);
    expect(await h.stores.orders.get(id)).not.toBeNull();
  });
});

describe("owner isolation: a second user sees nothing of the first user's order", () => {
  it("every GET/PUT/POST of the order by another user is 404 with the same body as an unknown order", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder("alice");
    await h.stores.files.put("pdf", id, "book.pdf", enc("%PDF"), "application/pdf");
    await h.stores.files.put("work", id, "sheets/ima.png", PNG, "image/png");
    const routes: Array<[string, (oid: string) => string, Parameters<typeof h.call>[2]]> = [
      ["GET", (o) => `/api/orders/${o}`, {}],
      ["PUT", (o) => `/api/orders/${o}/family`, { json: { people: PEOPLE } }],
      ["PUT", (o) => `/api/orders/${o}/step`, { json: { step: "family" } }],
      ["PUT", (o) => `/api/orders/${o}/photos/ima/1`, { type: "image/png", body: PNG }],
      ["DELETE", (o) => `/api/orders/${o}/photos/ima/1`, {}],
      ["GET", (o) => `/api/orders/${o}/estimate`, {}],
      ["POST", (o) => `/api/orders/${o}/run`, { json: { until: "descriptions" } }],
      ["PUT", (o) => `/api/orders/${o}/descriptions/ima`, { json: { description: "tall" } }],
      ["GET", (o) => `/api/orders/${o}/files/sheets/ima.png`, {}],
      ["GET", (o) => `/api/orders/${o}/pdf`, {}],
    ];
    for (const [method, url, o] of routes) {
      const other = await h.call(method, url(id), { ...o, who: "mallory" });
      const unknown = await h.call(method, url(UNKNOWN), { ...o, who: "mallory" });
      expect(other.status, `${method} ${url(id)}`).toBe(404);
      expect(other.body, `${method} ${url(id)} body`).toEqual(unknown.body);
    }
    // nothing of alice's order changed
    const mine = await h.call("GET", `/api/orders/${id}`, { who: "alice" });
    expect(mine.json.step).toBe("start"); // the other user's PUT step "family" changed nothing
    expect(mine.json.run.state).toBe("idle");
    expect(h.workflow.started).toHaveLength(0);
  });
});

describe("PUT family, step", () => {
  it("saves the family (200), and 400 with problems for an invalid one", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    const ok = await h.call("PUT", `/api/orders/${id}/family`, {
      json: { people: PEOPLE, titleLine: "T", dedication: "D" },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.family.people.map((p: any) => p.id)).toEqual(["ima", "abba", "ava"]);
    expect(ok.json.family.titleLine).toBe("T");
    expect(ok.json.family.dedication).toBe("D");
    const bad = await h.call("PUT", `/api/orders/${id}/family`, {
      json: { people: [{ id: "BAD", name: "", role: "x", ageGroup: "y" }] },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe("the family is not valid");
    expect(bad.json.problems.length).toBeGreaterThan(0);
    expect((await h.call("PUT", `/api/orders/${id}/family`, { json: [] })).status).toBe(400);
    expect((await h.call("PUT", `/api/orders/${id}/family`, { type: "text/plain", body: enc("x") })).status).toBe(415);
  });

  it("removing a person deletes that person's photos, checks and generated description", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.stores.files.put("photos", id, "ava/1.png", PNG, "image/png");
    await h.putWork(id, "photo-checks.json", {
      ava: [{ file: "/x/photos/ava/1.png", usable: true, problems: [] }],
      ima: [],
    });
    await h.putWork(id, "descriptions.json", {
      ava: { description: "small", edited: false },
      ima: { description: "tall", edited: true },
    });
    const r = await h.call("PUT", `/api/orders/${id}/family`, {
      json: { people: PEOPLE.filter((p) => p.id !== "ava") },
    });
    expect(r.status).toBe(200);
    expect(await h.stores.files.list("photos", id)).toEqual([]);
    const checks = JSON.parse(dec((await h.stores.files.get("work", id, "photo-checks.json"))!.bytes));
    expect(checks.ava).toBeUndefined();
    const desc = JSON.parse(dec((await h.stores.files.get("work", id, "descriptions.json"))!.bytes));
    expect(desc.ava).toBeUndefined();
    expect(desc.ima.edited).toBe(true);
  });

  it("PUT step stores the step (204); an unknown step is 400; a body over 1 MiB is 413", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    const r = await h.call("PUT", `/api/orders/${id}/step`, { json: { step: "photos" } });
    expect(r.status).toBe(204);
    expect((await h.stores.orders.get(id))?.step).toBe("photos");
    expect((await h.call("PUT", `/api/orders/${id}/step`, { json: { step: "nope" } })).status).toBe(400);
    const big = enc(JSON.stringify({ step: "photos", pad: "x".repeat(1024 * 1024 + 1) }));
    expect((await h.call("PUT", `/api/orders/${id}/step`, { type: "application/json", body: big })).status).toBe(413);
  });

  it("answers 409 for a stale etag that keeps conflicting", async () => {
    let conflicts = 0;
    const h = makeHarness({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          put: async (o) => {
            conflicts++;
            throw new ConflictError();
          },
        },
      }),
    });
    const id = `fam-${"1".repeat(8)}`;
    await seedOrder(h.stores, { id });
    const r = await h.call("PUT", `/api/orders/${id}/step`, { json: { step: "photos" } });
    expect(r.status).toBe(409);
    expect(conflicts).toBe(2); // one try and one retry
  });
});

describe("photos", () => {
  it("PUT stores a PNG and a JPEG (200, listed with a url and bytes); a new one replaces the other type", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    const png = await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: PNG });
    expect(png.status).toBe(200);
    expect(png.json.photos.ima).toHaveLength(1);
    expect(png.json.photos.ima[0].n).toBe(1);
    expect(png.json.photos.ima[0].bytes).toBe(PNG.length);
    expect(png.json.photos.ima[0].url).toMatch(new RegExp(`^/api/orders/${id}/files/photos/ima-1\\.png\\?v=\\d+$`));
    const jpg = await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/jpeg", body: JPG });
    expect(jpg.status).toBe(200);
    expect(jpg.json.photos.ima).toHaveLength(1);
    expect(jpg.json.photos.ima[0].url).toContain("ima-1.jpg");
    expect((await h.stores.files.list("photos", id)).map((f) => f.path)).toEqual(["ima/1.jpg"]);
  });

  it("rejects a .png header with JPEG bytes and a JPEG header with PNG bytes (415), storing nothing", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: JPG })).status).toBe(415);
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/jpeg", body: PNG })).status).toBe(415);
    expect(
      (await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: enc("not an image") })).status,
    ).toBe(415);
    expect(await h.stores.files.list("photos", id)).toEqual([]);
  });

  it("validates n, the person, the type, an empty body and the size", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/4`, { type: "image/png", body: PNG })).status).toBe(400);
    expect((await h.call("PUT", `/api/orders/${id}/photos/BAD/1`, { type: "image/png", body: PNG })).status).toBe(400);
    expect((await h.call("PUT", `/api/orders/${id}/photos/zed/1`, { type: "image/png", body: PNG })).status).toBe(404);
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/gif", body: PNG })).status).toBe(415);
    expect(
      (await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: new Uint8Array(0) })).status,
    ).toBe(400);
    const huge = new Uint8Array(5 * 1024 * 1024 + 1);
    huge.set(PNG);
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: huge })).status).toBe(413);
  });

  it("DELETE removes the photo and prunes its photo-checks.json entry only", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: PNG });
    await h.call("PUT", `/api/orders/${id}/photos/ima/2`, { type: "image/png", body: PNG });
    await h.putWork(id, "photo-checks.json", {
      ima: [
        { file: "C:\\ws\\family-test\\x\\photos\\ima\\1.png", usable: true, problems: [] },
        { file: "/ws/family-test/x/photos/ima/2.png", usable: false, problems: ["blurry"] },
      ],
    });
    const r = await h.call("DELETE", `/api/orders/${id}/photos/ima/1`);
    expect(r.status).toBe(200);
    expect(r.json.photos.ima.map((p: any) => p.n)).toEqual([2]);
    const checks = JSON.parse(dec((await h.stores.files.get("work", id, "photo-checks.json"))!.bytes));
    expect(checks.ima).toEqual([{ file: "/ws/family-test/x/photos/ima/2.png", usable: false, problems: ["blurry"] }]);
    expect(r.json.checks.ima).toEqual([{ n: 2, usable: false, problems: ["blurry"] }]);
    expect((await h.call("DELETE", `/api/orders/${id}/photos/ima/9`)).status).toBe(400);
    expect((await h.call("DELETE", `/api/orders/${id}/photos/zed/1`)).status).toBe(404);
  });
});

describe("PUT descriptions", () => {
  it("stores the text in work/descriptions.json as edited and GET shows edited: true", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    const r = await h.call("PUT", `/api/orders/${id}/descriptions/ava`, {
      json: { description: "  small with curls  " },
    });
    expect(r.status).toBe(200);
    const stored = JSON.parse(dec((await h.stores.files.get("work", id, "descriptions.json"))!.bytes));
    expect(stored.ava).toEqual({ description: "small with curls", edited: true });
    const got = await h.call("GET", `/api/orders/${id}`);
    expect(got.json.descriptions.ava).toEqual({ description: "small with curls", edited: true });
  });

  it("400 for an empty, blank or over-long description or a bad person id; 404 for an unknown person", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    for (const description of ["", "   ", "x".repeat(601), 5]) {
      expect((await h.call("PUT", `/api/orders/${id}/descriptions/ava`, { json: { description } })).status).toBe(400);
    }
    expect((await h.call("PUT", `/api/orders/${id}/descriptions/BAD`, { json: { description: "a" } })).status).toBe(
      400,
    );
    expect((await h.call("PUT", `/api/orders/${id}/descriptions/zed`, { json: { description: "a" } })).status).toBe(
      404,
    );
  });
});

describe("GET estimate", () => {
  it("returns expected, worst and cap", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: PNG });
    const r = await h.call("GET", `/api/orders/${id}/estimate`);
    expect(r.status).toBe(200);
    expect(r.json.expectedUsd).toBeGreaterThan(0);
    expect(r.json.worstUsd).toBeGreaterThanOrEqual(r.json.expectedUsd);
    expect(r.json.capUsd).toBe(20);
  });

  it("400 before the family is saved", async () => {
    const h = makeHarness();
    const id = await h.makeOrder();
    const r = await h.call("GET", `/api/orders/${id}/estimate`);
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("save the family first");
  });
});

describe("POST run", () => {
  it("starts the workflow (202), marks the order running with the instanceId and the cap", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "sheets", capUsd: 7.5 } });
    expect(r.status).toBe(202);
    expect(r.json.state).toBe("running");
    expect(r.json.until).toBe("sheets");
    expect(h.workflow.started).toEqual([{ orderId: id, req: { until: "sheets", capUsd: 7.5 } }]);
    const o = (await h.stores.orders.get(id))!;
    expect(o.run.state).toBe("running");
    expect(o.run.instanceId).toBe(`${id}-inst-1`);
    expect(o.run.capUsd).toBe(7.5);
  });

  it("a second run while one is in progress is 409 and starts nothing", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } });
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } });
    expect(r.status).toBe(409);
    expect(h.workflow.started).toHaveLength(1);
    // the other writes are paused too
    expect((await h.call("PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } })).status).toBe(409);
    expect((await h.call("PUT", `/api/orders/${id}/photos/ima/1`, { type: "image/png", body: PNG })).status).toBe(409);
  });

  it("validates until, capUsd, redo and the family (400)", async () => {
    const h = makeHarness();
    const noFamily = await h.makeOrder();
    expect((await h.call("POST", `/api/orders/${noFamily}/run`, { json: { until: "descriptions" } })).status).toBe(400);
    const id = await h.makeFamilyOrder();
    const bodies: unknown[] = [
      { until: "nope" },
      { until: "book", capUsd: 0 },
      { until: "book", capUsd: 501 },
      { until: "book", capUsd: "5" },
      { until: "book", redo: [] },
      { until: "book", redo: { sheets: "ima" } },
      { until: "book", redo: { sheets: ["zed"] } },
      { until: "book", redo: { pages: [-1] } },
      { until: "book", redo: { pages: [3] } }, // no pages.json yet
      [1],
    ];
    for (const json of bodies)
      expect((await h.call("POST", `/api/orders/${id}/run`, { json })).status, JSON.stringify(json)).toBe(400);
    expect(h.workflow.started).toHaveLength(0);
    expect((await h.stores.orders.get(id))!.run.state).toBe("idle");
  });

  it("redo.sheets removes that person's work sheet picture (both types) before workflow.start, and keeps others", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.stores.files.put("work", id, "sheets/ima.png", PNG, "image/png");
    await h.stores.files.put("work", id, "sheets/ima.json", enc("{}"), "application/json");
    await h.stores.files.put("work", id, "sheets/abba.png", PNG, "image/png");
    let seenAtStart: string[] = [];
    h.workflow.onStart = async () => {
      seenAtStart = (await h.stores.files.list("work", id, "sheets/")).map((f) => f.path);
    };
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "sheets", redo: { sheets: ["ima"] } } });
    expect(r.status).toBe(202);
    expect(seenAtStart).toEqual(["sheets/abba.png", "sheets/ima.json"]);
    expect((await h.stores.orders.get(id))!.sheetRedos).toEqual({ ima: 1 });
  });

  it("422 when a sheet or a page was already redone the most times; nothing starts", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.putWork(id, "pages.json", { pages: { "3": { file: "p3.png" } } });
    const o = (await h.stores.orders.get(id))!;
    o.sheetRedos = { ima: 3 };
    o.pageRedos = { "3": 2 };
    await h.stores.orders.put(o);
    const sheet = await h.call("POST", `/api/orders/${id}/run`, {
      json: { until: "sheets", redo: { sheets: ["ima"] } },
    });
    expect(sheet.status).toBe(422);
    const page = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [3] } } });
    expect(page.status).toBe(422);
    expect(h.workflow.started).toHaveLength(0);
    expect((await h.stores.orders.get(id))!.run.state).toBe("idle");
  });

  it("a page redo counts and is passed to the workflow", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.putWork(id, "pages.json", { pages: { "3": { file: "p3.png" } } });
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [3, 3] } } });
    expect(r.status).toBe(202);
    expect(r.json.redoPages).toEqual([3]);
    expect(h.workflow.started[0]!.req.redo).toEqual({ pages: [3] });
    expect((await h.stores.orders.get(id))!.pageRedos).toEqual({ "3": 1 });
  });

  it("when the workflow cannot start the run is failed, the error is rethrown as 500 and a new run is possible", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    h.workflow.failStart = new Error("host down");
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "something went wrong" });
    const o = (await h.stores.orders.get(id))!;
    expect(o.run.state).toBe("failed");
    expect(o.run.error).toBe("the run could not be started");
    h.workflow.failStart = undefined;
    expect((await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } })).status).toBe(202);
  });

  it("retries the instanceId write on a ConflictError", async () => {
    let started = false;
    let puts = 0;
    let injected = false;
    const h = makeHarness({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          put: async (o) => {
            if (started) {
              puts++;
              if (!injected) {
                injected = true;
                throw new ConflictError();
              }
            }
            return s.orders.put(o);
          },
        },
      }),
    });
    const id = await h.makeFamilyOrder();
    h.workflow.onStart = () => {
      started = true;
    };
    const r = await h.call("POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } });
    expect(r.status).toBe(202);
    expect(injected).toBe(true);
    expect(puts).toBeGreaterThanOrEqual(2);
    expect((await h.stores.orders.get(id))!.run.instanceId).toBe(`${id}-inst-1`);
  });
});

describe("run state of a finished or lost workflow", () => {
  it("a finished run whose state.json status starts with stopped reports state stopped with that status", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${id}/run`, { json: { until: "sheets" } });
    h.workflow.statusValue = "done";
    await h.putWork(id, "state.json", { status: "stopped after sheets", steps: { sheets: "done" } });
    await h.putWork(id, "ledger.json", { spentUsd: 1.25 });
    const r = await h.call("GET", `/api/orders/${id}`);
    expect(r.json.run.state).toBe("stopped");
    expect(r.json.run.status).toBe("stopped after sheets");
    expect(r.json.run.steps).toEqual({ sheets: "done" });
    expect(r.json.cost.spentUsd).toBe(1.25);
    const o = (await h.stores.orders.get(id))!;
    expect(o.run.state).toBe("stopped");
    expect(o.run.spentUsd).toBe(1.25);
    expect(o.run.finishedAt).not.toBeNull();
  });

  it("done status maps to done; failed statuses and a failed workflow map to failed", async () => {
    const h = makeHarness();
    const a = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${a}/run`, { json: { until: "book" } });
    h.workflow.statusValue = "done";
    await h.putWork(a, "state.json", { status: "done" });
    expect((await h.call("GET", `/api/orders/${a}`)).json.run.state).toBe("done");

    const b = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${b}/run`, { json: { until: "book" } });
    await h.putWork(b, "state.json", { status: "pdf failed" });
    const rb = await h.call("GET", `/api/orders/${b}`);
    expect(rb.json.run.state).toBe("failed");
    expect(rb.json.run.status).toBe("pdf failed");

    const c = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${c}/run`, { json: { until: "book" } });
    h.workflow.statusValue = "failed";
    const rc = await h.call("GET", `/api/orders/${c}`);
    expect(rc.json.run.state).toBe("failed");
    expect((await h.stores.orders.get(c))!.run.error).toBe("the run failed");
  });

  it("a workflow that is unknown stays running within 2 minutes and fails after", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.call("POST", `/api/orders/${id}/run`, { json: { until: "book" } });
    h.workflow.statusValue = "unknown";
    h.clock.t += 119_000;
    expect((await h.call("GET", `/api/orders/${id}`)).json.run.state).toBe("running");
    h.clock.t += 2_000;
    expect((await h.call("GET", `/api/orders/${id}`)).json.run.state).toBe("failed");
  });

  it("a running record with no instanceId stays running at 9 minutes and becomes failed after 10", async () => {
    const h = makeHarness();
    const id = "fam-22222222";
    const startedAt = new Date(h.clock.t).toISOString();
    await seedOrder(h.stores, {
      id,
      run: {
        state: "running",
        status: null,
        until: "book",
        startedAt,
        finishedAt: null,
        redoPages: null,
        capUsd: null,
        spentUsd: 0,
        error: null,
        instanceId: null,
      },
    });
    h.workflow.statusValue = "done"; // would settle it if an instance existed; there is none
    h.clock.t += 9 * 60_000;
    expect((await h.call("GET", `/api/orders/${id}`)).json.run.state).toBe("running");
    h.clock.t += 60_000 + 1_000;
    const r = await h.call("GET", `/api/orders/${id}`);
    expect(r.json.run.state).toBe("failed");
    expect((await h.stores.orders.get(id))!.run.state).toBe("failed");
  });
});

describe("GET files and pdf", () => {
  it("serves photos, sheets, images (reader copy first), coloring and the pdf with the right types", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.stores.files.put("photos", id, "ima/1.png", PNG, "image/png");
    await h.stores.files.put("work", id, "sheets/ima.png", PNG, "image/png");
    await h.stores.files.put("orders", id, "images/p3.jpg", JPG, "image/jpeg");
    await h.stores.files.put("work", id, "coloring/c3.png", PNG, "image/png");
    await h.stores.files.put("pdf", id, "book.pdf", enc("%PDF-1.4"), "application/pdf");
    const photo = await h.call("GET", `/api/orders/${id}/files/photos/ima-1.png`);
    expect(photo.status).toBe(200);
    expect(photo.headers["content-type"]).toBe("image/png");
    expect(photo.headers["cache-control"]).toBe("private, no-store");
    expect(photo.body).toEqual(PNG);
    expect((await h.call("GET", `/api/orders/${id}/files/sheets/ima.png`)).status).toBe(200);
    const img = await h.call("GET", `/api/orders/${id}/files/images/p3.jpg`);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    expect(img.body).toEqual(JPG);
    expect((await h.call("GET", `/api/orders/${id}/files/coloring/c3.png`)).status).toBe(200); // falls back to work
    const pdf = await h.call("GET", `/api/orders/${id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toBe(`attachment; filename="${id}.pdf"`);
    expect(dec(pdf.body as Uint8Array)).toBe("%PDF-1.4");
    expect((await h.call("GET", `/api/orders/${id}`)).json.pdfUrl).toBe(`/api/orders/${id}/pdf`);
  });

  it("404 for a missing file or pdf, an unknown kind, a bad name, a non-image name and path tricks", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    const paths = [
      `/api/orders/${id}/pdf`,
      `/api/orders/${id}/files/images/none.jpg`,
      `/api/orders/${id}/files/secrets/x.png`,
      `/api/orders/${id}/files/images/x.txt`,
      `/api/orders/${id}/files/images/a..b.png`,
      `/api/orders/${id}/files/images/%2e%2e%2fx.png`,
      `/api/orders/${id}/files/photos/BAD-1.png`,
      `/api/orders/${id}/files/photos/ima-9.png`,
      `/api/orders/${id}/files/sheets/IMA.png`,
    ];
    for (const p of paths) expect((await h.call("GET", p)).status, p).toBe(404);
  });

  it("pages[].imageUrl picks masters when the master is newer than the reader copy, images otherwise", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    await h.putWork(id, "pages.json", {
      pages: {
        "3": { file: "p3.png", needsHuman: true, problems: ["x"] },
        "4": { file: "p4.png" },
        "5": { file: "p5.png" },
      },
    });
    // p3: master written after the reader copy; p4: reader copy newer; p5: master only
    await h.stores.files.put("orders", id, "images/p3.jpg", JPG, "image/jpeg");
    await h.stores.files.put("work", id, "images/p3.png", PNG, "image/png");
    await h.stores.files.put("orders", id, "images/p4.jpg", JPG, "image/jpeg");
    await h.stores.files.put("work", id, "images/p4.png", PNG, "image/png");
    await h.stores.files.put("work", id, "images/p5.png", PNG, "image/png");
    const at = (area: string, rel: string, sec: number) => {
      const f = path.join(h.root, "files", area, id, ...rel.split("/"));
      utimesSync(f, sec, sec);
    };
    at("orders", "images/p3.jpg", 1_700_000_000);
    at("work", "images/p3.png", 1_700_000_100);
    at("orders", "images/p4.jpg", 1_700_000_100);
    at("work", "images/p4.png", 1_700_000_000);
    at("work", "images/p5.png", 1_700_000_000);
    const r = await h.call("GET", `/api/orders/${id}`);
    const pages = r.json.pages as Array<{
      number: number;
      imageUrl: string | null;
      needsHuman: boolean;
      problems: string[];
      redos: number;
    }>;
    expect(pages.map((p) => p.number)).toEqual([3, 4, 5]);
    expect(pages[0]!.imageUrl).toMatch(/\/files\/masters\/p3\.png\?v=1700000100000$/);
    expect(pages[0]!.needsHuman).toBe(true);
    expect(pages[0]!.problems).toEqual(["x"]);
    expect(pages[1]!.imageUrl).toMatch(/\/files\/images\/p4\.jpg\?v=1700000100000$/);
    expect(pages[2]!.imageUrl).toMatch(/\/files\/images\/p5\.png\?v=1700000000000$/);
    // the urls resolve
    expect((await h.call("GET", pages[0]!.imageUrl!.split("?")[0]!)).status).toBe(200);
    expect(((await h.call("GET", pages[0]!.imageUrl!.split("?")[0]!)).body as Uint8Array).length).toBe(PNG.length);
  });
});

describe("book projects through the real handler", () => {
  const admin = { who: "u-owner", email: "owner@example.com" };
  const dana = { who: "u-dana", email: "dana@example.com" };
  const harness = () => makeHarness({ env: { ["OWNER_EMAIL"]: "owner@example.com" } });

  it("lets an admin create, save a brief and start a run; refuses signed-out and non-admin callers", async () => {
    const h = harness();
    const made = await h.call("POST", "/api/admin/projects", { ...admin, json: { id: "purim", title: "Purim" } });
    expect(made.status).toBe(201);
    const brief = await h.call("PUT", "/api/admin/projects/purim/brief", {
      ...admin,
      json: { topic: "Queen Esther", pageCount: 6 },
    });
    expect(brief.status).toBe(200);
    const run = await h.call("POST", "/api/admin/projects/purim/run", { ...admin, json: { stage: "outline" } });
    expect(run.status).toBe(202);
    expect(h.workflow.startedBooks.map((s) => [s.bookId, s.req.stage])).toEqual([["purim", "outline"]]);
    const anon = await h.call("GET", "/api/admin/projects", { who: null });
    expect(anon.status).toBe(401);
    const other = await h.call("GET", "/api/admin/projects", dana);
    const known = await h.call("GET", "/api/admin/catalog", dana);
    expect(other.status).toBe(404);
    expect(other.json).toEqual(known.json);
    expect(
      (await h.call("POST", "/api/admin/projects/purim/run", { ...dana, json: { stage: "outline" } })).status,
    ).toBe(404);
  });

  it("publishes with the admin's hash in the audit, and the public route then serves the book without a session", async () => {
    const h = harness();
    const pages = [0, 1].map((n) => {
      const text = [`Words ${n}`];
      const hash = textHash({ text });
      return {
        number: n,
        title: `Page ${n}`,
        text,
        references: [],
        source: "admin" as const,
        approved: true,
        approvedHash: hash,
        scene: { prompt: `Scene ${n}`, alt: `Alt ${n}`, cast: [], forText: hash },
        image: { file: `p0${n}-aaaa${n}.jpg`, accepted: true, previous: null, forText: hash },
        coloring: n === 0 ? null : { file: `p0${n}-aaaa${n}.png`, previous: null, forImage: `p0${n}-aaaa${n}.jpg` },
      };
    });
    for (const p of pages) {
      const img = p.image.file;
      await h.stores.files.put("books", "purim", `draft/images/${img}`, JPG, "image/jpeg");
      await h.stores.files.put("books", "purim", `draft/art/images/${img.replace(".jpg", ".png")}`, PNG, "image/png");
      if (p.coloring) await h.stores.files.put("books", "purim", `draft/coloring/${p.coloring.file}`, PNG, "image/png");
    }
    await h.stores.books.create(
      bookRecord("purim", {
        step: "pictures",
        subtitle: "A story",
        pages,
        style: { imageStyle: "watercolor", coloringStyle: "line art", promptRules: ["no names"] },
      }),
    );
    expect((await h.call("GET", "/api/books/purim/book.json", { who: null })).status).toBe(404);
    const r = await h.call("POST", "/api/admin/projects/purim/publish", { ...admin, json: {} });
    expect(r.status).toBe(200);
    const audit = h.audits.find((a) => a.action === "book.publish");
    expect(audit?.bookId).toBe("purim");
    expect(audit?.userHash).toBe(createHash("sha256").update(admin.who).digest("hex"));
    const pub = await h.call("GET", "/api/books/purim/book.json", { who: null });
    expect(pub.status).toBe(200);
    expect(JSON.parse(dec(pub.body as Uint8Array)).version).toBe("1.0.0");
  });
});
