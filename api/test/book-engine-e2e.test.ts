// A whole book through the real API core and the real engine pipeline, on fakes: filesystem stores, the Foundry mock
// (api/mock-foundry/server.mjs, in this process on 127.0.0.1) and a fake workflow whose runs this file drives itself
// through the real activities. Synthetic people and text only. Nothing here reaches a real service.
// The final family order needs Playwright Chromium for its PDF: without it that one test is skipped.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs mock server, no type declarations
import * as mock from "../mock-foundry/server.mjs";
import { estimateImageCost, textHash } from "../src/pipeline.js";
import type { BookProjectRecord, BookRunRequest } from "../src/ports.js";
import { type ActivityDeps, runStage } from "../src/workflow/activities.js";
import { type BookActivityDeps, finishBookRun, runBookStageActivity } from "../src/workflow/book-activities.js";
import type { Reply } from "./helpers.js";
import { bookRecord, cleanTempRoots, dec, enc, type Harness, makeHarness, PEOPLE, REPO, tempRoot } from "./helpers.js";

const { createMockServer, makePng } = mock as {
  createMockServer: (o?: { log?: (l: string) => void }) => Server;
  makePng: (w: number, h: number, seed?: number) => Buffer;
};

let chromiumPath = "";
try {
  chromiumPath = chromium.executablePath();
} catch {
  /* not installed */
}
const hasChromium = chromiumPath !== "" && existsSync(chromiumPath);
if (!hasChromium) console.warn("book-engine-e2e: the PDF test is SKIPPED because Playwright Chromium is not installed");

const OWNER_EMAIL = "owner@example.com";
const ADMIN = { who: "u-owner", email: OWNER_EMAIL };
const NOT_ADMIN = { who: "u-dana", email: "dana@example.com" };
const BOOK = "lantern-walk";
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** What the mock was asked for, by kind: every one of these would be a paid call on the real services. */
const paid = { text: 0, image: 0 };
/** Every request body the mock received (the text a real service would have been sent). */
const sentBodies: string[] = [];
const paidNow = (): number => paid.text + paid.image;

let server: Server;
let h: Harness;
let wsRoot: string;
let settings: Record<string, string>;
const savedEnv: Record<string, string | undefined> = {};

// biome-ignore lint/suspicious/noExplicitAny: a test reads many JSON shapes
type Json = any;

const adm = (method: string, rest: string, o: Parameters<Harness["call"]>[2] = {}): Promise<Reply> =>
  h.call(method, `/api/admin/projects${rest}`, { ...ADMIN, ...o });
const view = async (id = BOOK): Promise<Json> => {
  const r = await adm("GET", `/${id}`);
  expect(r.status).toBe(200);
  return r.json;
};
const activityDeps = (): BookActivityDeps => ({ stores: h.stores, env: settings, workspaceRoot: wsRoot });

/**
 * POST /run on the API, then what the workflow does with the instance it started: the real stage activity and the
 * real closing step, over the same stores. Returns the activity's result.
 */
async function runStageOnApi(id: string, body: BookRunRequest, deps = activityDeps()) {
  const before = h.workflow.startedBooks.length;
  const r = await adm("POST", `/${id}/run`, { json: body });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  expect(h.workflow.startedBooks).toHaveLength(before + 1);
  const started = h.workflow.startedBooks[before];
  expect(started.bookId).toBe(id);
  const rec = (await h.stores.books.get(id)) as BookProjectRecord;
  const instanceId = rec.run.instanceId as string;
  expect(instanceId).toBeTruthy();
  const result = await runBookStageActivity({ bookId: id, req: started.req, instanceId }, deps);
  await finishBookRun({ bookId: id, ...result, instanceId }, deps);
  return result;
}

/** A minimal .docx made in memory: one story page per paragraph group, a page break before each. */
function makeDocx(pages: string[]): Buffer {
  const body = pages.map((t) => `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`).join("");
  const xml = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`;
  const data = Buffer.from(xml);
  const name = Buffer.from("word/document.xml");
  const packed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(packed.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(name.length, 28);
  const central = Buffer.concat([cd, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return Buffer.concat([local, name, packed, central, end]);
}

/** Folders a book run could write into by mistake (the repo's book, picture, order and work folders), not the code. */
const WATCHED = [
  "public/book",
  "public/books",
  "public/images",
  "public/coloring",
  "public/orders",
  "art",
  "story",
  "pdf",
  "orders-work",
  "family-test",
  "tests/fixtures/books",
];
/** One hash of the names, sizes and times of every file under the watched folders. */
function repoFilesHash(): string {
  const hash = createHash("sha256");
  const walk = (rel: string): void => {
    const abs = path.join(REPO, rel);
    if (!existsSync(abs)) return;
    for (const name of readdirSync(abs).sort()) {
      const r = `${rel}/${name}`;
      const st = lstatSync(path.join(REPO, r));
      if (st.isDirectory()) walk(r);
      else hash.update(`${r}\0${st.size}\0${st.mtimeMs}\n`);
    }
  };
  for (const w of WATCHED) walk(w);
  return hash.digest("hex");
}
let repoBefore = "";

beforeAll(async () => {
  repoBefore = repoFilesHash();
  server = createMockServer({
    log: (line) => {
      if (/\/v1\/messages /.test(line)) paid.text++;
      else if (/\/images\/(generations|edits) /.test(line)) paid.image++;
    },
  });
  server.on("request", (req) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => sentBodies.push(Buffer.concat(chunks).toString("latin1")));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  settings = Object.fromEntries([
    ["ANTHROPIC_FOUNDRY_BASE_URL", `http://127.0.0.1:${port}`],
    ["ANTHROPIC_FOUNDRY_API_KEY", "mock-key"],
    ["AZURE_IMAGE_ENDPOINT", `http://127.0.0.1:${port}`],
    ["AZURE_IMAGE_API_KEY", "mock-key"],
    ["AZURE_AUTH", "api-key"],
    ["REQUESTS_PER_MINUTE", "6000"],
    ["FAMILY_ORDER_CAP", "20"],
  ]);

  for (const [k, v] of Object.entries(settings)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  h = makeHarness({ env: { ...settings, ...Object.fromEntries([["OWNER_EMAIL", OWNER_EMAIL]]) }, seedBaseBook: false });
  wsRoot = path.join(tempRoot("bkws-"), "ws");
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((r) => server.close(() => r()));
  cleanTempRoots();
});

describe("a typed book, from New book to a family order", () => {
  let v100Bytes = "";

  it("brief, outline and drafts: the engine writes a page per outline entry, unapproved, and every call is on the book's ledger", async () => {
    const made = await adm("POST", "", { json: { id: BOOK, title: "The Lantern Walk", ages: "5 to 9" } });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ id: BOOK, step: "manuscript", pages: [], locked: false });

    const brief = await adm("PUT", `/${BOOK}/brief`, {
      json: { topic: "A walk home by lantern light", passages: "Exodus 14", ages: "5 to 9", pageCount: 4 },
    });
    expect(brief.status).toBe(200);
    expect(brief.json.brief.pageCount).toBe(4);

    const calls = paidNow();
    const outline = await runStageOnApi(BOOK, { stage: "outline" });
    expect(outline).toMatchObject({ ok: true, status: "done" });
    expect(paid.text).toBeGreaterThan(0);
    expect(paidNow()).toBeGreaterThan(calls);
    const afterOutline = await view();
    expect(afterOutline.outline).toHaveLength(4);
    expect(afterOutline.outline.map((o: { number: number }) => o.number)).toEqual([1, 2, 3, 4]);

    const drafts = await runStageOnApi(BOOK, { stage: "drafts" });
    expect(drafts.ok).toBe(true);
    const drafted = await view();
    expect(drafted.pages.map((p: { number: number }) => p.number)).toEqual([1, 2, 3, 4]);
    for (const p of drafted.pages) {
      expect(p.source).toBe("draft");
      expect(p.approved).toBe(false);
      expect(p.text.join("").length).toBeGreaterThan(10);
    }
    expect(drafted.step).toBe("approve");
    expect(drafted.locked).toBe(false);
    // one cost entry per paid call, filed under the book and never under a person
    const entries = await h.stores.costs.listByOrder(`book-${BOOK}`);
    expect(entries).toHaveLength(paidNow());
    expect(entries.every((e) => e.usd > 0)).toBe(true);
  }, 120_000);

  it("setup, sheets and pictures are refused until every page is approved", async () => {
    for (const stage of ["setup", "sheets", "pictures", "coloring"] as const) {
      const r = await adm("POST", `/${BOOK}/run`, { json: { stage } });
      expect(r.status, stage).toBe(409);
      expect(r.json.error, stage).toBe("approve every page first");
    }
    expect(h.workflow.startedBooks.filter((s) => s.req.stage !== "outline" && s.req.stage !== "drafts")).toEqual([]);
  });

  it("approve: a stale hash is refused; approving every page locks the text", async () => {
    const v = await view();
    const stale = await adm("PUT", `/${BOOK}/pages/1/approval`, { json: { approved: true, textHash: "0".repeat(16) } });
    expect(stale.status).toBe(409);
    for (const p of v.pages) {
      const r = await adm("PUT", `/${BOOK}/pages/${p.number}/approval`, {
        json: { approved: true, textHash: p.textHash },
      });
      expect(r.status).toBe(200);
    }
    const locked = await view();
    expect(locked.locked).toBe(true);
    expect(locked.step).toBe("setup");
  });

  it("setup and sheets: style, cast and a scene per page come from the engine; the main sheet is drawn, then approved", async () => {
    const setup = await runStageOnApi(BOOK, { stage: "setup" });
    expect(setup.ok).toBe(true);
    const s = await view();
    expect(s.style?.imageStyle).toBeTruthy();
    expect(s.cast.length).toBeGreaterThan(0);
    expect(s.cast.some((c: { main: boolean }) => c.main)).toBe(true);
    // the cover (page 0) is made by the engine; every page has a scene
    expect(s.pages.map((p: { number: number }) => p.number)).toEqual([0, 1, 2, 3, 4]);
    for (const p of s.pages) expect(p.scene?.prompt, `page ${p.number}`).toBeTruthy();
    // The engine proposes its own safety rules, the family profile and the two bystander cast members; the flow uses them as proposed.
    expect(s.style.promptRules.some((r: string) => /\bkill\b/.test(r))).toBe(true);
    expect(s.cast.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining(["family", "modern"]));
    expect(s.family?.mouse.name).toBeTruthy();
    expect(s.familyReadiness).toMatchObject({ ready: true, pages: [2] });

    // pictures wait for the character sheets
    const early = await adm("POST", `/${BOOK}/run`, { json: { stage: "pictures" } });
    expect(early.status).toBe(409);
    expect(early.json.error).toBe("approve the character sheets first");

    const sheets = await runStageOnApi(BOOK, { stage: "sheets" });
    expect(sheets.ok).toBe(true);
    const drawn = await view();
    const main = drawn.cast.filter((c: { main: boolean }) => c.main);
    for (const c of main) {
      expect(c.sheetUrl).toMatch(new RegExp(`^/api/admin/projects/${BOOK}/files/sheets/${c.id}-[0-9a-f]{8}\\.png$`));
      const file = await h.call("GET", c.sheetUrl, ADMIN);
      expect(file.status).toBe(200);
      expect(file.headers["cache-control"]).toBe("private, no-store");
      expect(
        Buffer.from(file.body as Uint8Array)
          .subarray(1, 4)
          .toString(),
      ).toBe("PNG");
      const ok = await adm("PUT", `/${BOOK}/cast/${c.id}/approval`, { json: { approved: true } });
      expect(ok.status).toBe(200);
    }
  }, 120_000);

  it("pictures and coloring: one master and one reader copy per page, accepted by the admin, then a coloring page per story page", async () => {
    const pics = await runStageOnApi(BOOK, { stage: "pictures" });
    expect(pics.ok).toBe(true);
    const drawn = await view();
    for (const p of drawn.pages) {
      expect(p.image?.file, `page ${p.number}`).toMatch(/^p\d{2}-[0-9a-f]{8}\.jpg$/);
      expect(p.image.accepted).toBe(false);
      expect(p.image.stale).toBe(false);
      const file = await h.call("GET", p.image.url, ADMIN);
      expect(file.status).toBe(200);
      expect((file.body as Uint8Array).length).toBeLessThanOrEqual(400 * 1024);
      expect(
        (await h.stores.files.get("books", BOOK, `draft/art/images/${p.image.file.replace(/\.jpg$/, ".png")}`)) !==
          null,
        `master of page ${p.number}`,
      ).toBe(true);
    }
    // an unaccepted picture cannot be coloured
    const tooSoon = await adm("POST", `/${BOOK}/run`, { json: { stage: "coloring" } });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.json.error).toMatch(/nothing to do/);
    for (const p of drawn.pages) {
      const r = await adm("PUT", `/${BOOK}/pages/${p.number}/picture`, {
        json: { target: "image", accepted: true },
      });
      expect(r.status).toBe(200);
    }
    const col = await runStageOnApi(BOOK, { stage: "coloring" });
    expect(col.ok).toBe(true);
    const done = await view();
    for (const p of done.pages) {
      if (p.number === 0) expect(p.coloring).toBeNull();
      else expect(p.coloring?.file, `page ${p.number}`).toMatch(/^p\d{2}-[0-9a-f]{8}\.png$/);
    }
    expect(done.step).toBe("publish");
  }, 240_000);

  it("publish: 1.0.0 is live; the anonymous reader gets the book and its pictures, and never a draft", async () => {
    const check = await adm("GET", `/${BOOK}/check`);
    expect(check.status).toBe(200);
    expect(check.json.problems ?? []).toEqual([]);
    const pub = await adm("POST", `/${BOOK}/publish`, { json: {} });
    expect(pub.status, JSON.stringify(pub.json)).toBe(200);
    expect(pub.json.version).toBe("1.0.0");

    const anon = await h.call("GET", `/api/books/${BOOK}/book.json`, { who: null });
    expect(anon.status).toBe(200);
    expect(anon.headers["cache-control"]).toBe("no-cache");
    v100Bytes = dec(anon.body as Uint8Array);
    const book = JSON.parse(v100Bytes);
    expect(book.title).toBe("The Lantern Walk");
    expect(book.version).toBe("1.0.0");
    expect(book.pages).toHaveLength(5);
    for (const p of book.pages) {
      const img = await h.call("GET", `/api/books/${BOOK}/${p.image.file}`, { who: null });
      expect(img.status, p.image.file).toBe(200);
      expect(img.headers["cache-control"]).toMatch(/immutable/);
      if (p.coloring) {
        const c = await h.call("GET", `/api/books/${BOOK}/${p.coloring.file}`, { who: null });
        expect(c.status, p.coloring.file).toBe(200);
      }
    }
    const versioned = await h.call("GET", `/api/books/${BOOK}/v/1.0.0/book.json`, { who: null });
    expect(versioned.status).toBe(200);
    expect(dec(versioned.body as Uint8Array)).toBe(v100Bytes);
    const listed = await h.call("GET", "/api/catalog", { who: null });
    expect(listed.json.books.some((b: { id: string }) => b.id === BOOK)).toBe(true);
    const entry = await h.stores.catalog.get(BOOK);
    expect(entry).toMatchObject({ status: "published", version: "1.0.0" });
    expect(entry?.bundle.kind).toBe("stored");
  });

  it("edit and publish again: new words need new approval and a new picture; 1.0.1 goes live and 1.0.0 stays readable", async () => {
    const before = await view();
    const page1 = before.pages.find((p: { number: number }) => p.number === 1);
    const edit = await adm("PUT", `/${BOOK}/pages/1`, {
      json: { title: page1.title, text: ["The lantern glowed softly on the path home."], references: [] },
    });
    expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    const edited = edit.json.pages.find((p: { number: number }) => p.number === 1);
    expect(edited.approved).toBe(false);
    expect(edited.image.stale).toBe(true);
    // no other page changed
    for (const p of edit.json.pages.filter((x: { number: number }) => x.number !== 1)) {
      expect(p.approved, `page ${p.number}`).toBe(true);
      expect(p.image.stale, `page ${p.number}`).toBe(false);
    }
    const blocked = await adm("POST", `/${BOOK}/publish`, { json: {} });
    expect(blocked.status).toBe(409);
    // readers still get 1.0.0
    const still = await h.call("GET", `/api/books/${BOOK}/book.json`, { who: null });
    expect(dec(still.body as Uint8Array)).toBe(v100Bytes);

    await adm("PUT", `/${BOOK}/pages/1/approval`, { json: { approved: true, textHash: edited.textHash } });
    const callsBefore = paid.image;
    const redraw = await runStageOnApi(BOOK, { stage: "pictures" });
    expect(redraw.ok).toBe(true);
    expect(paid.image - callsBefore, "only the stale page is drawn").toBeGreaterThan(0);
    const mid = await view();
    const fresh = mid.pages.find((p: { number: number }) => p.number === 1);
    expect(fresh.image.file).not.toBe(page1.image.file);
    expect(fresh.coloring.stale).toBe(true);
    await adm("PUT", `/${BOOK}/pages/1/picture`, { json: { target: "image", accepted: true } });
    expect((await runStageOnApi(BOOK, { stage: "coloring" })).ok).toBe(true);

    const pub = await adm("POST", `/${BOOK}/publish`, { json: {} });
    expect(pub.status, JSON.stringify(pub.json)).toBe(200);
    expect(pub.json.version).toBe("1.0.1");
    const live = JSON.parse(
      dec((await h.call("GET", `/api/books/${BOOK}/book.json`, { who: null })).body as Uint8Array),
    );
    expect(live.version).toBe("1.0.1");
    expect(live.pages.find((p: { number: number }) => p.number === 1).text).toEqual([
      "The lantern glowed softly on the path home.",
    ]);
    // 1.0.0 is immutable and its pictures are still in the pool
    const old = await h.call("GET", `/api/books/${BOOK}/v/1.0.0/book.json`, { who: null });
    expect(dec(old.body as Uint8Array)).toBe(v100Bytes);
    const oldPicture = JSON.parse(v100Bytes).pages[1].image.file;
    expect((await h.call("GET", `/api/books/${BOOK}/${oldPicture}`, { who: null })).status).toBe(200);
  }, 240_000);

  it("restore: 1.0.0 is live again, byte for byte, and no book file is written", async () => {
    const files = (await h.stores.files.list("books", BOOK, "v/")).map((f) => f.path).sort();
    const r = await adm("POST", `/${BOOK}/restore`, { json: { version: "1.0.0" } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(dec((await h.call("GET", `/api/books/${BOOK}/book.json`, { who: null })).body as Uint8Array)).toBe(
      v100Bytes,
    );
    expect((await h.stores.files.list("books", BOOK, "v/")).map((f) => f.path).sort()).toEqual(files);
    expect((await h.stores.catalog.get(BOOK))?.version).toBe("1.0.0");
    const missing = await adm("POST", `/${BOOK}/restore`, { json: { version: "9.9.9" } });
    expect(missing.status).toBe(404);
  });

  it.skipIf(!hasChromium)(
    "a family order based on the book runs through to its PDF, pinned to the version that was live",
    async () => {
      const put = await h.call("PUT", `/api/admin/catalog/${BOOK}`, {
        ...ADMIN,
        json: {
          title: "The Lantern Walk",
          language: "en",
          status: "published",
          sortOrder: 20,
          version: "1.0.0",
          personalizable: true,
          bundle: { kind: "stored", bookUrl: `/api/books/${BOOK}/book.json` },
        },
      });
      expect(put.status, JSON.stringify(put.json)).toBe(200);

      const made = await h.call("POST", "/api/orders", {
        who: "alice",
        json: { consent: true, adult: true, baseBook: BOOK },
      });
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      const orderId = made.json.orderId as string;
      const order = await h.stores.orders.get(orderId);
      expect(order).toMatchObject({ baseBook: BOOK, baseBookVersion: "1.0.0" });
      const fam = await h.call("PUT", `/api/orders/${orderId}/family`, {
        who: "alice",
        json: { people: PEOPLE, titleLine: "The Test Family" },
      });
      expect(fam.status, JSON.stringify(fam.json)).toBe(200);
      let seed = 1;
      for (const p of PEOPLE)
        await h.stores.files.put("photos", orderId, `${p.id}/1.png`, makePng(256, 256, seed++), "image/png");

      const deps: ActivityDeps = { stores: h.stores, env: settings, workspaceRoot: wsRoot, persistEveryMs: 150 };
      for (const until of ["descriptions", "sheets", "book"] as const) {
        const o = (await h.stores.orders.get(orderId)) as NonNullable<
          Awaited<ReturnType<Harness["stores"]["orders"]["get"]>>
        >;
        o.run = {
          ...o.run,
          state: "running",
          status: null,
          until,
          startedAt: "2026-12-01T12:00:00.000Z",
          finishedAt: null,
          error: null,
          instanceId: "inst-1",
        };
        await h.stores.orders.put(o);
        const r = await runStage({ orderId, req: { until }, instanceId: "inst-1" }, deps);
        expect(r.status, until).toBe(until === "book" ? "done" : `stopped after ${until}`);
      }
      const book = JSON.parse(dec((await h.stores.files.get("orders", orderId, "book.json"))?.bytes ?? null));
      expect(book.pages).toHaveLength(5);
      expect(JSON.stringify(book.personalization)).toContain("Test Family");
      // personalized pages have their own pictures; every other page names a picture of the base book's pool
      const own = (await h.stores.files.list("orders", orderId, "images/")).map((f) => f.path);
      expect(own.length, "the page whose scene names the family is redrawn").toBeGreaterThan(0);
      expect(own, "one family page, so one picture of its own").toHaveLength(1);
      for (const pg of book.pages) {
        const file: string = pg.image.file;
        if (pg.number === 2) {
          expect(file).toBe(`orders/${orderId}/${own[0]}`);
        } else {
          expect((await h.call("GET", `/api/books/${BOOK}/${file}`, { who: null })).status, file).toBe(200);
        }
      }
      const pdf = await h.stores.files.get("pdf", orderId, "book.pdf");
      expect(dec(pdf?.bytes.slice(0, 5) ?? null)).toBe("%PDF-");
      // the order's costs are its own; the book's ledger is untouched by it
      expect((await h.stores.costs.listByOrder(orderId)).length).toBeGreaterThan(0);
    },
    600_000,
  );
  it("no request a service received names the Hanukkah book: the engine and the family order send only this book's own words", () => {
    expect(sentBodies.length, "the mock saw the whole flow").toBeGreaterThan(20);
    // two fixed sentences of the engine's own prompts name Hanukkah on purpose (do not copy from it; not a menorah of it)
    const fixed = /such as Hanukkah or the Maccabees|a Hanukkah menorah \(hanukkiyah\)/g;
    const named = /hanukkah|maccabee|judea|165 ?b\.?c|judah/i;
    const hits = sentBodies.map((b) => b.replace(fixed, "")).filter((b) => named.test(b));
    expect(hits.map((b) => b.slice(Math.max(0, b.search(named) - 60), b.search(named) + 60))).toEqual([]);
  });

  it("the whole book run wrote no file into the repository", () => {
    expect(repoFilesHash()).toBe(repoBefore);
  });
});

describe("a book from an uploaded .docx", () => {
  const docxId = "docx-walk";

  it("the upload becomes pages, is stored privately, and approving every page locks the text", async () => {
    expect((await adm("POST", "", { json: { id: docxId, title: "The Docx Walk" } })).status).toBe(201);
    const bytes = makeDocx(["The first lantern was lit at dusk.", "The second lantern was lit at dawn."]);
    const wrongType = await adm("PUT", `/${docxId}/manuscript`, { body: bytes, type: "text/plain" });
    expect(wrongType.status).toBe(400);
    const empty = await adm("PUT", `/${docxId}/manuscript`, { body: new Uint8Array(0), type: DOCX_TYPE });
    expect(empty.status).toBe(400);
    const garbage = await adm("PUT", `/${docxId}/manuscript`, { body: enc("not a zip file at all"), type: DOCX_TYPE });
    expect(garbage.status).toBe(400);
    expect((await view(docxId)).pages).toEqual([]);

    const up = await adm("PUT", `/${docxId}/manuscript`, { body: bytes, type: DOCX_TYPE });
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    expect(up.json.pages.map((p: { number: number; source: string }) => [p.number, p.source])).toEqual([
      [1, "upload"],
      [2, "upload"],
    ]);
    expect(up.json.pages[0].text).toEqual(["The first lantern was lit at dusk."]);
    expect(up.json.step).toBe("approve");
    const kept = await h.stores.files.get("books", docxId, "draft/manuscript.docx");
    expect(kept?.bytes.length).toBe(bytes.length);
    // the upload is private: no anonymous route returns it
    for (const p of [`/api/books/${docxId}/draft/manuscript.docx`, `/api/books/${docxId}/book.json`]) {
      expect((await h.call("GET", p, { who: null })).status, p).toBe(404);
    }

    const stale = await adm("PUT", `/${docxId}/pages/1/approval`, {
      json: { approved: true, textHash: "f".repeat(16) },
    });
    expect(stale.status).toBe(409);
    expect((await adm("POST", `/${docxId}/run`, { json: { stage: "setup" } })).status).toBe(409);
    for (const p of up.json.pages) {
      const r = await adm("PUT", `/${docxId}/pages/${p.number}/approval`, {
        json: { approved: true, textHash: p.textHash },
      });
      expect(r.status).toBe(200);
    }
    const locked = await view(docxId);
    expect(locked).toMatchObject({ locked: true, step: "setup" });
    // an upload after approval replaces the words and clears the approvals
    const again = await adm("PUT", `/${docxId}/manuscript`, { body: makeDocx(["A different page."]), type: DOCX_TYPE });
    expect(again.status).toBe(200);
    expect(again.json.pages).toHaveLength(1);
    expect(again.json.locked).toBe(false);
  });

  it("the uploaded words go on through setup, sheets, pictures, coloring and publish, and readers get exactly those words", async () => {
    const v = await view(docxId);
    expect(v.pages.map((p: { text: string[] }) => p.text)).toEqual([["A different page."]]);
    for (const p of v.pages) {
      const r = await adm("PUT", `/${docxId}/pages/${p.number}/approval`, {
        json: { approved: true, textHash: p.textHash },
      });
      expect(r.status).toBe(200);
    }
    for (const stage of ["setup", "sheets"] as const)
      expect((await runStageOnApi(docxId, { stage })).ok, stage).toBe(true);
    for (const c of (await view(docxId)).cast.filter((x: { main: boolean }) => x.main))
      expect((await adm("PUT", `/${docxId}/cast/${c.id}/approval`, { json: { approved: true } })).status).toBe(200);
    expect((await runStageOnApi(docxId, { stage: "pictures" })).ok).toBe(true);
    for (const p of (await view(docxId)).pages)
      expect(
        (await adm("PUT", `/${docxId}/pages/${p.number}/picture`, { json: { target: "image", accepted: true } }))
          .status,
      ).toBe(200);
    expect((await runStageOnApi(docxId, { stage: "coloring" })).ok).toBe(true);
    const pub = await adm("POST", `/${docxId}/publish`, { json: {} });
    expect(pub.status, JSON.stringify(pub.json)).toBe(200);
    expect(pub.json.version).toBe("1.0.0");

    const live = await h.call("GET", `/api/books/${docxId}/book.json`, { who: null });
    expect(live.status).toBe(200);
    const book = JSON.parse(dec(live.body as Uint8Array));
    expect(book.pages.filter((p: { number: number }) => p.number !== 0).map((p: { text: string[] }) => p.text)).toEqual(
      [["A different page."]],
    );
    const img = await h.call("GET", `/api/books/${docxId}/${book.pages[0].image.file}`, { who: null });
    expect(img.status).toBe(200);
    expect((img.body as Uint8Array).length).toBeGreaterThan(0);
    // the upload itself is still private
    expect((await h.call("GET", `/api/books/${docxId}/draft/manuscript.docx`, { who: null })).status).toBe(404);
  });

  it("the whole .docx book wrote no file into the repository", () => {
    expect(repoFilesHash()).toBe(repoBefore);
  });
});

describe("a spend cap", () => {
  const capId = "capped-walk";
  const cost = estimateImageCost({});

  it("stops the pictures stage, keeps what was drawn, and raising the cap draws only what is missing", async () => {
    const pages = [0, 1, 2, 3, 4, 5].map((n) => {
      const text = n === 0 ? [] : [`Words of page ${n}.`];
      const hash = textHash({ text, questions: undefined });
      return {
        number: n,
        title: `Page ${n}`,
        text,
        references: [],
        source: "admin" as const,
        approved: true,
        approvedHash: hash,
        scene: { prompt: `A lantern on a path, scene ${n}.`, alt: `Lantern ${n}`, cast: [], forText: hash },
        image: null,
        coloring: null,
      };
    });
    await h.stores.books.create(
      bookRecord(capId, {
        step: "pictures",
        pages,
        style: { imageStyle: "Soft watercolor.", coloringStyle: "Clean outline.", promptRules: [] },
        cast: [
          {
            id: "pip",
            description: "A small guide",
            main: false,
            sheet: null,
            sheetApproved: false,
            previousSheet: null,
          },
        ],
        capUsd: Math.round(cost * 2.5 * 100) / 100,
      }),
    );
    const imageCallsBefore = paid.image;
    // which page each paid picture call was for: the scene number is in the prompt of the request
    const drawnFor: number[] = [];
    const spy: BookActivityDeps = {
      ...activityDeps(),
      clients: {
        fetchImpl: async (url: string, init: { body?: string }) => {
          const prompt = String(JSON.parse(String(init.body)).prompt);
          drawnFor.push(Number(/scene (\d+)/.exec(prompt)?.[1]));
          return fetch(url, init as RequestInit);
        },
      },
    } as unknown as BookActivityDeps;
    const first = await runStageOnApi(capId, { stage: "pictures" }, spy);
    expect(first).toMatchObject({ ok: false, status: "stopped: spend cap" });
    const drawn = (await view(capId)).pages.filter((p: { image: unknown }) => p.image);
    expect(drawn.length, "some were drawn before the stop").toBeGreaterThan(0);
    expect(drawn.length, "not all were drawn").toBeLessThan(pages.length);
    // the mock was asked exactly once per finished picture, and the ledger agrees with the mock
    expect(paid.image - imageCallsBefore).toBe(drawn.length);
    const entries = await h.stores.costs.listByOrder(`book-${capId}`);
    expect(entries.filter((e) => e.kind === "image")).toHaveLength(drawn.length);
    const spent = entries.reduce((n, e) => n + e.usd, 0);
    expect(spent).toBeLessThanOrEqual(cost * 2.5 + 1e-9);
    expect((await view(capId)).run).toMatchObject({ state: "stopped", status: "stopped: spend cap" });
    const raise = await adm("PUT", `/${capId}`, { json: { capUsd: 20 } });
    expect(raise.status).toBe(200);
    const callsAtRaise = paid.image;
    const filesBefore = Object.fromEntries(
      drawn.map((p: { number: number; image: { file: string } }) => [p.number, p.image.file]),
    );
    const resumed = await runStageOnApi(capId, { stage: "pictures" }, spy);
    expect(resumed).toMatchObject({ ok: true, status: "done" });
    const all = (await view(capId)).pages;
    expect(all.every((p: { image: unknown }) => p.image)).toBe(true);
    // the pictures finished before the stop are untouched, and the total of paid image calls is one per page
    for (const p of all.filter((x: { number: number }) => filesBefore[x.number]))
      expect(p.image.file, `page ${p.number} kept`).toBe(filesBefore[p.number]);
    expect([...drawnFor].sort(), "each page is drawn exactly once, across both runs").toEqual(
      pages.map((p) => p.number),
    );
    expect(paid.image - imageCallsBefore, "no finished picture is paid for twice").toBe(pages.length);
    expect(paid.image - callsAtRaise, "only the missing pictures are drawn").toBe(pages.length - drawn.length);
    const final = await h.stores.costs.listByOrder(`book-${capId}`);
    expect(final.filter((e) => e.kind === "image")).toHaveLength(pages.length);
  }, 180_000);
});

describe("a book set up by the engine", () => {
  async function seedOnePage(id: string, scene: string, rules?: string[]) {
    // @ts-expect-error plain .mjs script, no type declarations
    const engine = (await import("../../scripts/engine/setup.mjs")) as Record<string, string[]>;
    const text = ["Words of page 1."];
    const hash = textHash({ text, questions: undefined });
    await h.stores.books.create(
      bookRecord(id, {
        step: "pictures",
        pages: [
          {
            number: 1,
            title: "Page 1",
            text,
            references: [],
            source: "admin",
            approved: true,
            approvedHash: hash,
            scene: { prompt: scene, alt: "A lantern", cast: [], forText: hash },
            image: null,
            coloring: null,
          },
        ],
        style: {
          imageStyle: "Soft watercolor.",
          coloringStyle: "Clean outline.",
          promptRules: rules ?? engine.SAFETY_RULES,
        },
        cast: [
          { id: "pip", description: "A guide", main: false, sheet: null, sheetApproved: false, previousSheet: null },
        ],
      }),
    );
  }
  const pageOne = (v: { pages: Array<{ number: number; image: unknown }> }) => v.pages.find((p) => p.number === 1);

  // The engine's own SAFETY_RULES name the words its prompt check refuses; the rules are for the scene writer, so
  // a sentence holding such a word is left out of image prompts and every picture is still drawn.
  it("draws a picture for a page of a book whose rules are the engine's own safety rules", async () => {
    await seedOnePage("safety-walk", "A lantern on a path.");
    await runStageOnApi("safety-walk", { stage: "pictures" });
    const done = await view("safety-walk");
    expect(pageOne(done)?.image).not.toBeNull();
    expect(done.run.refused).toEqual([]);
  });

  it("shows a picture it could not draw in the run view, with the page and a plain reason, and the next run clears it", async () => {
    await seedOnePage("refused-walk", "A soldier is going to attack the village at night.");
    const first = await runStageOnApi("refused-walk", { stage: "pictures" });
    expect(first.ok).toBe(true);
    const shown = await view("refused-walk");
    expect(pageOne(shown)?.image ?? null).toBeNull();
    expect(shown.run.refused).toEqual([
      { stage: "pictures", page: 1, reason: expect.stringMatching(/word the image service refuses \(attack\)/) },
    ]);
    // the admin rewords the scene; the next run draws it and nothing is left over
    const fixed = await adm("PUT", "/refused-walk/pages/1/scene", {
      json: { prompt: "A lantern on a path.", alt: "A lantern", cast: [] },
    });
    expect(fixed.status).toBe(200);
    await runStageOnApi("refused-walk", { stage: "pictures" });
    const after = await view("refused-walk");
    expect(pageOne(after)?.image).not.toBeNull();
    expect(after.run.refused).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The security sweep. The admin route list is read from the code that registers the routes.

function registeredAdminRoutes(): Array<{ method: string; pattern: string }> {
  const src = readFileSync(path.join(REPO, "api", "src", "core", "book-projects.ts"), "utf8");
  const start = src.indexOf("const ROUTES");
  const end = src.indexOf("\n];", start);
  expect(start, "the ROUTES table moved: update this sweep").toBeGreaterThan(-1);
  const block = src.slice(start, end);
  const lines = block.split("\n").filter((l) => /^\s*\[/.test(l));
  const routes = lines.flatMap((l) => {
    const m = /^\s*\["(GET|PUT|POST|DELETE)",\s*"([^"]+)"/.exec(l);
    return m ? [{ method: m[1], pattern: m[2] }] : [];
  });
  // a line of the table the pattern above cannot read must fail loudly, not be skipped
  expect(routes, "every line of the ROUTES table must be readable by this sweep").toHaveLength(lines.length);
  return [{ method: "GET", pattern: "" }, { method: "POST", pattern: "" }, ...routes];
}

const concrete = (pattern: string): string =>
  pattern
    .replace(":id", BOOK)
    .replace(":n", "1")
    .replace(":c", "pip")
    .replace("files/*/*", "files/images/p01-1a2b3c4d.jpg");

describe("security sweep", () => {
  const routes = registeredAdminRoutes();

  it("reads the whole route table of the code (it has the routes of the contract doc)", () => {
    expect(routes.length).toBeGreaterThanOrEqual(20);
    const doc = readFileSync(path.join(REPO, "docs", "family-book", "book-engine.md"), "utf8");
    for (const word of [
      "manuscript",
      "brief",
      "outline",
      "approval",
      "setup",
      "scene",
      "sheet",
      "picture",
      "run",
      "estimate",
      "files",
      "check",
      "publish",
      "restore",
      "from-published",
    ]) {
      expect(doc, word).toContain(word);
      expect(
        routes.some((r) => r.pattern.includes(word)),
        `no registered route for "${word}"`,
      ).toBe(true);
    }
  });

  it("every admin book route answers 401 signed out and 404 to a signed-in non-admin, and changes nothing", async () => {
    const snapshot = async () => JSON.stringify(await h.stores.books.list());
    const before = await snapshot();
    const startedBefore = h.workflow.startedBooks.length;
    const auditsBefore = h.audits.length;
    const seen = new Set<string>();
    for (const { method, pattern } of routes) {
      const p = concrete(pattern);
      const url = `/api/admin/projects${p === "" ? "" : `/${p}`}`;
      const json =
        method === "GET" || method === "DELETE" ? undefined : { stage: "pictures", capUsd: 1, approved: true };
      const out = await h.call(method, url, { who: null, json });
      expect(out.status, `signed out ${method} ${url}`).toBe(401);
      const dana = await h.call(method, url, { ...NOT_ADMIN, json });
      expect(dana.status, `non-admin ${method} ${url}`).toBe(404);
      expect(JSON.stringify(dana.json), `${method} ${url}`).not.toContain(BOOK);
      seen.add(`${method} ${pattern}`);
    }
    expect(seen.size).toBe(routes.length);
    expect(await snapshot()).toBe(before);
    expect(h.workflow.startedBooks).toHaveLength(startedBefore);
    expect(h.audits).toHaveLength(auditsBefore);
  });

  it("a signed-in non-admin cannot open the upload or the draft pictures either, whatever the id", async () => {
    for (const id of ["docx-walk", "no-such-book"]) {
      for (const f of [`/${id}/files/images/p01-1a2b3c4d.jpg`, `/${id}/files/sheets/pip-1a2b3c4d.png`]) {
        const r = await h.call("GET", `/api/admin/projects${f}`, NOT_ADMIN);
        expect(r.status, f).toBe(404);
      }
    }
  });

  it("no draft path is served by any anonymous route", async () => {
    // plant a marker in every draft and master file of a published book, and one never published
    const marker = enc("DRAFT-ONLY-SECRET");
    const planted = [
      "draft/manuscript.docx",
      "draft/manuscript.odt",
      "draft/sheets/pip-1a2b3c4d.png",
      "draft/images/p09-deadbeef.jpg",
      "draft/coloring/p09-deadbeef.png",
      "draft/art/images/p09-deadbeef.png",
      "draft/art/coloring/p09-deadbeef.png",
      "draft/costs.jsonl",
      "draft/redone.json",
      "pool/art/images/p09-deadbeef.png",
      "pool/art/coloring/p09-deadbeef.png",
      "pool/reader-copies.json",
    ];
    for (const id of [BOOK, "never-published"])
      for (const f of planted) await h.stores.files.put("books", id, f, marker, "application/octet-stream");
    const encoded = (s: string) => s.split("/").map(encodeURIComponent).join("%2F");
    const paths: string[] = [];
    for (const id of [BOOK, "never-published", "docx-walk"]) {
      for (const f of planted) {
        paths.push(
          `/api/books/${id}/${f}`,
          `/api/books/${id}/${encoded(f)}`,
          `/api/books/${id}/images/${f}`,
          `/api/books/${id}/v/1.0.0/${f}`,
          `/api/books/${id}/v/1.0.0/../../${f}`,
          `/api/books/${id}/images/../${f}`,
          `/api/books/${id}/images/..%2F${encoded(f)}`,
          `/api/books/${id}/${f}/`,
          `/api/books/${id}/${f}?x=1`,
        );
        // the file names of draft pictures, asked for where the pool pictures are
        const name = f.split("/").pop() as string;
        paths.push(`/api/books/${id}/images/${name}`, `/api/books/${id}/coloring/${name}`);
      }
      paths.push(
        `/api/books/${id}/draft`,
        `/api/books/${id}/draft/`,
        `/api/books/${id}/pool/`,
        `/api/books/${id}/`,
        `/api/books/${id}`,
      );
      paths.push(
        `/api/books/${id}/book.json/..%2Fdraft%2Fmanuscript.docx`,
        `/api/books/${id}/v/`,
        `/api/books/${id}/images/`,
      );
    }
    for (const f of planted) {
      paths.push(`/api/share/tok/book/${f}`, `/api/share/tok/book/${encoded(f)}`, `/api/share/${BOOK}/book/${f}`);
      paths.push(`/api/catalog/${f}`);
    }
    paths.push("/api/catalog?path=draft/manuscript.docx");
    expect(paths.length).toBeGreaterThan(200);
    for (const p of paths) {
      const r = await h.call("GET", p, { who: null });
      const body = typeof r.body === "string" ? r.body : dec(r.body as Uint8Array | null);
      expect(body, p).not.toContain("DRAFT-ONLY-SECRET");
      if (!p.startsWith("/api/catalog")) expect(r.status, p).toBeGreaterThanOrEqual(400);
    }
    // the controls: what is published is still served
    const live = await h.call("GET", `/api/books/${BOOK}/book.json`, { who: null });
    expect(live.status).toBe(200);
    // and a book never published has no book.json
    expect((await h.call("GET", "/api/books/never-published/book.json", { who: null })).status).toBe(404);
    // anonymous writes to the public routes are refused
    for (const m of ["POST", "PUT", "DELETE"]) {
      expect((await h.call(m, `/api/books/${BOOK}/book.json`, { who: null, json: {} })).status, m).toBe(404);
    }
  });
});
