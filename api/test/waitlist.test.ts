// The waiting-list routes over the fs stores (docs/family-book/ux-api.md § Waiting list). Synthetic data only.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanTempRoots, dec, enc, type Harness, makeHarness, must } from "./helpers.js";

afterAll(cleanTempRoots);

const EMAIL = "dana@example.com";
const ADMIN = { who: "boss", email: "boss@example.com" };
const harness = (wrap?: Parameters<typeof makeHarness>[0]) =>
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  makeHarness({ env: { OWNER_EMAIL: ADMIN.email }, ...wrap });

let ips = 0;
/** A new caller IP per request, so the limits stay out of the way unless a test wants them. */
const post = (h: Harness, p: string, json: unknown, remoteHost = `10.1.${++ips}.1`) =>
  h.call("POST", p, { who: null, json, remoteHost });
const join = (h: Harness, over: Record<string, unknown> = {}, ip?: string) =>
  post(h, "/api/waitlist", { email: EMAIL, adult: true, ...over }, ip);

const ANSWERS = {
  situation: "Parent",
  outcome: "A keepsake gift",
  obstacle: "Too expensive",
  budget: "$15–29",
  format: "Both",
  language: ["English", "Hebrew"],
  ages: ["3–5"],
  stories: ["Noah", "Other"],
};
const answer = (h: Harness, token: unknown, answers: unknown = ANSWERS) =>
  post(h, "/api/waitlist/answers", { token, answers });

const files = (h: Harness, prefix = "w-") => {
  try {
    return readdirSync(path.join(h.root, "waitlist")).filter((n) => n.startsWith(prefix));
  } catch {
    return [];
  }
};
const rowOnDisk = (h: Harness) => JSON.parse(readFileSync(path.join(h.root, "waitlist", must(files(h)[0])), "utf8"));
const admin = (h: Harness, p = "", query: Record<string, string> = {}, method = "GET") =>
  h.call(method, `/api/admin/waitlist${p}`, { ...ADMIN, query });

describe("join", () => {
  it("stores one row at stage email and answers a token, with no-store and noindex", async () => {
    const h = harness();
    const r = await join(h, { email: "  Dana@Example.com ", list: "nope", variant: "b" });
    expect(r.status).toBe(200);
    expect(r.json.token).toMatch(/^w-[0-9a-f]{64}\.[A-Za-z0-9_-]{32}$/);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-robots-tag"]).toBe("noindex");
    expect(dec(r.body)).not.toContain("@");
    expect(files(h)).toHaveLength(1);
    const row = rowOnDisk(h);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    expect(row).toMatchObject({ email: EMAIL, stage: "email", list_id: "family-books-2027", variant: "b" });
    expect(row.id).toBe(r.json.token.split(".")[0]);
    expect(JSON.stringify(row)).not.toContain(r.json.token.split(".")[1]);
    expect(Date.parse(row.tokenExpiresAt) - h.clock.t).toBe(24 * 3_600_000);
  });

  it("a repeat join answers the same shape and keeps one row, its answers, stage and submitted_at", async () => {
    const h = harness();
    const first = await join(h);
    await answer(h, first.json.token);
    const before = rowOnDisk(h);
    h.clock.t += 60_000;
    const again = await join(h, { variant: "b" });
    expect(Object.keys(again.json)).toEqual(Object.keys(first.json));
    expect(again.json.token).not.toBe(first.json.token);
    expect(files(h)).toHaveLength(1);
    expect(rowOnDisk(h)).toMatchObject({
      stage: "complete",
      situation: "Parent",
      variant: "b",
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      submitted_at: before.submitted_at,
    });
  });

  it("a filled honeypot answers 200 in the same shape and stores nothing", async () => {
    const h = harness();
    const r = await join(h, { website: "http://spam.example", email: "bad" });
    expect(r.status).toBe(200);
    expect(r.json.token).toMatch(/^w-[0-9a-f]{64}\.[A-Za-z0-9_-]{32}$/);
    expect(files(h)).toEqual([]);
  });

  it.each([
    { email: "no-at.example.com" },
    { email: "a@nodot" },
    { email: "a@b@example.com" },
    { email: `${"a".repeat(250)}@example.com` },
    { adult: false },
    { adult: undefined },
  ])("bad input %o is a 400 with problems", async (over) => {
    const h = harness();
    const r = await join(h, over);
    expect(r.status).toBe(400);
    expect(r.json.problems.length).toBeGreaterThan(0);
    expect(files(h)).toEqual([]);
  });

  it("413 and 415 come first; bad JSON is a 400", async () => {
    const h = harness();
    const send = (body: string, type = "application/json") =>
      h.call("POST", "/api/waitlist", { who: null, body: enc(body), type });
    expect((await send(JSON.stringify({ x: "a".repeat(17_000) }))).status).toBe(413);
    expect((await send("{}", "text/plain")).status).toBe(415);
    expect((await send("{nope")).status).toBe(400);
    expect((await h.call("GET", "/api/waitlist", { who: null })).status).toBe(404);
  });

  it("the 11th join or answers call of an IP in an hour is a 429, before the honeypot; the IP is stored hashed", async () => {
    const h = harness();
    // the code store expires windows by the real clock
    h.clock.t = Date.now();
    for (let i = 0; i < 9; i++) expect((await join(h, {}, "203.0.113.7")).status).toBe(200);
    expect((await post(h, "/api/waitlist/answers", { token: "x", answers: {} }, "203.0.113.7")).status).toBe(404);
    const over = await join(h, { website: "spam" }, "203.0.113.7");
    expect(over.status).toBe(429);
    expect(over.json.error).toBe("too many tries; try again later");
    expect((await join(h, {}, "203.0.113.8")).status).toBe(200);
    const ids = readdirSync(path.join(h.root, "auth", "codes"));
    expect(ids.every((n) => /^r-wl-[0-9a-f]{64}\.json$/.test(n))).toBe(true);
    h.clock.t += 2 * 3_600_000;
    expect((await join(h, {}, "203.0.113.7")).status).toBe(200);
  });
});

describe("answers", () => {
  it("204, the row is complete with the answers and the token is used up", async () => {
    const h = harness();
    const { json } = await join(h);
    h.clock.t += 1000;
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    const r = await answer(h, json.token, { ...ANSWERS, stories_other: " Jonah ", anything_else: "hi" });
    expect(r.status).toBe(204);
    expect(r.headers["x-robots-tag"]).toBe("noindex");
    expect(rowOnDisk(h)).toMatchObject({
      stage: "complete",
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      stories_other: "Jonah",
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      anything_else: "hi",
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      submitted_at: new Date(h.clock.t).toISOString(),
      tokenHash: null,
    });
    expect((await answer(h, json.token)).status).toBe(404);
  });

  it("a wrong, malformed, expired or honeypot token is the same 404, before the answers are validated", async () => {
    const h = harness();
    const { json } = await join(h);
    const trap = await join(h, { website: "x" });
    const wrong = `${json.token.split(".")[0]}.${"A".repeat(32)}`;
    for (const token of [wrong, "nope", undefined, trap.json.token]) {
      const r = await answer(h, token, {});
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: "not found" });
    }
    h.clock.t += 24 * 3_600_000;
    expect((await answer(h, json.token)).status).toBe(404);
  });

  it.each([
    { ...ANSWERS, situation: "Cousin" },
    { ...ANSWERS, situation: ["Parent"] },
    { ...ANSWERS, budget: undefined },
    { ...ANSWERS, language: [] },
    { ...ANSWERS, ages: ["3–5", "3–5"] },
    { ...ANSWERS, stories: "Noah" },
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    { ...ANSWERS, situation_other: "aunt" },
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    { ...ANSWERS, stories_other: "" },
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    { ...ANSWERS, stories_other: "a".repeat(101) },
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    { ...ANSWERS, anything_else: "a".repeat(1001) },
    { ...ANSWERS, extra: "1" },
  ])("bad answers %# are a 400 and keep the token", async (bad) => {
    const h = harness();
    const { json } = await join(h);
    const r = await answer(h, json.token, bad);
    expect(r.status).toBe(400);
    expect(r.json.problems.length).toBeGreaterThan(0);
    expect((await answer(h, json.token)).status).toBe(204);
  });
});

describe("visits", () => {
  const visit = (h: Harness, json: unknown, ip?: string) => post(h, "/api/waitlist/visit", json, ip);

  it("counts per UTC day and variant, with nothing about the caller", async () => {
    const h = harness();
    await visit(h, {});
    await visit(h, { variant: "b" });
    await visit(h, { variant: "zz", list: "zz" });
    h.clock.t += 24 * 3_600_000;
    const r = await visit(h, {});
    expect(r.status).toBe(204);
    expect(r.headers["x-robots-tag"]).toBe("noindex");
    expect(files(h, "v-").sort()).toEqual([
      "v-family-books-2027-a-2026-12-01.json",
      "v-family-books-2027-a-2026-12-02.json",
      "v-family-books-2027-b-2026-12-01.json",
    ]);
    const s = (await admin(h)).json;
    expect(s.visits).toEqual({
      total: 4,
      byDay: [
        { day: "2026-12-01", count: 3 },
        { day: "2026-12-02", count: 1 },
      ],
    });
  });

  it("over 30 an hour it still answers 204 and counts nothing", async () => {
    const h = harness();
    h.clock.t = Date.now();
    for (let i = 0; i < 31; i++) expect((await visit(h, {}, "203.0.113.9")).status).toBe(204);
    expect((await admin(h)).json.visits.total).toBe(30);
  });

  it.each([
    ["over 16 KB", JSON.stringify({ x: "a".repeat(17_000) }), "application/json"],
    ["invalid JSON", "{nope", "application/json"],
    ["a non-object", "[]", "application/json"],
    ["the wrong content type", "{}", "text/plain"],
  ])("a body that is %s answers 204 and counts nothing", async (_name, body, type) => {
    const h = harness();
    await visit(h, {});
    const r = await h.call("POST", "/api/waitlist/visit", { who: null, body: enc(body), type });
    expect(r.status).toBe(204);
    expect((await admin(h)).json.visits.total).toBe(1);
  });
});

describe("admin", () => {
  it("summary: sign-ups, conversion and counts with zeros", async () => {
    const h = harness();
    expect((await admin(h)).json.conversion).toBeNull();
    const { json } = await join(h);
    await answer(h, json.token);
    await join(h, { email: "lee@example.com" });
    for (let i = 0; i < 4; i++) await post(h, "/api/waitlist/visit", {});
    const r = await admin(h);
    expect(r.headers["x-robots-tag"]).toBe("noindex");
    expect(r.json.signups).toEqual({ email: 1, complete: 1, total: 2 });
    expect(r.json.conversion).toBe(0.5);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    expect(r.json.counts.language).toEqual({ English: 1, Hebrew: 1, Russian: 0, Spanish: 0, Other: 0 });
    expect(r.json.counts.situation.Parent).toBe(1);
    expect(r.json.counts.situation.Grandparent).toBe(0);
  });

  it("rows page newest first and, like the CSV, carry no token field", async () => {
    const h = harness();
    const tokens: string[] = [];
    for (const name of ["a", "b", "c"]) {
      h.clock.t += 1000;
      tokens.push((await join(h, { email: `${name}@example.com` })).json.token);
    }
    const one = (await admin(h, "/rows", { limit: "2" })).json;
    expect(one.rows.map((r: { email: string }) => r.email)).toEqual(["c@example.com", "b@example.com"]);
    const two = (await admin(h, "/rows", { limit: "2", cursor: one.next })).json;
    expect(two.rows.map((r: { email: string }) => r.email)).toEqual(["a@example.com"]);
    expect(two.next).toBeNull();
    expect(Object.keys(two.rows[0]).sort()).toEqual(["email", "id", "list_id", "stage", "submitted_at", "variant"]);
    expect((await admin(h, "/rows", { limit: "101" })).status).toBe(400);
    expect((await admin(h, "/rows", { cursor: "zz" })).status).toBe(400);
    const csv = dec((await admin(h, "/export.csv")).body);
    for (const text of [JSON.stringify([one, two]), csv]) {
      expect(text).not.toContain("tokenHash");
      expect(text).not.toContain("tokenExpiresAt");
      for (const t of tokens) expect(text).not.toContain(t.split(".")[1]);
    }
  });

  it("CSV: the exact header, joined choices, quoting and the formula guard", async () => {
    const h = harness();
    const { json } = await join(h, { email: "=cmd@example.com" });
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    await answer(h, json.token, { ...ANSWERS, anything_else: 'say "hi",\nbye', stories_other: "+1" });
    const r = await admin(h, "/export.csv");
    expect(r.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(r.headers["content-disposition"]).toBe('attachment; filename="waitlist-family-books-2027.csv"');
    expect(r.headers["cache-control"]).toBe("no-store");
    const csv = dec(r.body);
    expect(csv.split("\r\n")[0]).toBe(
      "email,submitted_at,variant,list_id,stage,situation,situation_other,outcome,outcome_other,obstacle,obstacle_other,budget,anything_else,format,language,language_other,ages,stories,stories_other",
    );
    expect(csv).toContain("\r\n'=cmd@example.com,");
    expect(csv).toContain('"say ""hi"",\nbye"');
    expect(csv).toContain(",English; Hebrew,,3–5,Noah; Other,'+1\r\n");
  });

  // the answers route trims text, so a leading tab or CR can only be put there through the store
  it("CSV: a cell starting with a tab or a carriage return is defused", async () => {
    const h = harness();
    await join(h);
    const store = must(h.stores.waitlist);
    const row = must((await store.listRows("family-books-2027"))?.rows[0]);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    await store.putRow({ ...row, stories_other: "\tx", anything_else: "\ry" });
    const csv = dec((await admin(h, "/export.csv")).body);
    expect(csv).toContain(",'\tx\r\n");
    expect(csv).toContain(',"\'\ry",');
  });

  it("delete removes a row (204, audited without the email); unknown and counter ids are 404", async () => {
    const h = harness();
    const id = (await join(h)).json.token.split(".")[0];
    await post(h, "/api/waitlist/visit", {});
    expect((await admin(h, "/v-family-books-2027-a-2026-12-01", {}, "DELETE")).status).toBe(404);
    expect((await admin(h, `/${id}`, {}, "DELETE")).status).toBe(204);
    expect((await admin(h, `/${id}`, {}, "DELETE")).status).toBe(404);
    expect(files(h)).toEqual([]);
    expect(files(h, "v-")).toHaveLength(1);
    const entries = h.audits.filter((a) => a.action === "waitlist.delete");
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain("@");
  });

  it("non-admins get 404 and signed-out callers 401", async () => {
    const h = harness();
    for (const p of ["", "/rows", "/export.csv"]) {
      expect((await h.call("GET", `/api/admin/waitlist${p}`)).status).toBe(404);
      expect((await h.call("GET", `/api/admin/waitlist${p}`, { who: null })).status).toBe(401);
    }
  });
});

describe("failures", () => {
  const boom = async (): Promise<never> => {
    throw new TypeError(`write failed for ${EMAIL}`);
  };

  it("reportError gets only a named safe error, never the email; a failing visit still answers 204", async () => {
    const h = harness({
      wrapStores: (s) => ({
        ...s,
        waitlist: { ...must(s.waitlist), getRow: boom, listRows: boom, incrementCounter: boom },
      }),
    });
    expect((await join(h)).status).toBe(500);
    expect((await admin(h)).status).toBe(500);
    expect((await post(h, "/api/waitlist/visit", {})).status).toBe(204);
    expect(h.errors).toHaveLength(3);
    for (const e of h.errors as Error[]) {
      expect(e.message).toBe("waitlist route failed");
      expect(e.name).toBe("TypeError");
      expect(e.message).not.toContain("@");
    }
  });

  it.each(["waitlist", "codes"] as const)("without stores.%s: join and answers 503, visit 204", async (member) => {
    const h = harness({ wrapStores: (s) => ({ ...s, [member]: undefined }) });
    const r = await join(h);
    expect(r.status).toBe(503);
    expect(r.json).toEqual({ error: "the waiting list is not available right now" });
    expect((await answer(h, "x")).status).toBe(503);
    expect((await post(h, "/api/waitlist/visit", {})).status).toBe(204);
    if (member === "waitlist") expect((await admin(h)).status).toBe(503);
  });
});
