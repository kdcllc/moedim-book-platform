// /api/admin/projects (docs/family-book/book-engine.md): routes, rules 1 to 5, 8 and 11, runs, estimates and draft files.
// Most tests call handleAdminProjects on filesystem stores; the sign-in, admin and audit-hash checks go through the handler.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import * as contract from "../../src/create/api-types.js";
import { createFsStores } from "../src/adapters/fs.js";
import { MAX_ADMIN_CAP_USD } from "../src/core/admin.js";
import type { ProjectContext } from "../src/core/book-project-run.js";
import { BOOK_LIMITS, handleAdminProjects } from "../src/core/book-projects.js";
import { createCatalog, FAMILY_CAST_IDS, RISKY_WORDS } from "../src/core/catalog.js";
import { HttpError } from "../src/core/http.js";
import { textHash } from "../src/pipeline.js";
import type { AuditEntry, BookPageDraft, BookProjectRecord, CoreRequest, Stores, Workflow } from "../src/ports.js";
import { bookRecord, cleanTempRoots, dec, enc, makeHarness, PNG, tempRoot } from "./helpers.js";

afterEach(cleanTempRoots);

const OWNER_ENV = Object.fromEntries([["OWNER_EMAIL", "owner@example.com"]]);
const AT = "2026-12-01T12:00:00.000Z";
const clock = { t: Date.parse(AT) + 60_000 };

function setup(over: { workflow?: Workflow | null } = {}) {
  const audits: AuditEntry[] = [];
  const base = createFsStores(tempRoot());
  const stores: Stores = {
    ...base,
    audit: {
      add: async (e) => {
        audits.push(e);
      },
    },
  };
  const iso = () => new Date(clock.t).toISOString();
  const started: Array<{ id: string; req: contract.BookRunRequest }> = [];
  const workflow: Workflow & { status_: "running" | "done" | "failed" | "unknown"; fail?: boolean } = {
    status_: "running",
    start: async () => ({ instanceId: "x" }),
    startBook: async (id, req) => {
      if (workflow.fail) throw new Error("no host");
      started.push({ id, req });
      return { instanceId: `inst-${started.length}` };
    },
    status: async () => workflow.status_,
  };
  const ctx: ProjectContext = {
    stores,
    env: {},
    iso,
    userHash: (u) => `h-${u}`,
    jsonBody: (r: CoreRequest) => JSON.parse(dec(r.body)),
    settingsNow: async () => ({ userCapUsd: 20, orderCapUsd: 20, admins: [], source: "defaults", updatedAt: null }),
    catalog: createCatalog({ stores, iso, reportError: () => undefined }),
    workflow: over.workflow === null ? undefined : workflow,
    actorHash: "h-admin",
  };
  async function call(
    method: string,
    rest: string,
    o: { json?: unknown; body?: Uint8Array; type?: string; query?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = {};
    if (o.json !== undefined) headers["content-type"] = "application/json";
    if (o.type) headers["content-type"] = o.type;
    const req: CoreRequest = {
      method,
      path: `/api/admin/projects/${rest}`,
      query: o.query ?? {},
      headers,
      body: o.body ?? (o.json !== undefined ? enc(JSON.stringify(o.json)) : null),
      remoteHost: "10.0.0.1",
    };
    try {
      const r = await handleAdminProjects(ctx, req, rest);
      // biome-ignore lint/suspicious/noExplicitAny: a test reads many shapes
      let json: any = {};
      if (typeof r.body === "string") json = JSON.parse(r.body);
      return { status: r.status, json, headers: r.headers, body: r.body };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message }, headers: {}, body: null };
      throw e;
    }
  }
  return { stores, ctx, audits, call, workflow, started };
}

const words = (n: number) => ({ title: `Page ${n}`, text: [`Words of page ${n}.`], references: [] as string[] });
function page(n: number, over: Partial<BookPageDraft> = {}): BookPageDraft {
  const p: BookPageDraft = {
    number: n,
    ...words(n),
    source: "admin",
    approved: true,
    approvedHash: null,
    scene: null,
    image: null,
    coloring: null,
    ...over,
  };
  p.approvedHash = over.approvedHash === undefined ? textHash(p) : over.approvedHash;
  return p;
}
/** A locked project (every page approved) with setup done, a main character and its sheet approved. */
function ready(over: Partial<BookProjectRecord> = {}): BookProjectRecord {
  return bookRecord("purim", {
    pages: [page(0, { text: [] }), page(1), page(2)],
    style: { imageStyle: "watercolor", coloringStyle: "lines", promptRules: [] },
    cast: [
      {
        id: "esther",
        description: "A queen",
        main: true,
        sheet: "esther-1a2b3c4d.png",
        sheetApproved: true,
        previousSheet: null,
      },
    ],
    ...over,
  });
}
const sceneOf = (p: BookPageDraft) => ({ prompt: "p", alt: "a", cast: ["esther"], forText: textHash(p) });

describe("limits", () => {
  it("match the contract in src/create/api-types.ts", () => {
    const L = BOOK_LIMITS;
    expect([L.minPages, L.maxPages]).toEqual([contract.BOOK_MIN_PAGES, contract.BOOK_MAX_PAGES]);
    expect([L.paragraphs, L.paragraph, L.pageTitle]).toEqual([
      contract.BOOK_TEXT_PARAGRAPHS_MAX,
      contract.BOOK_PARAGRAPH_MAX,
      contract.BOOK_PAGE_TITLE_MAX,
    ]);
    expect([L.reference, L.references, L.question, L.questions]).toEqual([
      contract.BOOK_REFERENCE_MAX,
      contract.BOOK_REFERENCES_MAX,
      contract.BOOK_QUESTION_MAX,
      contract.BOOK_QUESTIONS_MAX,
    ]);
    expect([L.rule, L.rules]).toEqual([contract.BOOK_RULE_MAX, contract.BOOK_RULES_MAX]);
    expect([L.term, L.definition]).toEqual([contract.BOOK_TERM_MAX, contract.BOOK_DEFINITION_MAX]);
    expect([L.briefField, L.summary, L.prompt, L.alt, L.cast, L.castDescription, L.glossary, L.note]).toEqual([
      contract.BOOK_BRIEF_FIELD_MAX,
      contract.BOOK_SUMMARY_MAX,
      contract.BOOK_PROMPT_MAX,
      contract.BOOK_ALT_MAX,
      contract.BOOK_CAST_MAX,
      contract.BOOK_CAST_DESCRIPTION_MAX,
      contract.BOOK_GLOSSARY_MAX,
      contract.BOOK_NOTE_MAX,
    ]);
    expect([L.manuscriptBytes, L.manuscriptUnpacked]).toEqual([
      contract.MAX_MANUSCRIPT_BYTES,
      contract.MAX_MANUSCRIPT_UNPACKED_BYTES,
    ]);
    expect([
      L.familySetting,
      L.familyClothing,
      L.familyHeroes,
      L.familyNotes,
      L.familyNote,
      L.familyMouseName,
      L.familyMouseLook,
    ]).toEqual([
      contract.BOOK_FAMILY_SETTING_MAX,
      contract.BOOK_FAMILY_CLOTHING_MAX,
      contract.BOOK_FAMILY_HEROES_MAX,
      contract.BOOK_FAMILY_NOTES_MAX,
      contract.BOOK_FAMILY_NOTE_MAX,
      contract.BOOK_FAMILY_MOUSE_NAME_MAX,
      contract.BOOK_FAMILY_MOUSE_LOOK_MAX,
    ]);
  });

  it("keep the risky words and the family cast ids of the engine's own scripts", async () => {
    // @ts-expect-error plain .mjs script, no type declarations
    const utils = (await import("../../scripts/book-utils.mjs")) as Record<string, RegExp[]>;
    expect(RISKY_WORDS.map(String)).toEqual((utils.RISKY_WORDS ?? []).map(String));
    expect(FAMILY_CAST_IDS).toEqual([...contract.BOOK_FAMILY_CAST_IDS]);
  });
});

const PROFILE = {
  setting: "the royal city of Shushan in ancient Persia, about 475 BC",
  clothing: "Long woven robes tied with a cloth belt, and simple head coverings.",
  heroes: ["esther"],
  notes: ["Soldiers wear leather and bronze.", "Houses are of baked mud brick."],
  mouse: { name: "Persian mouse", look: "A small grey mouse with a curled tail." },
};

describe("the family profile", () => {
  const setupBody = (extra: Record<string, unknown>) => ({
    style: { imageStyle: "ink", coloringStyle: "lines", promptRules: [] },
    cast: [
      { id: "esther", description: "A kind queen", main: true },
      { id: "family", description: "A family of the time", main: false },
    ],
    glossary: [],
    ...extra,
  });

  it("is saved with the setup, kept when a later setup sends none, and cleared by null", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const first = await t.call("PUT", "purim/setup", { json: setupBody({ family: PROFILE }) });
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    expect(first.json.family).toEqual(PROFILE);
    expect((await t.stores.books.get("purim"))?.family).toEqual(PROFILE);
    expect((await t.call("GET", "purim")).json.family).toEqual(PROFILE);
    // no `family` in the body: the profile stays
    expect((await t.call("PUT", "purim/setup", { json: setupBody({}) })).json.family).toEqual(PROFILE);
    const cleared = await t.call("PUT", "purim/setup", { json: setupBody({ family: null }) });
    expect(cleared.json.family).toBeNull();
  });

  it("is checked: limits, heroes in the cast, and a risky word names its field", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const put = (family: unknown) => t.call("PUT", "purim/setup", { json: setupBody({ family }) });
    expect((await put({ ...PROFILE, setting: "x".repeat(contract.BOOK_FAMILY_SETTING_MAX + 1) })).status).toBe(400);
    expect((await put({ ...PROFILE, setting: "" })).status).toBe(400);
    const tooMany = await put({
      ...PROFILE,
      notes: Array.from({ length: contract.BOOK_FAMILY_NOTES_MAX + 1 }, () => "x"),
    });
    expect(tooMany.status).toBe(400);
    const stranger = await put({ ...PROFILE, heroes: ["nobody"] });
    expect(stranger.status).toBe(400);
    expect(stranger.json.error).toMatch(/nobody/);
    const risky = await put({ ...PROFILE, notes: ["Fine.", "A soldier may attack at night."] });
    expect(risky.status).toBe(400);
    expect(risky.json.error).toMatch(/family\.notes\[1\]/);
    expect((await put({ ...PROFILE, mouse: { name: "Blood mouse", look: "grey" } })).json.error).toMatch(
      /family\.mouse\.name/,
    );
    expect((await t.stores.books.get("purim"))?.family ?? null).toBeNull();
  });

  it("drops a removed character from the heroes when the setup sends no profile", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const two = {
      ...setupBody({}),
      cast: [
        { id: "esther", description: "A kind queen", main: true },
        { id: "mordecai", description: "Her cousin", main: false },
      ],
    };
    await t.call("PUT", "purim/setup", { json: { ...two, family: { ...PROFILE, heroes: ["esther", "mordecai"] } } });
    const r = await t.call("PUT", "purim/setup", {
      json: { ...two, cast: [{ id: "esther", description: "A kind queen", main: true }] },
    });
    expect(r.status).toBe(200);
    expect(r.json.family.heroes).toEqual(["esther"]);
    expect(((await t.stores.books.get("purim")) as BookProjectRecord).family?.heroes).toEqual(["esther"]);
  });

  it("hanukkah is an ordinary book: not ready without a profile, and a profile for it is saved", async () => {
    const t = setup();
    const rec = ready({
      cast: [
        ...ready().cast,
        { id: "family", description: "d", main: false, sheet: null, sheetApproved: false, previousSheet: null },
      ],
    });
    rec.id = "hanukkah";
    rec.pages[1].scene = { prompt: "p", alt: "a", cast: ["family"], forText: textHash(rec.pages[1]) };
    await t.stores.books.create(rec);
    expect((await t.call("GET", "hanukkah")).json.familyReadiness).toMatchObject({ ready: false, pages: [1] });
    const put = await t.call("PUT", "hanukkah/setup", { json: setupBody({ family: PROFILE }) });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    expect(put.json.familyReadiness).toEqual({ ready: true, pages: [1], reason: null });
    expect(((await t.stores.books.get("hanukkah")) as BookProjectRecord).family).toEqual(PROFILE);
  });

  it("stores checks with the setup, keeps them when absent, and refuses anything but { lampstand: boolean }", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const put = (extra: Record<string, unknown>) => t.call("PUT", "purim/setup", { json: setupBody(extra) });
    expect((await t.call("GET", "purim")).json.checks).toEqual({ lampstand: false });
    expect((await put({ checks: { lampstand: true } })).json.checks).toEqual({ lampstand: true });
    expect((await put({})).json.checks).toEqual({ lampstand: true });
    for (const checks of [null, true, [], {}, { lampstand: "yes" }, { lampstand: true, other: 1 }]) {
      const r = await put({ checks });
      expect(r.status, JSON.stringify(checks)).toBe(400);
      expect(r.json.error, JSON.stringify(checks)).toMatch(/checks/);
    }
    expect((await t.stores.books.get("purim"))?.checks).toEqual({ lampstand: true });
    expect((await put({ checks: { lampstand: false } })).json.checks).toEqual({ lampstand: false });
    expect((await t.stores.books.get("purim"))?.checks).toEqual({ lampstand: false });
  });

  it("reports which pages show the family, or why the book is not ready", async () => {
    const t = setup();
    const rec = ready({
      cast: [
        ...ready().cast,
        { id: "family", description: "d", main: false, sheet: null, sheetApproved: false, previousSheet: null },
      ],
    });
    rec.pages[1].scene = { prompt: "p", alt: "a", cast: ["family"], forText: textHash(rec.pages[1]) };
    await t.stores.books.create(rec);
    const bare = (await t.call("GET", "purim")).json.familyReadiness;
    expect(bare).toMatchObject({ ready: false, pages: [1] });
    expect(bare.reason).toMatch(/no family profile/);
    await t.call("PUT", "purim/setup", { json: setupBody({ family: PROFILE }) });
    expect((await t.call("GET", "purim")).json.familyReadiness).toEqual({ ready: true, pages: [1], reason: null });
    const none = ready();
    none.id = "other";
    await t.stores.books.create({ ...none, family: PROFILE });
    const noPage = (await t.call("GET", "other")).json.familyReadiness;
    expect(noPage).toMatchObject({ ready: false, pages: [] });
    expect(noPage.reason).toMatch(/no page shows a family/);
  });
});

describe("project details", () => {
  it("creates, lists, reads, updates and deletes a draft, auditing without text", async () => {
    const t = setup();
    const made = await t.call("POST", "", { json: { id: "purim", title: "The Secret Title", ages: "5-9" } });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ id: "purim", step: "manuscript", capUsd: 20, locked: false });
    expect((await t.stores.books.get("purim"))?.createdBy).toBe("h-admin");
    expect((await t.call("POST", "", { json: { id: "purim", title: "Again" } })).status).toBe(409);
    expect((await t.call("POST", "", { json: { id: "Bad Id", title: "x" } })).status).toBe(400);
    expect((await t.call("POST", "", { json: { id: "hanukkah", title: "x" } })).status).toBe(409);
    await t.stores.catalog.put({
      id: "sample",
      title: "S",
      language: "en",
      status: "published",
      sortOrder: 1,
      version: "1.0.0",
      personalizable: false,
      bundle: { kind: "stored", bookUrl: "/api/books/sample/book.json" },
      updatedAt: AT,
    });
    expect((await t.call("POST", "", { json: { id: "sample", title: "x" } })).status).toBe(409);
    const list = await t.call("GET", "");
    expect(list.json).toHaveLength(1);
    expect(list.json[0]).toMatchObject({ id: "purim", pages: 0, publishedVersion: null, spentUsd: 0 });
    clock.t += 1000;
    const put = await t.call("PUT", "purim", {
      json: { title: "Renamed", capUsd: 5, expectedUpdatedAt: made.json.updatedAt },
    });
    expect(put.json).toMatchObject({ title: "Renamed", capUsd: 5 });
    expect(
      (await t.call("PUT", "purim", { json: { title: "X", expectedUpdatedAt: made.json.updatedAt } })).status,
    ).toBe(409);
    expect((await t.call("PUT", "purim", { json: { capUsd: 0 } })).status).toBe(400);
    expect((await t.call("PUT", "purim", { json: { capUsd: MAX_ADMIN_CAP_USD + 1 } })).status).toBe(400);
    expect((await t.call("GET", "nobody")).status).toBe(404);
    await t.stores.files.put("books", "purim", "draft/images/p01-aa.jpg", PNG, "image/png");
    await t.stores.files.put("books", "purim", "pool/images/p01-aa.jpg", PNG, "image/png");
    expect((await t.call("DELETE", "purim")).status).toBe(204);
    expect(await t.stores.books.get("purim")).toBeNull();
    expect(await t.stores.files.get("books", "purim", "draft/images/p01-aa.jpg")).toBeNull();
    expect(await t.stores.files.get("books", "purim", "pool/images/p01-aa.jpg")).not.toBeNull();
    expect(t.audits.map((a) => a.action)).toEqual(["book.create", "book.update", "book.delete"]);
    expect(t.audits.every((a) => a.bookId === "purim" && a.userHash === "h-admin")).toBe(true);
    expect(JSON.stringify(t.audits)).not.toContain("Secret");
  });

  it("does not delete a book while a run is going", async () => {
    const t = setup();
    await t.stores.books.create(
      bookRecord("purim", { run: { ...bookRecord().run, state: "running", instanceId: "i", startedAt: AT } }),
    );
    expect((await t.call("DELETE", "purim")).status).toBe(409);
  });
});

describe("through the handler", () => {
  it("is 401 signed out, 404 for a non-admin, and records the admin's hash", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    expect((await h.call("GET", "/api/admin/projects", { who: null })).status).toBe(401);
    const denied = await h.call("GET", "/api/admin/projects", { who: "u-dana", email: "dana@example.com" });
    const other = await h.call("GET", "/api/admin/nothing", { who: "u-dana", email: "dana@example.com" });
    expect(denied.status).toBe(404);
    expect(denied.body).toBe(other.body);
    const owner = { who: "u-owner", email: "owner@example.com" };
    expect((await h.call("GET", "/api/admin/projects", owner)).json).toEqual([]);
    const made = await h.call("POST", "/api/admin/projects", { ...owner, json: { id: "purim", title: "Purim" } });
    expect(made.status).toBe(201);
    const hash = createHash("sha256").update("u-owner").digest("hex");
    expect(h.audits.find((a) => a.action === "book.create")).toMatchObject({ bookId: "purim", userHash: hash });
    expect((await h.stores.books.get("purim"))?.createdBy).toBe(hash);
    const bad = await h.call("GET", "/api/admin/projects/a%2Fb", owner);
    expect(bad.status).toBe(404);
  });

  it("records the admin's hash in a publish route and answers from-published with the whole view", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    const owner = { who: "u-owner", email: "owner@example.com" };
    const r = await h.call("POST", "/api/admin/projects/hanukkah/from-published", owner);
    expect(r.status).toBe(201);
    expect(r.json.pages.length).toBeGreaterThan(3);
    expect(r.json.pages[1].textHash).toMatch(/^[0-9a-f]{8}$/);
    const hash = createHash("sha256").update("u-owner").digest("hex");
    const entry = h.audits.find((a) => a.bookId === "hanukkah");
    expect(entry?.userHash).toBe(hash);
  });

  it("serves the costs of book-<id> and keeps project spend out of people and orders", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    const owner = { who: "u-owner", email: "owner@example.com" };
    await h.stores.costs.add({
      orderId: "book-purim",
      at: AT,
      kind: "image",
      model: "m",
      latencyMs: 1,
      outcome: "ok",
      usd: 0.5,
    });
    const r = await h.call("GET", "/api/admin/books/book-purim/costs", owner);
    expect(r.status).toBe(200);
    expect(r.json).toHaveLength(1);
    expect(
      (await h.call("GET", "/api/admin/books/book-a-very-long-id-of-forty-characters-xx/costs", owner)).status,
    ).toBe(200);
    expect((await h.call("GET", "/api/admin/orders", owner)).json).toEqual([]);
    const people = await h.call("GET", "/api/admin/people", owner);
    expect(people.json.every((p: { spentUsd: number }) => p.spentUsd === 0)).toBe(true);
  });
});

describe("words, approval and the lock (rule 1)", () => {
  it("clears only the edited page's approval and flags its picture stale", async () => {
    const t = setup();
    const rec = ready();
    rec.pages[1].image = { file: "p01-aa.jpg", accepted: true, previous: null, forText: textHash(rec.pages[1]) };
    await t.stores.books.create(rec);
    const before = (await t.call("GET", "purim")).json;
    expect(before.locked).toBe(true);
    expect(before.pages[1].image.stale).toBe(false);
    const r = await t.call("PUT", "purim/pages/1", { json: { ...words(1), text: ["Changed words."] } });
    expect(r.status).toBe(200);
    expect(r.json.locked).toBe(false);
    expect(r.json.pages.map((p: { approved: boolean }) => p.approved)).toEqual([true, false, true]);
    expect(r.json.pages[1].image).toMatchObject({ file: "p01-aa.jpg", stale: true });
    expect(r.json.pages[1].source).toBe("admin");
    // the same words again change nothing
    const same = await t.call("PUT", "purim/pages/2", { json: words(2) });
    expect(same.json.pages[2].approved).toBe(true);
    expect((await t.call("PUT", "purim/pages/9", { json: words(9) })).status).toBe(404);
    expect((await t.call("PUT", "purim/pages/1", { json: { title: "", text: [] } })).status).toBe(400);
  });

  it("approves by hash and answers 409 for a stale hash", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim", { pages: [page(1, { approved: false, approvedHash: null })] }));
    const view = (await t.call("GET", "purim")).json;
    const hash = view.pages[0].textHash;
    expect(
      (await t.call("PUT", "purim/pages/1/approval", { json: { approved: true, textHash: "00000000" } })).status,
    ).toBe(409);
    const ok = await t.call("PUT", "purim/pages/1/approval", { json: { approved: true, textHash: hash } });
    expect(ok.json.locked).toBe(true);
    expect(ok.json.step).toBe("setup");
    const off = await t.call("PUT", "purim/pages/1/approval", { json: { approved: false, textHash: hash } });
    expect(off.json.locked).toBe(false);
    expect((await t.stores.books.get("purim"))?.pages[0].approvedHash).toBeNull();
  });

  it("replaces the page list: add, remove and reorder keep numbers and approvals", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const r = await t.call("PUT", "purim/pages", {
      json: { pages: [{ number: 2, ...words(2) }, { ...words(7) }, { number: 0, title: "Cover", text: [] }] },
    });
    expect(r.status).toBe(200);
    expect(r.json.pages.map((p: { number: number }) => p.number)).toEqual([2, 3, 0]);
    expect(r.json.pages.map((p: { approved: boolean }) => p.approved)).toEqual([true, false, false]);
    expect((await t.call("PUT", "purim/pages", { json: { pages: [{ number: 5, ...words(5) }] } })).status).toBe(404);
    expect(
      (
        await t.call("PUT", "purim/pages", {
          json: {
            pages: [
              { number: 2, ...words(2) },
              { number: 2, ...words(2) },
            ],
          },
        })
      ).status,
    ).toBe(400);
    expect((await t.call("PUT", "purim/pages", { json: { pages: [{ title: "No text", text: [] }] } })).status).toBe(
      400,
    );
  });

  it("needs the lock for setup, scenes, sheets, pictures and runs", async () => {
    const t = setup();
    await t.stores.books.create(ready({ pages: [page(0, { text: [] }), page(1, { approved: false })] }));
    const setupBody = { style: { imageStyle: "a", coloringStyle: "b", promptRules: [] }, cast: [], glossary: [] };
    for (const [m, p, json] of [
      ["PUT", "purim/setup", setupBody],
      ["PUT", "purim/pages/1/scene", { prompt: "p", alt: "a", cast: [] }],
      ["PUT", "purim/cast/esther/approval", { approved: true }],
      ["PUT", "purim/cast/esther/sheet", { usePrevious: true }],
      ["PUT", "purim/pages/1/picture", { target: "image", accepted: true }],
      ["POST", "purim/run", { stage: "setup" }],
      ["POST", "purim/run", { stage: "sheets" }],
      ["POST", "purim/run", { stage: "pictures" }],
      ["POST", "purim/run", { stage: "coloring" }],
    ] as const) {
      const r = await t.call(m, p, { json });
      expect([m, p, r.status, r.json.error]).toEqual([m, p, 409, "approve every page first"]);
    }
  });

  it("accepts the setup of the real Hanukkah book saved back unchanged, rules over 1000 characters in total included", async () => {
    const path = ["../../tests/fixtures/books/hanukkah/book.json", "../../public/book/book.json"].find((f) =>
      existsSync(new URL(f, import.meta.url)),
    );
    expect(path).toBeDefined();
    const book = JSON.parse(readFileSync(new URL(path ?? "", import.meta.url), "utf8"));
    expect(book.promptRules.join("").length).toBeGreaterThan(1000);
    const t = setup();
    await t.stores.books.create(ready());
    const r = await t.call("PUT", "purim/setup", {
      json: {
        style: { imageStyle: book.imageStyle, coloringStyle: book.coloringStyle, promptRules: book.promptRules },
        cast: Object.entries(book.cast).map(([id, description]) => ({ id, description, main: false })),
        glossary: book.glossary,
      },
    });
    expect(r.status).toBe(200);
    expect(r.json.style.promptRules).toEqual(book.promptRules);
    const over = await t.call("PUT", "purim/setup", {
      json: {
        style: { imageStyle: "a", coloringStyle: "b", promptRules: ["x".repeat(contract.BOOK_RULE_MAX + 1)] },
        cast: [],
        glossary: [],
      },
    });
    expect(over.status).toBe(400);
  });

  it("saves setup and keeps the sheets of a character that stays", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const r = await t.call("PUT", "purim/setup", {
      json: {
        style: { imageStyle: "ink", coloringStyle: "lines", promptRules: ["no text"] },
        cast: [
          { id: "esther", description: "A kind queen", main: true },
          { id: "mordecai", description: "Her cousin", main: false },
        ],
        glossary: [{ term: "Purim", definition: "A feast" }],
      },
    });
    expect(r.status).toBe(200);
    expect(r.json.cast[0]).toMatchObject({ id: "esther", description: "A kind queen", sheetApproved: true });
    expect(r.json.cast[0].sheetUrl).toContain("/files/sheets/esther-1a2b3c4d.png");
    expect(r.json.cast[1].sheetUrl).toBeNull();
    const dup = await t.call("PUT", "purim/setup", {
      json: {
        style: { imageStyle: "a", coloringStyle: "b" },
        cast: [
          { id: "x", description: "d", main: true },
          { id: "x", description: "d", main: true },
        ],
      },
    });
    expect(dup.status).toBe(400);
  });

  it("saves scenes for known characters only", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const ok = await t.call("PUT", "purim/pages/1/scene", {
      json: { prompt: "A scene", alt: "Alt", cast: ["esther"] },
    });
    expect(ok.json.pages[1].scene).toMatchObject({ prompt: "A scene", cast: ["esther"] });
    expect(ok.json.pages[1].scene.forText).toBe(ok.json.pages[1].textHash);
    expect(
      (await t.call("PUT", "purim/pages/1/scene", { json: { prompt: "A", alt: "B", cast: ["nobody"] } })).status,
    ).toBe(400);
  });
});

describe("pictures, sheets and use previous (rule 3)", () => {
  it("swaps the previous picture, sheet and coloring page without spending or a run", async () => {
    const t = setup();
    const rec = ready();
    rec.pages[1].image = { file: "new.png", accepted: true, previous: "old.png", forText: textHash(rec.pages[1]) };
    rec.pages[1].coloring = { file: "c-new.png", previous: "c-old.png", forImage: "new.png" };
    rec.cast[0].previousSheet = "esther-aaaaaaaa.png";
    await t.stores.books.create(rec);
    const img = await t.call("PUT", "purim/pages/1/picture", { json: { target: "image", usePrevious: true } });
    expect(img.json.pages[1].image).toMatchObject({ file: "old.png", previous: "new.png", accepted: false });
    expect(img.json.pages[1].coloring.stale).toBe(true);
    const accepted = await t.call("PUT", "purim/pages/1/picture", { json: { target: "image", accepted: true } });
    expect(accepted.json.pages[1].image.accepted).toBe(true);
    const col = await t.call("PUT", "purim/pages/1/picture", { json: { target: "coloring", usePrevious: true } });
    expect(col.json.pages[1].coloring).toMatchObject({ file: "c-old.png", previous: "c-new.png" });
    const sheet = await t.call("PUT", "purim/cast/esther/sheet", { json: { usePrevious: true } });
    expect(sheet.json.cast[0]).toMatchObject({ previousSheet: "esther-1a2b3c4d.png", sheetApproved: false });
    expect(sheet.json.cast[0].sheetUrl).toContain("esther-aaaaaaaa.png");
    expect((await t.call("PUT", "purim/cast/esther/sheet", { json: { usePrevious: true } })).status).toBe(200);
    expect(t.started).toHaveLength(0);
    expect(await t.stores.costs.listByOrder("book-purim")).toEqual([]);
    expect(
      (await t.call("PUT", "purim/pages/2/picture", { json: { target: "image", usePrevious: true } })).status,
    ).toBe(409);
    expect((await t.call("PUT", "purim/pages/2/picture", { json: { target: "image", accepted: true } })).status).toBe(
      409,
    );
    expect(
      (await t.call("PUT", "purim/pages/2/picture", { json: { target: "coloring", usePrevious: true } })).status,
    ).toBe(409);
    expect(
      (await t.call("PUT", "purim/pages/1/picture", { json: { target: "coloring", accepted: true } })).status,
    ).toBe(400);
    expect((await t.call("PUT", "purim/pages/1/picture", { json: { target: "image" } })).status).toBe(400);
  });
});

describe("runs (rules 2, 4 and 5)", () => {
  it("answers 503 without a workflow", async () => {
    const t = setup({ workflow: null });
    await t.stores.books.create(ready());
    expect((await t.call("POST", "purim/run", { json: { stage: "sheets" } })).status).toBe(503);
  });

  it("starts a run: claims the record, keeps updatedAt and answers 409 for a second one", async () => {
    const t = setup();
    const rec = ready();
    await t.stores.books.create(rec);
    const r = await t.call("POST", "purim/run", {
      json: { stage: "setup", pages: [1], redo: true, note: "warm", expectedUpdatedAt: AT },
    });
    expect(r.status).toBe(202);
    expect(r.json.run).toMatchObject({ state: "running" });
    expect(r.json.updatedAt).toBe(AT);
    expect(t.started).toEqual([{ id: "purim", req: { stage: "setup", pages: [1], redo: true, note: "warm" } }]);
    const saved = await t.stores.books.get("purim");
    expect(saved?.run).toMatchObject({ instanceId: "inst-1", until: "setup", capUsd: 20 });
    const second = await t.call("POST", "purim/run", { json: { stage: "setup" } });
    expect([second.status, second.json.error]).toEqual([409, "a run is already going"]);
    expect(t.started).toHaveLength(1);
    expect(t.audits.at(-1)).toMatchObject({ action: "book.run", bookId: "purim" });
  });

  it("answers 409 nothing to do for an empty run, before the claim", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const r = await t.call("POST", "purim/run", { json: { stage: "sheets" } });
    expect([r.status, r.json.error]).toEqual([409, "nothing to do: no item is missing or out of date for this step"]);
    expect(t.started).toHaveLength(0);
    expect((await t.stores.books.get("purim"))?.run.state).toBe("idle");
    // with redo and the item named, there is something to do
    const named = await t.call("POST", "purim/run", { json: { stage: "sheets", cast: ["esther"], redo: true } });
    expect(named.status).toBe(202);
  });

  it("defaults redo to false and never sends every item", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    await t.call("POST", "purim/run", { json: { stage: "setup" } });
    expect(t.started[0].req).toEqual({ stage: "setup", redo: false });
  });

  it("checks the order of stages and the pages and characters it names", async () => {
    const t = setup();
    await t.stores.books.create(ready({ style: null, cast: [] }));
    expect((await t.call("POST", "purim/run", { json: { stage: "sheets" } })).json.error).toBe("set up the book first");
    expect((await t.call("POST", "purim/run", { json: { stage: "pictures" } })).status).toBe(409);
    expect((await t.call("POST", "purim/run", { json: { stage: "outline" } })).json.error).toBe("save the brief first");
    expect((await t.call("POST", "purim/run", { json: { stage: "drafts" } })).json.error).toBe(
      "write the outline first",
    );
    expect((await t.call("POST", "purim/run", { json: { stage: "nope" } })).status).toBe(400);
    expect((await t.call("POST", "purim/run", { json: { stage: "setup", pages: [42] } })).status).toBe(400);
    const u = setup();
    const unapproved = ready();
    unapproved.cast[0].sheetApproved = false;
    await u.stores.books.create(unapproved);
    expect((await u.call("POST", "purim/run", { json: { stage: "pictures" } })).json.error).toBe(
      "approve the character sheets first",
    );
    expect((await u.call("POST", "purim/run", { json: { stage: "sheets", cast: ["ghost"] } })).status).toBe(400);
    expect(u.started).toHaveLength(0);
  });

  it("estimates first: 409 when nothing is left under the cap, counted over the lifetime of the book", async () => {
    const t = setup();
    await t.stores.books.create(ready({ capUsd: 1 }));
    await t.stores.costs.add({
      orderId: "book-purim",
      at: AT,
      kind: "image",
      model: "m",
      latencyMs: 1,
      outcome: "ok",
      usd: 0.6,
    });
    await t.stores.costs.add({
      orderId: "book-purim",
      at: AT,
      kind: "image",
      model: "m",
      latencyMs: 1,
      outcome: "ok",
      usd: 0.4,
    });
    // sheets has nothing to make, so only "nothing left under the cap" can refuse it
    const r = await t.call("POST", "purim/run", { json: { stage: "sheets" } });
    expect([r.status, r.json.error]).toEqual([409, "The spending limit for this book was reached."]);
    expect(t.started).toHaveLength(0);
    expect((await t.stores.books.get("purim"))?.run.state).toBe("idle");
    await t.call("PUT", "purim", { json: { capUsd: 1.5 } });
    expect((await t.call("POST", "purim/run", { json: { stage: "setup" } })).status).toBe(202);
  });

  it("marks a run failed when it has no live instance, and one that ended without closing", async () => {
    const t = setup();
    const running = (instanceId: string | null, startedAt: string) => ({
      ...bookRecord().run,
      state: "running" as const,
      instanceId,
      startedAt,
    });
    await t.stores.books.create(ready({ run: running(null, "2026-12-01T11:00:00.000Z") }));
    expect((await t.call("GET", "purim")).json.run).toMatchObject({ state: "failed", error: "the run failed" });
    // a young run with no instance yet is left alone
    const u = setup();
    await u.stores.books.create(ready({ run: running(null, new Date(clock.t - 1000).toISOString()) }));
    expect((await u.call("GET", "purim")).json.run.state).toBe("running");
    // an instance the host no longer knows, past the grace time
    const v = setup();
    v.workflow.status_ = "unknown";
    await v.stores.books.create(ready({ run: running("gone", "2026-12-01T11:00:00.000Z") }));
    expect((await v.call("GET", "")).json[0].run.state).toBe("failed");
    // a failed run no longer blocks a new one
    expect((await v.call("POST", "purim/run", { json: { stage: "setup" } })).status).toBe(202);
    const w = setup();
    w.workflow.status_ = "failed";
    await w.stores.books.create(ready({ run: running("dead", new Date(clock.t - 1000).toISOString()) }));
    expect((await w.call("GET", "purim")).json.run.state).toBe("failed");
  });

  it("marks the run failed when the workflow cannot be started", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    t.workflow.fail = true;
    await expect(t.call("POST", "purim/run", { json: { stage: "setup" } })).rejects.toThrow("no host");
    expect((await t.stores.books.get("purim"))?.run).toMatchObject({
      state: "failed",
      error: "the run could not be started",
    });
  });
});

describe("estimates", () => {
  it("counts only what is missing or stale", async () => {
    const t = setup();
    const rec = ready();
    for (const p of rec.pages) p.scene = sceneOf(p);
    rec.pages[0].image = { file: "p00.jpg", accepted: true, previous: null, forText: textHash(rec.pages[0]) };
    rec.pages[1].image = { file: "p01.jpg", accepted: true, previous: null, forText: "stale000" };
    await t.stores.books.create(rec);
    const pictures = (await t.call("GET", "purim/estimate", { query: { stage: "pictures" } })).json;
    expect(pictures.items).toBe(2);
    expect(pictures.usd).toBeGreaterThan(0);
    expect((await t.call("GET", "purim/estimate", { query: { stage: "sheets" } })).json).toEqual({ usd: 0, items: 0 });
    expect((await t.call("GET", "purim/estimate", { query: { stage: "setup" } })).json.items).toBe(0);
    // page 1 has a picture that is accepted: one coloring page is missing (the cover has none)
    const col = (await t.call("GET", "purim/estimate", { query: { stage: "coloring" } })).json;
    expect(col.items).toBe(1);
    expect((await t.call("GET", "purim/estimate", { query: { stage: "x" } })).status).toBe(400);
  });
});

describe("estimates take the same input as a run", () => {
  /** A finished book: outline, words, scenes, accepted pictures and coloring pages, one sheet. */
  function done(): BookProjectRecord {
    const rec = ready({
      outline: [1, 2].map((n) => ({ number: n, title: `T${n}`, summary: "S", references: [] })),
    });
    for (const p of rec.pages) {
      p.scene = sceneOf(p);
      p.image = { file: `p0${p.number}.jpg`, accepted: true, previous: null, forText: textHash(p) };
      if (p.number !== 0) p.coloring = { file: `p0${p.number}.png`, previous: null, forImage: p.image.file };
    }
    return rec;
  }
  const est = async (t: ReturnType<typeof setup>, query: Record<string, string>) =>
    t.call("GET", "purim/estimate", { query });

  it("prices a redo of one page or one picture, and nothing without redo", async () => {
    const t = setup();
    await t.stores.books.create(done());
    const redo = { redo: "true", pages: "1" };
    for (const stage of ["drafts", "setup", "pictures", "coloring"]) {
      const one = stage === "setup" ? 2 : 1; // a redo of setup also draws the style again
      const on = (await est(t, { stage, ...redo })).json;
      expect([stage, on.items, on.usd > 0]).toEqual([stage, one, true]);
      expect([stage, (await est(t, { stage, pages: "1" })).json]).toEqual([stage, { usd: 0, items: 0 }]);
    }
    const sheet = (await est(t, { stage: "sheets", cast: "esther", redo: "true" })).json;
    expect([sheet.items, sheet.usd > 0]).toEqual([1, true]);
    expect((await est(t, { stage: "sheets", cast: "esther" })).json.items).toBe(0);
    expect((await est(t, { stage: "pictures", pages: "1,2", redo: "true" })).json.items).toBe(2);
    expect((await est(t, { stage: "pictures", redo: "true" })).json.items).toBe(0);
  });

  it("refuses bad values with 400", async () => {
    const t = setup();
    await t.stores.books.create(done());
    const bad: Array<Record<string, string>> = [
      { stage: "pictures", pages: "x" },
      { stage: "pictures", pages: "1,,2" },
      { stage: "pictures", pages: "-1" },
      { stage: "pictures", pages: "42" },
      { stage: "pictures", redo: "yes" },
      { stage: "sheets", cast: "Ghost" },
      { stage: "sheets", cast: "nobody" },
      { stage: "drafts", pages: "9" },
      { stage: "nope" },
      {},
    ];
    for (const q of bad) expect([JSON.stringify(q), (await est(t, q)).status]).toEqual([JSON.stringify(q), 400]);
  });

  it("agrees with the run on whether there is anything to make, for every stage", async () => {
    const cases: Array<[Record<string, string>, Record<string, unknown>]> = [
      [
        { stage: "drafts", pages: "1", redo: "true" },
        { stage: "drafts", pages: [1], redo: true },
      ],
      [
        { stage: "drafts", pages: "1" },
        { stage: "drafts", pages: [1] },
      ],
      [
        { stage: "setup", pages: "1", redo: "true" },
        { stage: "setup", pages: [1], redo: true },
      ],
      [{ stage: "setup" }, { stage: "setup" }],
      [
        { stage: "sheets", cast: "esther", redo: "true" },
        { stage: "sheets", cast: ["esther"], redo: true },
      ],
      [{ stage: "sheets" }, { stage: "sheets" }],
      [
        { stage: "pictures", pages: "1", redo: "true" },
        { stage: "pictures", pages: [1], redo: true },
      ],
      [{ stage: "pictures" }, { stage: "pictures" }],
      [
        { stage: "coloring", pages: "1", redo: "true" },
        { stage: "coloring", pages: [1], redo: true },
      ],
      [{ stage: "coloring" }, { stage: "coloring" }],
    ];
    for (const [query, body] of cases) {
      const t = setup();
      // a run with something to make starts; one with nothing to make is refused, as the estimate says
      await t.stores.books.create(done());
      const items = (await est(t, query)).json.items;
      const run = await t.call("POST", "purim/run", { json: body });
      expect([JSON.stringify(query), run.status]).toEqual([JSON.stringify(query), items > 0 ? 202 : 409]);
      if (items === 0) expect(run.json.error).toMatch(/^nothing to do/);
    }
  });
});

describe("pages an upload leaves without a heading, or with only questions", () => {
  const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const para = (text: string, style = "", pageBreak = false) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r>${pageBreak ? '<w:r><w:br w:type="page"/></w:r>' : ""}</w:p>`;
  /** A stored-entry zip of a .docx with an untitled page, a titled page and a questions page. */
  function document(): Uint8Array {
    const body = [
      para("The first lantern was lit at dusk.", "", true),
      para("The lamp", "Heading1"),
      para("The second lantern was lit at dawn.", "", true),
      para("Questions"),
      para("Who lit the first lantern?"),
      para("When was the second lit?"),
    ].join("");
    const data = Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`);
    const name = Buffer.from("word/document.xml");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(46 + name.length, 12);
    end.writeUInt32LE(30 + name.length + data.length, 16);
    return Buffer.concat([local, name, data, cd, name, end]);
  }
  type PageOut = { number: number; title: string; text: string[]; references: string[]; questions?: string[] };
  const asWords = (p: PageOut) => ({
    number: p.number,
    title: p.title,
    text: p.text,
    references: p.references,
    ...(p.questions ? { questions: p.questions } : {}),
  });

  it("can be added to, moved, removed, saved and approved", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    const up = await t.call("PUT", "purim/manuscript", { body: document(), type: docxType });
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    const pages: PageOut[] = up.json.pages;
    const untitled = pages.find((p) => p.title === "" && p.text.length > 0);
    const asked = pages.find((p) => p.text.length === 0 && (p.questions?.length ?? 0) > 0);
    expect(untitled, "a page with no heading").toBeDefined();
    expect(asked, "a page with only questions").toBeDefined();

    // the whole list as the admin page sends it, with a new page added at the end
    const added = await t.call("PUT", "purim/pages", {
      json: { pages: [...pages.map(asWords), { title: "Added", text: ["New words."], references: [] }] },
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    expect(added.json.pages).toHaveLength(pages.length + 1);

    // moved: the same pages in the reverse order keep their numbers
    const reversed = [...added.json.pages].reverse() as PageOut[];
    const moved = await t.call("PUT", "purim/pages", { json: { pages: reversed.map(asWords) } });
    expect(moved.status).toBe(200);
    expect(moved.json.pages.map((p: PageOut) => p.number)).toEqual(reversed.map((p) => p.number));

    // removed
    const rest = reversed.filter((p) => p.number !== untitled?.number);
    const removed = await t.call("PUT", "purim/pages", { json: { pages: rest.map(asWords) } });
    expect(removed.status).toBe(200);
    expect(removed.json.pages.map((p: PageOut) => p.number)).not.toContain(untitled?.number);

    // saved and approved, the untitled page as it is and the questions page without paragraphs
    const saved = await t.call("PUT", `purim/pages/${asked?.number}`, { json: asWords(asked as PageOut) });
    expect(saved.status).toBe(200);
    for (const p of removed.json.pages as Array<PageOut & { textHash: string }>) {
      const r = await t.call("PUT", `purim/pages/${p.number}/approval`, {
        json: { approved: true, textHash: p.textHash },
      });
      expect([p.number, r.status]).toEqual([p.number, 200]);
    }
    expect((await t.call("GET", "purim")).json.locked).toBe(true);
  });

  it("keeps an untitled page savable, but a page with neither words nor questions cannot be saved or approved", async () => {
    const t = setup();
    await t.stores.books.create(
      bookRecord("purim", { pages: [page(1, { title: "", approved: false, approvedHash: null })] }),
    );
    const same = await t.call("PUT", "purim/pages/1", {
      json: { title: "", text: ["Words of page 1."], references: [] },
    });
    expect(same.status).toBe(200);
    const hash = same.json.pages[0].textHash;
    expect((await t.call("PUT", "purim/pages/1/approval", { json: { approved: true, textHash: hash } })).status).toBe(
      200,
    );
    const empty = await t.call("PUT", "purim/pages/1", { json: { title: "", text: [], references: [] } });
    expect(empty.status).toBe(400);
    expect((await t.stores.books.get("purim"))?.pages[0].approved).toBe(true);
    // a page that somehow has neither is refused its approval, whatever hash the caller sends
    await t.stores.books.create(
      bookRecord("empty", { pages: [page(1, { title: "", text: [], approved: false, approvedHash: null })] }),
    );
    const bare = await t.call("PUT", "empty/pages/1/approval", {
      json: { approved: true, textHash: textHash({ text: [] }) },
    });
    expect(bare.status).toBe(409);
    expect(bare.json.error).toMatch(/no words and no questions/);
  });
});

describe("manuscript uploads (rule 11)", () => {
  const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  /** A zip with one stored entry. */
  function docx(paras: string[]): Uint8Array {
    const xml = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${paras
      .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>`)
      .join("")}</w:body></w:document>`;
    const data = Buffer.from(xml);
    const name = Buffer.from("word/document.xml");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(46 + name.length, 12);
    end.writeUInt32LE(30 + name.length + data.length, 16);
    return Buffer.concat([local, name, data, cd, name, end]);
  }

  it("reads a document into pages numbered from 1 and stores the file", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    const r = await t.call("PUT", "purim/manuscript", {
      body: docx(["First page words.", "Second page words."]),
      type: docxType,
    });
    expect(r.status).toBe(200);
    expect(r.json.pages.map((p: { number: number }) => p.number)).toEqual([1, 2]);
    expect(r.json.pages.every((p: { source: string; approved: boolean }) => p.source === "upload" && !p.approved)).toBe(
      true,
    );
    expect(r.json.step).toBe("approve");
    expect(await t.stores.files.get("books", "purim", "draft/manuscript.docx")).not.toBeNull();
    expect(t.audits.at(-1)).toMatchObject({ action: "book.manuscript", bookId: "purim" });
  });

  it("checks the byte limit before parsing, and the type and content", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    const big = new Uint8Array(contract.MAX_MANUSCRIPT_BYTES + 1);
    expect((await t.call("PUT", "purim/manuscript", { body: big, type: docxType })).status).toBe(413);
    expect((await t.call("PUT", "purim/manuscript", { body: enc("hello"), type: "text/plain" })).status).toBe(400);
    expect((await t.call("PUT", "purim/manuscript", { body: new Uint8Array(0), type: docxType })).status).toBe(400);
    const junk = await t.call("PUT", "purim/manuscript", { body: enc("not a zip file at all"), type: docxType });
    expect(junk.status).toBeGreaterThanOrEqual(400);
    expect(junk.status).toBeLessThan(500);
    expect((await t.stores.books.get("purim"))?.pages).toEqual([]);
  });

  it("takes expectedUpdatedAt as a query parameter; a stale one is 409 and nothing changes", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    const body = docx(["First page words."]);
    const stale = await t.call("PUT", "purim/manuscript", {
      body,
      type: docxType,
      query: { expectedUpdatedAt: "2020-01-01T00:00:00.000Z" },
    });
    expect(stale.status).toBe(409);
    expect((await t.stores.books.get("purim"))?.pages).toEqual([]);
    const ok = await t.call("PUT", "purim/manuscript", { body, type: docxType, query: { expectedUpdatedAt: AT } });
    expect(ok.status).toBe(200);
  });

  it("does not replace pages that already have pictures", async () => {
    const t = setup();
    const rec = ready();
    rec.pages[1].image = { file: "p01.jpg", accepted: true, previous: null, forText: "x" };
    await t.stores.books.create(rec);
    expect((await t.call("PUT", "purim/manuscript", { body: docx(["New words."]), type: docxType })).status).toBe(409);
  });
});

describe("draft files", () => {
  it("serves draft pictures and sheets by exact pattern, private and uncached", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    await t.stores.files.put("books", "purim", "draft/images/p01-aa.jpg", PNG, "image/jpeg");
    await t.stores.files.put("books", "purim", "draft/sheets/esther-1a2b3c4d.png", PNG, "image/png");
    await t.stores.files.put("books", "purim", "draft/art/images/p01-aa.png", PNG, "image/png");
    await t.stores.files.put("books", "purim", "pool/images/p01-aa.jpg", PNG, "image/jpeg");
    await t.stores.files.put("books", "purim", "draft/costs.jsonl", enc("{}"), "text/plain");
    const ok = await t.call("GET", "purim/files/images/p01-aa.jpg");
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("private, no-store");
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["content-type"]).toBe("image/jpeg");
    expect((await t.call("GET", "purim/files/sheets/esther-1a2b3c4d.png")).status).toBe(200);
    for (const p of [
      "files/art/p01-aa.png",
      "files/art/images/p01-aa.png",
      "files/images/..",
      "files/images/..%2Fcosts.jsonl",
      "files/images/P01.jpg",
      "files/images/p01-aa.gif",
      "files/sheets/esther.png",
      "files/sheets/../images/p01-aa.jpg",
      "files/costs.jsonl",
      "files/pool/p01-aa.jpg",
      "files/images/missing-zz.jpg",
      "files/manuscript/x.docx",
    ]) {
      expect([p, (await t.call("GET", `purim/${p}`)).status]).toEqual([p, 404]);
    }
    expect((await t.call("GET", "nobody/files/images/p01-aa.jpg")).status).toBe(404);
  });

  it("serves a picture that is only in the pool, as after from-published", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    await t.stores.files.put("books", "purim", "pool/images/p12.jpg", PNG, "image/jpeg");
    await t.stores.files.put("books", "purim", "pool/coloring/p12.png", PNG, "image/png");
    await t.stores.files.put("books", "purim", "pool/art/images/p12.png", PNG, "image/png");
    const img = await t.call("GET", "purim/files/images/p12.jpg");
    expect(img.status).toBe(200);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    expect((await t.call("GET", "purim/files/coloring/p12.png")).status).toBe(200);
    expect((await t.call("GET", "purim/files/images/p12.png")).status).toBe(404);
  });
});

describe("saves", () => {
  it("answers 409 for a stale expectedUpdatedAt on every write kind", async () => {
    const t = setup();
    await t.stores.books.create(ready());
    const stale = { expectedUpdatedAt: "2020-01-01T00:00:00.000Z" };
    const brief = { topic: "t", pageCount: 6 };
    for (const [m, p, json] of [
      ["PUT", "purim/brief", { ...brief, ...stale }],
      ["PUT", "purim/pages/1", { ...words(1), ...stale }],
      ["PUT", "purim/pages", { pages: [], ...stale }],
      ["POST", "purim/run", { stage: "sheets", ...stale }],
    ] as const) {
      expect([p, (await t.call(m, p, { json })).status]).toEqual([p, 409]);
    }
    expect((await t.call("PUT", "purim/brief", { json: { ...brief, pageCount: 3 } })).status).toBe(400);
    expect((await t.call("PUT", "purim/brief", { json: brief })).json.brief).toMatchObject({
      topic: "t",
      pageCount: 6,
    });
  });

  it("saves an outline of whole numbered entries", async () => {
    const t = setup();
    await t.stores.books.create(bookRecord("purim"));
    const entry = (n: number) => ({ number: n, title: `T${n}`, summary: "S", references: ["Esther 1"] });
    const ok = await t.call("PUT", "purim/outline", { json: { outline: [1, 2, 3, 4].map(entry) } });
    expect(ok.json.outline).toHaveLength(4);
    expect((await t.call("PUT", "purim/outline", { json: { outline: [1, 1, 3, 4].map(entry) } })).status).toBe(400);
    expect((await t.call("PUT", "purim/outline", { json: { outline: [1, 2].map(entry) } })).status).toBe(400);
  });

  it("reports an unknown route as 404", async () => {
    const t = setup();
    expect((await t.call("PATCH", "purim")).status).toBe(404);
    expect((await t.call("GET", "purim/unknown")).status).toBe(404);
    expect((await t.call("GET", "Bad_Id")).status).toBe(400);
  });
});
