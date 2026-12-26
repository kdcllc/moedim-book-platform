// Support messaging in the hosted API: /api/support/threads (customer) and /api/admin/support (admin), see
// docs/family-book/ux-api.md § Support. Through the core handler over fs stores in a temp dir; synthetic people only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  SUPPORT_BODY_MAX,
  SUPPORT_HOURLY_LIMIT,
  SUPPORT_JSON_BYTES,
  SUPPORT_MAX_ENTRIES,
  SUPPORT_SUBJECT_MAX,
  SUPPORT_THREAD_ID,
} from "../src/core/support.js";
import {
  ConflictError,
  NotFoundError,
  type Stores,
  type SupportEntryRecord,
  type SupportThreadRecord,
} from "../src/ports.js";
import { cleanTempRoots, enc, type Harness, makeHarness, REPO, type Reply } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.com" };
const ADMIN2 = { who: "u-admin2", email: "admin2@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
const NOA = { who: "u-noa", email: "noa@example.com" };
const ANON = { who: null };
const ENV = { OWNER_EMAIL: OWNER.email };
type Who = { who: string | null; email?: string | null };

const TID = /^[0-9a-f]{30}$/;
const MISSING = "0".repeat(30); // well-formed, never made
const HOUR = 60 * 60 * 1000;

async function setup(over: Parameters<typeof makeHarness>[0] = {}) {
  const h = makeHarness({ env: ENV, ...over });
  // a stored admin by email (the owner is admin through OWNER_EMAIL)
  await h.stores.settings.put({
    id: "global",
    userCapUsd: 20,
    orderCapUsd: 20,
    admins: [ADMIN2.email],
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedBy: null,
  });
  return h;
}

const nowIso = (h: Harness) => new Date(h.clock.t).toISOString();
const as = (h: Harness, w: Who, method: string, p: string, json?: unknown) =>
  h.call(method, p, { who: w.who, email: w.email ?? null, ...(json !== undefined ? { json } : {}) });
const open = (
  h: Harness,
  w: Who,
  subject = "Question about my book",
  body = "Hello, the last page looks odd.",
  extra: object = {},
) => as(h, w, "POST", "/api/support/threads", { subject, body, ...extra });
async function newThread(h: Harness, w: Who = DANA, extra: object = {}): Promise<string> {
  const r = await open(h, w, "Question about my book", "Hello, the last page looks odd.", extra);
  if (r.status !== 201) throw new Error(`newThread: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.id as string;
}
const inbox = (h: Harness, status?: string) =>
  h.call("GET", "/api/admin/support", { who: OWNER.who, email: OWNER.email, ...(status ? { query: { status } } : {}) });
const adminGet = (h: Harness, tid: string, w: Who = OWNER) => as(h, w, "GET", `/api/admin/support/${tid}`);
const adminReply = (h: Harness, tid: string, body: string, w: Who = OWNER) =>
  as(h, w, "POST", `/api/admin/support/${tid}/messages`, { body });
const adminNote = (h: Harness, tid: string, body: string, w: Who = OWNER) =>
  as(h, w, "POST", `/api/admin/support/${tid}/notes`, { body });
const adminPut = (h: Harness, tid: string, json: unknown, w: Who = OWNER) =>
  as(h, w, "PUT", `/api/admin/support/${tid}`, json);

let seq = 0;
const entry = (kind: SupportEntryRecord["kind"], at: string, body = "text"): SupportEntryRecord => ({
  id: `e${++seq}`.padEnd(30, "0"),
  at,
  kind,
  authorId: kind === "customer" ? null : OWNER.who,
  authorEmail: kind === "customer" ? null : OWNER.email,
  body,
});
/** Writes a thread straight into the store (for states that are slow or impossible to reach through the routes). */
async function seed(h: Harness, over: Partial<SupportThreadRecord> = {}): Promise<SupportThreadRecord> {
  const at = nowIso(h);
  const id = over.id ?? `${(++seq).toString(16).padStart(30, "a")}`;
  return h.stores.support.create({
    id,
    ownerId: DANA.who,
    ownerEmail: DANA.email,
    subject: "Seeded",
    orderId: null,
    status: "open",
    createdAt: at,
    updatedAt: at,
    entries: [entry("customer", at)],
    customerReadAt: at,
    adminReadAt: null,
    assignee: null,
    ...over,
  });
}
const readRaw = async (h: Harness, tid: string) => (await h.stores.support.get(tid))!;

const CUSTOMER_KEYS = ["createdAt", "id", "messages", "orderId", "status", "subject", "unread", "updatedAt"];
const SUMMARY_KEYS = ["createdAt", "id", "orderId", "status", "subject", "unread", "updatedAt"];

// ------------------------------------------------------------------------------------------------ customer routes

describe("POST /api/support/threads", () => {
  it("makes a thread with the first message and answers 201 with the customer view", async () => {
    const h = await setup();
    const r = await open(h, DANA, "Question about my book", "Hello, the last page looks odd.");
    expect(r.status).toBe(201);
    expect(Object.keys(r.json).sort()).toEqual(CUSTOMER_KEYS);
    expect(r.json.id).toMatch(TID);
    expect(SUPPORT_THREAD_ID.test(r.json.id)).toBe(true);
    expect(r.json).toMatchObject({
      subject: "Question about my book",
      orderId: null,
      status: "open",
      unread: false,
      createdAt: nowIso(h),
      updatedAt: nowIso(h),
    });
    expect(r.json.messages).toHaveLength(1);
    expect(Object.keys(r.json.messages[0]).sort()).toEqual(["at", "body", "from", "id"]);
    expect(r.json.messages[0]).toMatchObject({
      from: "customer",
      body: "Hello, the last page looks odd.",
      at: nowIso(h),
    });
    const stored = await readRaw(h, r.json.id);
    expect(stored).toMatchObject({
      ownerId: DANA.who,
      ownerEmail: DANA.email,
      adminReadAt: null,
      assignee: null,
      status: "open",
    });
  });

  it("is 401 when signed out and stores nothing", async () => {
    const h = await setup();
    const r = await open(h, ANON);
    expect(r.status).toBe(401);
    expect(await h.stores.support.listAll()).toEqual([]);
  });

  it("trims the subject and the body, and counts a CRLF pair as one newline", async () => {
    const h = await setup();
    const r = await open(h, DANA, "  A subject \t", "\n  line one\r\nline two\tend  \n");
    expect(r.status).toBe(201);
    expect(r.json.subject).toBe("A subject");
    expect(r.json.messages[0].body).toBe("line one\nline two\tend");
  });

  it("takes subject and body at exactly the maximum, and rejects one more (400) with nothing stored", async () => {
    const h = await setup();
    expect((await open(h, DANA, "s".repeat(SUPPORT_SUBJECT_MAX), "b".repeat(SUPPORT_BODY_MAX))).status).toBe(201);
    const subject = await open(h, DANA, "s".repeat(SUPPORT_SUBJECT_MAX + 1), "ok");
    expect(subject.status).toBe(400);
    expect(subject.json.error).toBe("subject must be 1 to 120 characters");
    const body = await open(h, DANA, "ok", "b".repeat(SUPPORT_BODY_MAX + 1));
    expect(body.status).toBe(400);
    expect(body.json.error).toBe("body must be 1 to 4000 characters");
    expect(await h.stores.support.listAll()).toHaveLength(1);
  });

  it("measures the limits after the trim: padding does not count, a blank value is empty", async () => {
    const h = await setup();
    expect(
      (await open(h, DANA, ` ${"s".repeat(SUPPORT_SUBJECT_MAX)} `, `  ${"b".repeat(SUPPORT_BODY_MAX)}\n`)).status,
    ).toBe(201);
    expect((await open(h, DANA, "   ", "ok")).status).toBe(400);
    expect((await open(h, DANA, "ok", " \n\t ")).status).toBe(400);
    expect((await open(h, DANA, "", "ok")).status).toBe(400);
  });

  it("rejects values that are not text, and bodies that are not a JSON object (400)", async () => {
    const h = await setup();
    for (const json of [
      { body: "x" },
      { subject: "x" },
      { subject: 5, body: "x" },
      { subject: "x", body: ["x"] },
      { subject: null, body: "x" },
    ]) {
      const r = await as(h, DANA, "POST", "/api/support/threads", json);
      expect(r.status, JSON.stringify(json)).toBe(400);
    }
    expect((await as(h, DANA, "POST", "/api/support/threads", ["x"])).status).toBe(400);
    expect((await as(h, DANA, "POST", "/api/support/threads", "text")).status).toBe(400);
    expect(await h.stores.support.listAll()).toEqual([]);
  });

  it("rejects control characters other than newline and tab (400), in the subject and the body", async () => {
    const h = await setup();
    for (const c of [
      "\u0000",
      "\u0001",
      "\u0007",
      "\u0008",
      "\u000b",
      "\u000c",
      "\u000d",
      "\u001b",
      "\u001f",
      "\u007f",
    ]) {
      const inSubject = await open(h, DANA, `a${c}b`, "ok");
      expect(inSubject.status, `subject U+${c.charCodeAt(0).toString(16)}`).toBe(400);
      expect(inSubject.json.error).toBe("subject has characters that are not allowed");
      const inBody = await open(h, DANA, "ok", `a${c}b`);
      expect(inBody.status, `body U+${c.charCodeAt(0).toString(16)}`).toBe(400);
      expect(inBody.json.error).toBe("body has characters that are not allowed");
    }
    expect((await open(h, DANA, "tab\there", "line\nbreak\tand tab")).status).toBe(201);
    expect(await h.stores.support.listByOwner(DANA.who)).toHaveLength(1);
  });

  it("answers 415 for a body that is not application/json and 400 for JSON that does not parse", async () => {
    const h = await setup();
    const text = await h.call("POST", "/api/support/threads", {
      who: DANA.who,
      body: enc('{"subject":"a","body":"b"}'),
      type: "text/plain",
    });
    expect(text.status).toBe(415);
    const broken = await h.call("POST", "/api/support/threads", {
      who: DANA.who,
      body: enc("{ not json"),
      type: "application/json",
    });
    expect(broken.status).toBe(400);
    expect(await h.stores.support.listAll()).toEqual([]);
  });

  it("takes a JSON body of exactly 16 KB and rejects one byte more (413 'the body is too big')", async () => {
    const h = await setup();
    const make = (total: number) => {
      const base = JSON.stringify({ subject: "s", body: "b", pad: "" });
      return enc(JSON.stringify({ subject: "s", body: "b", pad: "x".repeat(total - base.length) }));
    };
    const exact = make(SUPPORT_JSON_BYTES);
    expect(exact.length).toBe(SUPPORT_JSON_BYTES);
    expect(
      (await h.call("POST", "/api/support/threads", { who: DANA.who, body: exact, type: "application/json" })).status,
    ).toBe(201);
    const over = make(SUPPORT_JSON_BYTES + 1);
    expect(over.length).toBe(SUPPORT_JSON_BYTES + 1);
    const r = await h.call("POST", "/api/support/threads", { who: DANA.who, body: over, type: "application/json" });
    expect(r.status).toBe(413);
    expect(r.json).toEqual({ error: "the body is too big" });
    expect(await h.stores.support.listAll()).toHaveLength(1);
  });

  it("links the person's own order, and answers 404 for another person's, an unknown or a malformed id; 400 when it is not text", async () => {
    const h = await setup();
    const mine = await h.makeOrder(DANA.who);
    const theirs = await h.makeOrder(NOA.who);
    const ok = await open(h, DANA, "About my book", "Hi", { orderId: mine });
    expect(ok.status).toBe(201);
    expect(ok.json.orderId).toBe(mine);
    expect((await open(h, DANA, "A", "B", { orderId: null })).json.orderId).toBeNull();
    const before = (await h.stores.support.listAll()).length;
    for (const orderId of [theirs, "fam-00000000", "../etc", "UPPER", "x".repeat(60), ""]) {
      const r = await open(h, DANA, "A", "B", { orderId });
      expect(r.status, String(orderId)).toBe(404);
      expect(r.json).toEqual({ error: "unknown order" });
    }
    for (const orderId of [5, true, ["x"], { id: mine }]) {
      expect((await open(h, DANA, "A", "B", { orderId })).status, JSON.stringify(orderId)).toBe(400);
    }
    expect(await h.stores.support.listAll()).toHaveLength(before);
  });

  it("writes an audit entry with the thread id, a hashed user and no text", async () => {
    const h = await setup();
    const r = await open(h, DANA, "Secret subject", "Secret body text");
    const a = h.audits.filter((x) => x.action === "support.create");
    expect(a).toEqual([
      {
        at: nowIso(h),
        action: "support.create",
        orderId: null,
        userHash: createHash("sha256").update(DANA.who).digest("hex"),
        threadId: r.json.id,
      },
    ]);
    expect(JSON.stringify(h.audits)).not.toMatch(/Secret|dana@example\.com/);
  });
});

describe("GET /api/support/threads (the list)", () => {
  it("lists only the caller's threads as summaries, newest activity first, ties by id descending", async () => {
    const h = await setup();
    const t0 = h.clock.t;
    await seed(h, { id: "a".repeat(30), updatedAt: new Date(t0 - 3000).toISOString() });
    await seed(h, { id: "b".repeat(30), updatedAt: new Date(t0 - 1000).toISOString() });
    await seed(h, { id: "c".repeat(30), updatedAt: new Date(t0 - 1000).toISOString() });
    await seed(h, { id: "d".repeat(30), updatedAt: new Date(t0 - 2000).toISOString() });
    await seed(h, {
      id: "e".repeat(30),
      ownerId: NOA.who,
      ownerEmail: NOA.email,
      updatedAt: new Date(t0).toISOString(),
    });
    const r = await as(h, DANA, "GET", "/api/support/threads");
    expect(r.status).toBe(200);
    expect(r.json.map((t: any) => t.id)).toEqual(["c".repeat(30), "b".repeat(30), "d".repeat(30), "a".repeat(30)]);
    for (const t of r.json) expect(Object.keys(t).sort()).toEqual(SUMMARY_KEYS);
    expect((await as(h, NOA, "GET", "/api/support/threads")).json.map((t: any) => t.id)).toEqual(["e".repeat(30)]);
  });

  it("is an empty list for a person with no threads, and 401 when signed out", async () => {
    const h = await setup();
    await newThread(h, NOA);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json).toEqual([]);
    expect((await as(h, ANON, "GET", "/api/support/threads")).status).toBe(401);
  });

  it("does not mark anything read: a support reply stays unread in the list until the thread is opened", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 1000;
    await adminReply(h, tid, "We are looking.");
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].unread).toBe(true);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].unread).toBe(true);
    await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].unread).toBe(false);
  });

  it("a method other than GET or POST on the list is 404", async () => {
    const h = await setup();
    expect((await as(h, DANA, "DELETE", "/api/support/threads")).status).toBe(404);
    expect((await as(h, DANA, "GET", "/api/support/nothing")).status).toBe(404);
  });
});

describe("GET /api/support/threads/{tid}", () => {
  it("answers the owner's view", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const r = await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(CUSTOMER_KEYS);
    expect(r.json).toMatchObject({ id: tid, subject: "Question about my book", status: "open", unread: false });
    expect(r.json.messages.map((m: any) => [m.from, m.body])).toEqual([
      ["customer", "Hello, the last page looks odd."],
    ]);
  });

  it("marks the thread read and answers the state after: a support reply is unread:false in the same answer, and stays read", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 60_000;
    await adminReply(h, tid, "Hello from support");
    expect((await readRaw(h, tid)).customerReadAt).toBe("2026-12-01T12:00:00.000Z");
    h.clock.t += 60_000;
    const first = await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    expect(first.json.unread).toBe(false);
    expect(first.json.messages.map((m: any) => m.from)).toEqual(["customer", "support"]);
    expect((await readRaw(h, tid)).customerReadAt).toBe(nowIso(h));
    expect((await as(h, DANA, "GET", `/api/support/threads/${tid}`)).json.unread).toBe(false);
  });

  it("a read does not rewrite a thread that has nothing unread", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    expect((await readRaw(h, tid)).etag).toBe(before.etag);
  });

  it("answers 404 for another person's thread, an unknown id and a malformed id; 401 when signed out", async () => {
    const h = await setup();
    const tid = await newThread(h);
    for (const [w, id] of [
      [NOA, tid],
      [DANA, MISSING],
      [DANA, "SHORT"],
      [DANA, "A".repeat(30)],
      [DANA, "a".repeat(41)],
      [DANA, "../x"],
    ] as Array<[Who, string]>) {
      const r = await as(h, w, "GET", `/api/support/threads/${id}`);
      expect(r.status, id).toBe(404);
      expect(r.json).toEqual({ error: "not found" });
    }
    expect((await as(h, ANON, "GET", `/api/support/threads/${tid}`)).status).toBe(401);
  });

  it("another person's read does not mark the thread read for its owner", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const created = nowIso(h);
    h.clock.t += 1000;
    await adminReply(h, tid, "Reply");
    await as(h, NOA, "GET", `/api/support/threads/${tid}`);
    expect((await readRaw(h, tid)).customerReadAt).toBe(created);
    h.clock.t += 1000;
    await adminReply(h, tid, "Reply two");
    await as(h, NOA, "GET", `/api/support/threads/${tid}`);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].unread).toBe(true);
  });
});

describe("POST /api/support/threads/{tid}/messages", () => {
  it("appends a customer message, answers 201 with the view and bumps updatedAt", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 5000;
    const r = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "  One more thing.  " });
    expect(r.status).toBe(201);
    expect(r.json.messages.map((m: any) => [m.from, m.body])).toEqual([
      ["customer", "Hello, the last page looks odd."],
      ["customer", "One more thing."],
    ]);
    expect(r.json.updatedAt).toBe(nowIso(h));
    expect(r.json.createdAt).not.toBe(r.json.updatedAt);
    expect(h.audits.map((a) => a.action)).toEqual(["support.create", "support.reply"]);
  });

  it("reopens a closed thread", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await as(h, DANA, "POST", `/api/support/threads/${tid}/close`);
    expect((await readRaw(h, tid)).status).toBe("closed");
    const r = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "Still broken" });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("open");
    expect((await readRaw(h, tid)).status).toBe("open");
  });

  it("refreshes the stored account email from the caller", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await as(h, { who: DANA.who, email: "dana2@example.com" }, "POST", `/api/support/threads/${tid}/messages`, {
      body: "new address",
    });
    expect((await readRaw(h, tid)).ownerEmail).toBe("dana2@example.com");
    await as(h, { who: DANA.who, email: null }, "POST", `/api/support/threads/${tid}/messages`, { body: "no address" });
    expect((await readRaw(h, tid)).ownerEmail).toBe("dana2@example.com");
  });

  it("answers 404 for another person's thread, unknown and malformed ids and leaves the thread alone; 401 when signed out", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    for (const [w, id] of [
      [NOA, tid],
      [DANA, MISSING],
      [DANA, "bad"],
    ] as Array<[Who, string]>) {
      expect((await as(h, w, "POST", `/api/support/threads/${id}/messages`, { body: "hi" })).status, id).toBe(404);
    }
    expect((await as(h, ANON, "POST", `/api/support/threads/${tid}/messages`, { body: "hi" })).status).toBe(401);
    expect(await readRaw(h, tid)).toEqual(before);
  });

  it("validates the body (400), the type (415) and the size (413) after the thread check", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const url = `/api/support/threads/${tid}/messages`;
    expect((await as(h, DANA, "POST", url, { body: "" })).status).toBe(400);
    expect((await as(h, DANA, "POST", url, { body: 5 })).status).toBe(400);
    expect((await as(h, DANA, "POST", url, { body: "a\u0000b" })).status).toBe(400);
    expect((await as(h, DANA, "POST", url, { body: "b".repeat(SUPPORT_BODY_MAX + 1) })).status).toBe(400);
    expect((await as(h, DANA, "POST", url, ["x"])).status).toBe(400);
    expect((await h.call("POST", url, { who: DANA.who, body: enc('{"body":"x"}'), type: "text/plain" })).status).toBe(
      415,
    );
    expect(
      (
        await h.call("POST", url, {
          who: DANA.who,
          body: enc(JSON.stringify({ body: "x", pad: "y".repeat(SUPPORT_JSON_BYTES) })),
          type: "application/json",
        })
      ).status,
    ).toBe(413);
    expect((await readRaw(h, tid)).entries).toHaveLength(1);
    expect((await as(h, DANA, "POST", url, { body: "b".repeat(SUPPORT_BODY_MAX) })).status).toBe(201);
  });

  it("error order is thread (404), body (415/413/400), full (409), rate (429)", async () => {
    const h = await setup();
    const url = (id: string) => `/api/support/threads/${id}/messages`;
    // a full thread, and a person at the hourly limit
    const full = await seed(h, {
      id: "f".repeat(30),
      entries: Array.from({ length: SUPPORT_MAX_ENTRIES }, () =>
        entry("customer", new Date(h.clock.t - 2 * HOUR).toISOString()),
      ),
    });
    // thread beats body
    expect((await as(h, NOA, "POST", url(full.id), { body: "" })).status).toBe(404);
    // body beats full
    expect((await as(h, DANA, "POST", url(full.id), { body: "" })).status).toBe(400);
    expect((await h.call("POST", url(full.id), { who: DANA.who, body: enc("{}"), type: "text/plain" })).status).toBe(
      415,
    );
    // full beats rate
    const recent = Array.from({ length: SUPPORT_HOURLY_LIMIT }, () => entry("customer", nowIso(h)));
    await seed(h, { id: "9".repeat(30), entries: recent });
    expect((await as(h, DANA, "POST", url(full.id), { body: "x" })).status).toBe(409);
    // and rate on a thread that is not full
    const roomy = await seed(h, { id: "8".repeat(30) });
    const r = await as(h, DANA, "POST", url(roomy.id), { body: "x" });
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ error: "too many messages; try again later" });
  });

  it("takes the 200th entry and answers 409 'this conversation is full; start a new one' for the 201st", async () => {
    const h = await setup();
    const old = new Date(h.clock.t - 2 * HOUR).toISOString();
    const t = await seed(h, { entries: Array.from({ length: SUPPORT_MAX_ENTRIES - 1 }, () => entry("customer", old)) });
    const url = `/api/support/threads/${t.id}/messages`;
    const ok = await as(h, DANA, "POST", url, { body: "the 200th" });
    expect(ok.status).toBe(201);
    expect((await readRaw(h, t.id)).entries).toHaveLength(SUPPORT_MAX_ENTRIES);
    const no = await as(h, DANA, "POST", url, { body: "the 201st" });
    expect(no.status).toBe(409);
    expect(no.json).toEqual({ error: "this conversation is full; start a new one" });
    expect((await readRaw(h, t.id)).entries).toHaveLength(SUPPORT_MAX_ENTRIES);
  });

  it("counts internal notes in the 200-entry cap", async () => {
    const h = await setup();
    const old = new Date(h.clock.t - 2 * HOUR).toISOString();
    const entries = [
      ...Array.from({ length: 150 }, () => entry("customer", old)),
      ...Array.from({ length: 50 }, () => entry("note", old)),
    ];
    const t = await seed(h, { entries });
    expect((await as(h, DANA, "POST", `/api/support/threads/${t.id}/messages`, { body: "x" })).status).toBe(409);
    expect((await adminNote(h, t.id, "x")).status).toBe(409);
    expect((await adminReply(h, t.id, "x")).status).toBe(409);
  });
});

describe("the hourly limit of 10 customer messages", () => {
  it("allows the 10th message (new threads included) and answers 429 for the 11th, writing nothing", async () => {
    const h = await setup();
    const tid = await newThread(h); // 1
    for (let i = 2; i <= SUPPORT_HOURLY_LIMIT; i++) {
      const r = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: `m${i}` });
      expect(r.status, `message ${i}`).toBe(201);
    }
    const eleventh = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "m11" });
    expect(eleventh.status).toBe(429);
    expect(eleventh.json).toEqual({ error: "too many messages; try again later" });
    const newOne = await open(h, DANA, "Another", "thread");
    expect(newOne.status).toBe(429);
    expect((await readRaw(h, tid)).entries).toHaveLength(SUPPORT_HOURLY_LIMIT);
    expect(await h.stores.support.listByOwner(DANA.who)).toHaveLength(1);
  });

  it("counts across threads, per person: another person is not limited", async () => {
    const h = await setup();
    for (let i = 0; i < SUPPORT_HOURLY_LIMIT; i++) expect((await open(h, DANA, `T${i}`, "x")).status).toBe(201);
    expect((await open(h, DANA, "T", "x")).status).toBe(429);
    expect((await open(h, NOA, "T", "x")).status).toBe(201);
  });

  it("rolls: after an hour the old messages no longer count; a message exactly an hour old does not count", async () => {
    const h = await setup();
    for (let i = 0; i < SUPPORT_HOURLY_LIMIT; i++) await open(h, DANA, `T${i}`, "x");
    expect((await open(h, DANA, "T", "x")).status).toBe(429);
    h.clock.t += HOUR - 1;
    expect((await open(h, DANA, "T", "x")).status).toBe(429); // 1 ms short of the hour: still counted
    h.clock.t += 1;
    expect((await open(h, DANA, "T", "x")).status).toBe(201); // exactly an hour old: not counted
  });

  it("is not used up by support replies, internal notes or other people's messages", async () => {
    const h = await setup();
    const tid = await newThread(h);
    for (let i = 0; i < 12; i++) {
      await adminReply(h, tid, `r${i}`);
      await adminNote(h, tid, `n${i}`);
    }
    for (let i = 0; i < SUPPORT_HOURLY_LIMIT; i++) await open(h, NOA, `N${i}`, "x");
    for (let i = 2; i <= SUPPORT_HOURLY_LIMIT; i++)
      expect((await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: `m${i}` })).status).toBe(201);
    expect((await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "one too many" })).status).toBe(
      429,
    );
  });
});

describe("close and reopen", () => {
  it("close and reopen answer 200 with the view, move updatedAt, and audit once per real change", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 5000;
    const closed = await as(h, DANA, "POST", `/api/support/threads/${tid}/close`);
    expect(closed.status).toBe(200);
    expect(closed.json.status).toBe("closed");
    expect(closed.json.updatedAt).toBe(nowIso(h));
    h.clock.t += 5000;
    const again = await as(h, DANA, "POST", `/api/support/threads/${tid}/close`);
    expect(again.status).toBe(200);
    expect(again.json.updatedAt).toBe(closed.json.updatedAt); // idempotent: nothing changed
    h.clock.t += 5000;
    const reopened = await as(h, DANA, "POST", `/api/support/threads/${tid}/reopen`);
    expect(reopened.json.status).toBe("open");
    expect(reopened.json.updatedAt).toBe(nowIso(h));
    expect((await as(h, DANA, "POST", `/api/support/threads/${tid}/reopen`)).json.updatedAt).toBe(nowIso(h));
    expect(h.audits.map((a) => a.action)).toEqual(["support.create", "support.status", "support.status"]);
    expect(h.audits.every((a) => a.threadId === tid)).toBe(true);
  });

  it("take no body: a text/plain or broken body is ignored", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const r = await h.call("POST", `/api/support/threads/${tid}/close`, {
      who: DANA.who,
      body: enc("{ not json"),
      type: "text/plain",
    });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("closed");
  });

  it("another person's thread answers 404 for close and reopen and stays as it was", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    expect((await as(h, NOA, "POST", `/api/support/threads/${tid}/close`)).status).toBe(404);
    expect((await as(h, NOA, "POST", `/api/support/threads/${tid}/reopen`)).status).toBe(404);
    expect((await as(h, DANA, "POST", `/api/support/threads/${MISSING}/close`)).status).toBe(404);
    expect((await as(h, ANON, "POST", `/api/support/threads/${tid}/close`)).status).toBe(401);
    expect(await readRaw(h, tid)).toEqual(before);
    expect(h.audits.map((a) => a.action)).toEqual(["support.create"]);
  });

  it("an unknown action or method on a thread is 404", async () => {
    const h = await setup();
    const tid = await newThread(h);
    expect((await as(h, DANA, "POST", `/api/support/threads/${tid}/delete`)).status).toBe(404);
    expect((await as(h, DANA, "DELETE", `/api/support/threads/${tid}`)).status).toBe(404);
    expect((await as(h, DANA, "GET", `/api/support/threads/${tid}/close`)).status).toBe(404);
  });
});

describe("internal notes never reach the customer", () => {
  it("no customer route shows a note, its text, its author or kind 'note'; replies are from 'support' with no author", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 1000;
    await adminNote(h, tid, "PRIVATE-NOTE-TEXT customer is cross");
    await adminReply(h, tid, "Public reply text");
    await adminNote(h, tid, "SECOND-PRIVATE-NOTE");
    const seen: Reply[] = [
      await as(h, DANA, "GET", `/api/support/threads/${tid}`),
      await as(h, DANA, "GET", "/api/support/threads"),
      await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "thanks" }),
      await as(h, DANA, "POST", `/api/support/threads/${tid}/close`),
      await as(h, DANA, "POST", `/api/support/threads/${tid}/reopen`),
    ];
    for (const r of seen) {
      expect(r.status).toBe(r.status === 201 ? 201 : 200);
      const raw = JSON.stringify(r.json);
      expect(raw).not.toContain("PRIVATE");
      expect(raw).not.toContain("note");
      expect(raw).not.toContain("authorEmail");
      expect(raw).not.toContain("owner@example.com");
    }
    const view = seen[0]!.json;
    expect(view.messages.map((m: any) => [m.from, m.body])).toEqual([
      ["customer", "Hello, the last page looks odd."],
      ["support", "Public reply text"],
    ]);
    for (const m of view.messages) expect(Object.keys(m).sort()).toEqual(["at", "body", "from", "id"]);
  });

  it("a note changes nothing the customer can see: updatedAt, unread and status stay", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = (await as(h, DANA, "GET", `/api/support/threads/${tid}`)).json;
    h.clock.t += 10_000;
    const r = await adminNote(h, tid, "note");
    expect(r.status).toBe(201);
    const after = (await as(h, DANA, "GET", `/api/support/threads/${tid}`)).json;
    expect(after).toEqual(before);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].updatedAt).toBe(before.updatedAt);
  });
});

// ------------------------------------------------------------------------------------------------ admin routes

const ADMIN_ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/api/admin/support"],
  ["GET", `/api/admin/support/${MISSING}`],
  ["POST", `/api/admin/support/${MISSING}/messages`, { body: "x" }],
  ["POST", `/api/admin/support/${MISSING}/notes`, { body: "x" }],
  ["PUT", `/api/admin/support/${MISSING}`, { status: "closed" }],
];

describe("who may use the admin support routes", () => {
  it("answers 404 to a signed-in person who is not an admin, and changes nothing", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    const routes = [
      ...ADMIN_ROUTES,
      ["GET", `/api/admin/support/${tid}`],
      ["POST", `/api/admin/support/${tid}/messages`, { body: "x" }],
      ["POST", `/api/admin/support/${tid}/notes`, { body: "x" }],
      ["PUT", `/api/admin/support/${tid}`, { status: "closed" }],
    ] as typeof ADMIN_ROUTES;
    for (const [m, p, json] of routes) {
      const r = await as(h, DANA, m, p, json);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.json).toEqual({ error: "not found" });
    }
    expect(await readRaw(h, tid)).toEqual(before);
  });

  it("answers 401 when nobody is signed in", async () => {
    const h = await setup();
    for (const [m, p, json] of ADMIN_ROUTES) {
      const r = await as(h, ANON, m, p, json);
      expect(r.status, `${m} ${p}`).toBe(401);
      expect(r.json).toEqual({ error: "sign in first" });
    }
  });

  it("the owner and a stored admin may use them", async () => {
    const h = await setup();
    await newThread(h);
    expect((await as(h, OWNER, "GET", "/api/admin/support")).status).toBe(200);
    expect((await as(h, ADMIN2, "GET", "/api/admin/support")).status).toBe(200);
  });
});

describe("GET /api/admin/support (the inbox)", () => {
  it("defaults to open threads and takes status=closed and status=all; anything else is 400", async () => {
    const h = await setup();
    const open1 = await newThread(h);
    const shut = await newThread(h);
    await as(h, DANA, "POST", `/api/support/threads/${shut}/close`);
    const ids = async (status?: string) => (await inbox(h, status)).json.map((t: any) => t.id).sort();
    expect(await ids()).toEqual([open1]);
    expect(await ids("open")).toEqual([open1]);
    expect(await ids("closed")).toEqual([shut]);
    expect(await ids("all")).toEqual([open1, shut].sort());
    const bad = await inbox(h, "everything");
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: "status must be open, closed or all" });
  });

  it("carries the customer email, user id, assignee, unread-for-admins flag and the count of messages and replies without notes", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await adminReply(h, tid, "reply");
    await adminNote(h, tid, "note one");
    await adminNote(h, tid, "note two");
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "second" });
    await adminPut(h, tid, { assignee: ADMIN2.email });
    const [t] = (await as(h, OWNER, "GET", "/api/admin/support")).json;
    expect(Object.keys(t).sort()).toEqual(
      [...SUMMARY_KEYS, "assignee", "customerEmail", "messageCount", "userId"].sort(),
    );
    expect(t).toMatchObject({
      id: tid,
      customerEmail: DANA.email,
      userId: DANA.who,
      assignee: ADMIN2.email,
      messageCount: 3,
      unread: true,
    });
  });

  it("a customer with no email is listed with customerEmail null", async () => {
    const h = await setup();
    const tid = await newThread(h, { who: DANA.who });
    expect(
      (await as(h, OWNER, "GET", "/api/admin/support")).json.find((t: any) => t.id === tid).customerEmail,
    ).toBeNull();
  });

  it("lists every person's threads, open first, then newest activity first, ties by id descending", async () => {
    const h = await setup();
    const t0 = h.clock.t;
    const at = (n: number) => new Date(t0 - n * 1000).toISOString();
    await seed(h, { id: "a".repeat(30), updatedAt: at(1), status: "closed" });
    await seed(h, { id: "b".repeat(30), updatedAt: at(5) });
    await seed(h, { id: "c".repeat(30), updatedAt: at(2), ownerId: NOA.who, ownerEmail: NOA.email });
    await seed(h, { id: "d".repeat(30), updatedAt: at(2) });
    await seed(h, { id: "e".repeat(30), updatedAt: at(9), status: "closed" });
    const r = await inbox(h, "all");
    expect(r.json.map((t: any) => t.id)).toEqual(["d", "c", "b", "a", "e"].map((c) => c.repeat(30)));
  });

  it("an internal note, an assignment or a status change by an admin does not move a thread up", async () => {
    const h = await setup();
    const older = await newThread(h);
    h.clock.t += 60_000;
    const newer = await newThread(h, NOA);
    h.clock.t += 60_000;
    await adminNote(h, older, "note");
    await adminPut(h, older, { assignee: OWNER.email });
    await adminPut(h, older, { status: "closed" });
    await adminPut(h, older, { status: "open" });
    expect((await as(h, OWNER, "GET", "/api/admin/support")).json.map((t: any) => t.id)).toEqual([newer, older]);
  });

  it("unread for admins: set by a customer message, cleared by reading, set again by the next message", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const unread = async () => (await as(h, OWNER, "GET", "/api/admin/support")).json[0].unread;
    expect(await unread()).toBe(true);
    h.clock.t += 1000;
    await adminGet(h, tid);
    expect(await unread()).toBe(false);
    h.clock.t += 1000;
    await adminReply(h, tid, "reply");
    expect(await unread()).toBe(false);
    h.clock.t += 1000;
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "again" });
    expect(await unread()).toBe(true);
  });
});

describe("GET /api/admin/support/{tid}", () => {
  it("answers every entry with its kind and author, notes included, and marks the thread read (state after)", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await adminReply(h, tid, "a reply", OWNER);
    await adminNote(h, tid, "a note", ADMIN2);
    const r = await adminGet(h, tid, ADMIN2);
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(
      [...SUMMARY_KEYS, "assignee", "customerEmail", "entries", "messageCount", "pdfUrl", "readerUrl", "userId"].sort(),
    );
    expect(r.json.unread).toBe(false);
    expect(r.json.messageCount).toBe(2);
    expect(r.json.entries.map((e: any) => [e.kind, e.author, e.body])).toEqual([
      ["customer", null, "Hello, the last page looks odd."],
      ["reply", OWNER.email, "a reply"],
      ["note", ADMIN2.email, "a note"],
    ]);
    for (const e of r.json.entries) expect(Object.keys(e).sort()).toEqual(["at", "author", "body", "id", "kind"]);
    expect(r.json).toMatchObject({ customerEmail: DANA.email, userId: DANA.who, readerUrl: null, pdfUrl: null });
    expect((await readRaw(h, tid)).adminReadAt).toBe(nowIso(h));
  });

  it("does not touch the customer's read state", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 1000;
    await adminReply(h, tid, "reply");
    h.clock.t += 1000;
    await adminGet(h, tid);
    expect((await as(h, DANA, "GET", "/api/support/threads")).json[0].unread).toBe(true);
  });

  it("answers 404 for an unknown or malformed id", async () => {
    const h = await setup();
    expect((await adminGet(h, MISSING)).status).toBe(404);
    expect((await adminGet(h, "nope")).status).toBe(404);
    expect((await as(h, OWNER, "GET", "/api/admin/support/NOPE0000000000000000000000")).status).toBe(404);
  });

  it("carries the linked order's readerUrl and pdfUrl while the order exists, and drops them (keeping the order id) after it is deleted", async () => {
    const h = await setup();
    const id = await h.makeOrder(DANA.who);
    await h.stores.files.put("orders", id, "book.json", enc("{}"), "application/json");
    await h.stores.files.put("pdf", id, "book.pdf", enc("%PDF-1.4 fake"), "application/pdf");
    const tid = await newThread(h, DANA, { orderId: id });
    const linked = (await adminGet(h, tid)).json;
    expect(linked).toMatchObject({ orderId: id, readerUrl: `/?order=${id}`, pdfUrl: `/api/orders/${id}/pdf` });
    const del = await as(h, DANA, "DELETE", `/api/orders/${id}`);
    expect([200, 204]).toContain(del.status);
    const gone = (await adminGet(h, tid)).json;
    expect(gone).toMatchObject({ orderId: id, readerUrl: null, pdfUrl: null });
    expect((await as(h, OWNER, "GET", "/api/admin/support")).json[0].orderId).toBe(id);
  });

  it("an order without a stored book has no readerUrl, and no pdfUrl without a pdf", async () => {
    const h = await setup();
    const id = await h.makeOrder(DANA.who);
    const tid = await newThread(h, DANA, { orderId: id });
    expect((await adminGet(h, tid)).json).toMatchObject({ orderId: id, readerUrl: null, pdfUrl: null });
    await h.stores.files.put("orders", id, "book.json", enc("{}"), "application/json");
    expect((await adminGet(h, tid)).json).toMatchObject({ readerUrl: `/?order=${id}`, pdfUrl: null });
  });
});

describe("POST /api/admin/support/{tid}/messages and /notes", () => {
  it("a reply is customer-visible: 201 with the admin view, author is the admin, the customer sees 'support' and an unread reply", async () => {
    const h = await setup();
    const tid = await newThread(h);
    h.clock.t += 5000;
    const r = await adminReply(h, tid, "  We fixed it.  ");
    expect(r.status).toBe(201);
    expect(r.json.entries.at(-1)).toMatchObject({ kind: "reply", author: OWNER.email, body: "We fixed it." });
    expect(r.json.updatedAt).toBe(nowIso(h));
    const mine = (await as(h, DANA, "GET", "/api/support/threads")).json[0];
    expect(mine.unread).toBe(true);
    expect(mine.updatedAt).toBe(nowIso(h));
    const view = (await as(h, DANA, "GET", `/api/support/threads/${tid}`)).json;
    expect(view.messages.at(-1)).toMatchObject({ from: "support", body: "We fixed it." });
    expect(h.audits.map((a) => a.action)).toContain("support.reply");
  });

  it("a reply keeps a closed thread closed", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await as(h, DANA, "POST", `/api/support/threads/${tid}/close`);
    const r = await adminReply(h, tid, "Closing note for you");
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("closed");
    expect((await readRaw(h, tid)).status).toBe("closed");
  });

  it("a note is 201, kind note with the admin as author, and moves neither updatedAt nor status", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    h.clock.t += 5000;
    const r = await adminNote(h, tid, "  call them back ", ADMIN2);
    expect(r.status).toBe(201);
    expect(r.json.entries.at(-1)).toMatchObject({ kind: "note", author: ADMIN2.email, body: "call them back" });
    expect(r.json.updatedAt).toBe(before.updatedAt);
    expect(r.json.status).toBe("open");
    expect(r.json.messageCount).toBe(1);
    expect(h.audits.map((a) => a.action)).toContain("support.note");
  });

  it("validates the body (400/413/415) and 404s an unknown thread before reading the body", async () => {
    const h = await setup();
    const tid = await newThread(h);
    for (const kind of ["messages", "notes"]) {
      const url = `/api/admin/support/${tid}/${kind}`;
      expect((await as(h, OWNER, "POST", url, { body: "" })).status).toBe(400);
      expect((await as(h, OWNER, "POST", url, { body: 3 })).status).toBe(400);
      expect((await as(h, OWNER, "POST", url, { body: "a\u0001b" })).status).toBe(400);
      expect((await as(h, OWNER, "POST", url, { body: "b".repeat(SUPPORT_BODY_MAX + 1) })).status).toBe(400);
      expect(
        (await h.call("POST", url, { who: OWNER.who, email: OWNER.email, body: enc("{}"), type: "text/plain" })).status,
      ).toBe(415);
      expect(
        (
          await h.call("POST", url, {
            who: OWNER.who,
            email: OWNER.email,
            body: enc(JSON.stringify({ body: "x", pad: "y".repeat(SUPPORT_JSON_BYTES) })),
            type: "application/json",
          })
        ).status,
      ).toBe(413);
      expect((await as(h, OWNER, "POST", `/api/admin/support/${MISSING}/${kind}`, { body: "" })).status).toBe(404);
      expect((await as(h, OWNER, "POST", `/api/admin/support/${MISSING}/${kind}`, { body: "fine" })).status).toBe(404);
    }
    expect((await readRaw(h, tid)).entries).toHaveLength(1);
  });

  it("a reply or note to a full thread is 409", async () => {
    const h = await setup();
    const t = await seed(h, {
      entries: Array.from({ length: SUPPORT_MAX_ENTRIES }, () => entry("customer", nowIso(h))),
    });
    for (const kind of ["messages", "notes"]) {
      const r = await as(h, OWNER, "POST", `/api/admin/support/${t.id}/${kind}`, { body: "x" });
      expect(r.status).toBe(409);
      expect(r.json).toEqual({ error: "this conversation is full; start a new one" });
    }
  });
});

describe("PUT /api/admin/support/{tid}", () => {
  it("closes and reopens, answers 200 with the admin view, audits support.status, and leaves the customer's updatedAt alone", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = (await readRaw(h, tid)).updatedAt;
    h.clock.t += 5000;
    const closed = await adminPut(h, tid, { status: "closed" });
    expect(closed.status).toBe(200);
    expect(closed.json).toMatchObject({ status: "closed", updatedAt: before });
    expect(Array.isArray(closed.json.entries)).toBe(true);
    const reopened = await adminPut(h, tid, { status: "open" });
    expect(reopened.json).toMatchObject({ status: "open", updatedAt: before });
    expect(h.audits.filter((a) => a.action === "support.status")).toHaveLength(2);
  });

  it("assigns to the owner or a stored admin (any case, stored lower-case), and clears with null", async () => {
    const h = await setup();
    const tid = await newThread(h);
    expect((await adminPut(h, tid, { assignee: "  ADMIN2@Example.com " })).json.assignee).toBe(ADMIN2.email);
    expect((await readRaw(h, tid)).assignee).toBe(ADMIN2.email);
    expect((await adminPut(h, tid, { assignee: "Owner@Example.com" })).json.assignee).toBe(OWNER.email);
    const cleared = await adminPut(h, tid, { assignee: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json.assignee).toBeNull();
    expect(h.audits.filter((a) => a.action === "support.assign")).toHaveLength(3);
  });

  it("sets status and assignee together", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const r = await adminPut(h, tid, { status: "closed", assignee: ADMIN2.email });
    expect(r.json).toMatchObject({ status: "closed", assignee: ADMIN2.email });
    expect(h.audits.map((a) => a.action)).toEqual(expect.arrayContaining(["support.status", "support.assign"]));
  });

  it("rejects an assignee who is not an admin, is not text, or is empty (400), and an empty or invalid change (400), saving nothing", async () => {
    const h = await setup();
    const tid = await newThread(h);
    const before = await readRaw(h, tid);
    const cases: Array<[unknown, string]> = [
      [{ assignee: "dana@example.com" }, "the assignee must be an admin"],
      [{ assignee: "" }, "the assignee must be an admin"],
      [{ assignee: "   " }, "the assignee must be an admin"],
      [{ assignee: "u-owner" }, "the assignee must be an admin"],
      [{ assignee: 5 }, "assignee must be an email or null"],
      [{ assignee: ["x"] }, "assignee must be an email or null"],
      [{}, "send a status or an assignee"],
      [{ status: "pending" }, "status must be open or closed"],
      [{ status: null }, "status must be open or closed"],
      [{ status: "closed", assignee: "dana@example.com" }, "the assignee must be an admin"],
    ];
    for (const [json, error] of cases) {
      const r = await adminPut(h, tid, json);
      expect(r.status, JSON.stringify(json)).toBe(400);
      expect(r.json.error).toBe(error);
    }
    expect((await as(h, OWNER, "PUT", `/api/admin/support/${tid}`, ["x"])).status).toBe(400);
    expect(await readRaw(h, tid)).toEqual(before);
    expect(h.audits.map((a) => a.action)).toEqual(["support.create"]);
  });

  it("an admin-list userId entry is not an assignable email", async () => {
    const h = await setup();
    await h.stores.settings.put({ ...(await h.stores.settings.get())!, admins: ["u-someone", ADMIN2.email] });
    const tid = await newThread(h);
    expect((await adminPut(h, tid, { assignee: "u-someone" })).status).toBe(400);
    expect((await adminPut(h, tid, { assignee: ADMIN2.email })).status).toBe(200);
  });

  it("a change that changes nothing writes and audits nothing", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await adminPut(h, tid, { status: "closed", assignee: ADMIN2.email });
    const etag = (await readRaw(h, tid)).etag;
    const audits = h.audits.length;
    const r = await adminPut(h, tid, { status: "closed", assignee: ADMIN2.email });
    expect(r.status).toBe(200);
    expect((await readRaw(h, tid)).etag).toBe(etag);
    expect(h.audits).toHaveLength(audits);
  });

  it("an unknown or malformed thread is 404", async () => {
    const h = await setup();
    expect((await adminPut(h, MISSING, { status: "closed" })).status).toBe(404);
    expect((await adminPut(h, "bad", { status: "closed" })).status).toBe(404);
  });
});

describe("audit entries", () => {
  it("every support action carries the thread id, a hashed user, no order and no text, subject or email", async () => {
    const h = await setup();
    const tid = await newThread(h);
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "CUSTOMER-SECRET-TEXT" });
    await adminReply(h, tid, "REPLY-SECRET-TEXT");
    await adminNote(h, tid, "NOTE-SECRET-TEXT");
    await adminPut(h, tid, { status: "closed" });
    await adminPut(h, tid, { assignee: ADMIN2.email });
    await as(h, DANA, "POST", `/api/support/threads/${tid}/reopen`);
    expect(h.audits.map((a) => a.action)).toEqual([
      "support.create",
      "support.reply",
      "support.reply",
      "support.note",
      "support.status",
      "support.assign",
      "support.status",
    ]);
    for (const a of h.audits) {
      expect(a.threadId).toBe(tid);
      expect(a.orderId).toBeNull();
      expect(a.userHash).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(a).sort()).toEqual(["action", "at", "orderId", "threadId", "userHash"]);
    }
    expect(JSON.stringify(h.audits)).not.toMatch(/SECRET|Question about|example\.com|u-dana|u-owner/);
    // reads write no audit
    const n = h.audits.length;
    await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    await adminGet(h, tid);
    await as(h, OWNER, "GET", "/api/admin/support");
    expect(h.audits).toHaveLength(n);
  });
});

// ------------------------------------------------------------------------------------------------ store trouble

/** Wraps the support store: `fault(op, record)` may throw before the real call. */
const faulty =
  (fault: (op: string, t?: SupportThreadRecord) => void) =>
  (s: Stores): Stores => ({
    ...s,
    support: {
      create: async (t) => {
        fault("create", t);
        return s.support.create(t);
      },
      get: async (id) => {
        fault("get");
        return s.support.get(id);
      },
      put: async (t) => {
        fault("put", t);
        return s.support.put(t);
      },
      delete: async (id) => s.support.delete(id),
      listByOwner: async (o) => {
        fault("listByOwner");
        return s.support.listByOwner(o);
      },
      listAll: async () => {
        fault("listAll");
        return s.support.listAll();
      },
    },
  });

describe("a store that fails or changes under a support write", () => {
  it("an escaped ConflictError on create is 409 'the conversation changed at the same time; try again' after 3 tries", async () => {
    let tries = 0;
    const h = await setup({
      wrapStores: faulty((op) => {
        if (op === "create") {
          tries++;
          throw new ConflictError();
        }
      }),
    });
    const r = await open(h, DANA);
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ error: "the conversation changed at the same time; try again" });
    expect(tries).toBe(3);
  });

  it("one id collision on create is retried with a new id and succeeds", async () => {
    let tries = 0;
    const h = await setup({
      wrapStores: faulty((op) => {
        if (op === "create" && tries++ === 0) throw new ConflictError();
      }),
    });
    const r = await open(h, DANA);
    expect(r.status).toBe(201);
    expect(tries).toBe(2);
  });

  it("a stale etag on a message is retried once and succeeds; twice in a row is 409", async () => {
    let fails = 0;
    const h = await setup({
      wrapStores: faulty((op) => {
        if (op === "put" && fails > 0) {
          fails--;
          throw new ConflictError();
        }
      }),
    });
    const tid = await newThread(h);
    fails = 1;
    const ok = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "retry me" });
    expect(ok.status).toBe(201);
    expect(ok.json.messages.at(-1).body).toBe("retry me");
    fails = 2;
    const no = await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "lost" });
    expect(no.status).toBe(409);
    expect(no.json).toEqual({ error: "the conversation changed at the same time; try again" });
    expect((await readRaw(h, tid)).entries.map((e) => e.body)).not.toContain("lost");
  });

  it("a thread that vanishes during a write is 404, never 500", async () => {
    let drop = false;
    const h = await setup({
      wrapStores: faulty((op) => {
        if (op === "put" && drop) throw new NotFoundError();
      }),
    });
    const tid = await newThread(h);
    drop = true;
    expect((await as(h, DANA, "POST", `/api/support/threads/${tid}/close`)).status).toBe(404);
    expect((await adminReply(h, tid, "x")).status).toBe(404);
  });

  it("a lost race while marking read still answers the thread (200)", async () => {
    let race = false;
    const h = await setup({
      wrapStores: faulty((op) => {
        if (op === "put" && race) throw new ConflictError();
      }),
    });
    const tid = await newThread(h);
    await adminReply(h, tid, "reply");
    race = true;
    const r = await as(h, DANA, "GET", `/api/support/threads/${tid}`);
    expect(r.status).toBe(200);
    expect(r.json.messages).toHaveLength(2);
    const a = await adminGet(h, tid);
    expect(a.status).toBe(200);
  });

  it("an unexpected store error is a plain 500 and onError never gets message text, subject or address", async () => {
    let boom = false;
    const text = "PRIVATE-CUSTOMER-TEXT";
    const h = await setup({
      wrapStores: faulty((op, t) => {
        if (!boom) return;
        const leaked = t ? JSON.stringify(t.entries) : text;
        throw Object.assign(new Error(`store failed for ${leaked} ${text} dana@example.com`), { name: "StoreBoom" });
      }),
    });
    const tid = await newThread(h);
    boom = true;
    const attempts: Reply[] = [
      await open(h, DANA, "Subject PRIVATE-CUSTOMER-TEXT", text),
      await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: text }),
      await as(h, DANA, "GET", `/api/support/threads/${tid}`),
      await as(h, DANA, "GET", "/api/support/threads"),
      await adminReply(h, tid, text),
      await adminNote(h, tid, text),
      await adminPut(h, tid, { status: "closed" }),
      await adminGet(h, tid),
      await as(h, OWNER, "GET", "/api/admin/support"),
    ];
    for (const r of attempts) {
      expect(r.status).toBe(500);
      expect(r.json).toEqual({ error: "something went wrong" });
    }
    expect(h.errors.length).toBeGreaterThanOrEqual(attempts.length);
    for (const e of h.errors) {
      const dump = `${(e as Error).name} ${(e as Error).message} ${(e as Error).stack ?? ""} ${JSON.stringify(e)}`;
      expect(dump).not.toContain("PRIVATE-CUSTOMER-TEXT");
      expect(dump).not.toContain("dana@example.com");
      expect((e as Error).message).toBe("support route failed");
    }
  });

  it("an error in a non-support route is still reported with its own cause (only support routes are scrubbed)", async () => {
    const h = await setup({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          create: async () => {
            throw new Error("orders store down");
          },
        },
      }),
    });
    const r = await as(h, DANA, "POST", "/api/orders", { consent: true, adult: true });
    expect(r.status).toBe(500);
    expect(h.errors.map((e) => (e as Error).message)).toContain("orders store down");
  });
});

// ------------------------------------------------------------------------------------------------ parity

describe("the duplicated constants match the wizard contract", () => {
  const types = readFileSync(path.join(REPO, "src", "create", "api-types.ts"), "utf8");
  const constant = (name: string) => {
    const m = new RegExp(`export const ${name} = ([^;]+);`).exec(types);
    expect(m, `${name} not found in src/create/api-types.ts`).not.toBeNull();
    return m![1]!;
  };

  it("SUPPORT_SUBJECT_MAX, SUPPORT_BODY_MAX and SUPPORT_THREAD_ID equal api-types.ts", () => {
    expect(String(SUPPORT_SUBJECT_MAX)).toBe(constant("SUPPORT_SUBJECT_MAX"));
    expect(String(SUPPORT_BODY_MAX)).toBe(constant("SUPPORT_BODY_MAX"));
    expect(String(SUPPORT_THREAD_ID)).toBe(constant("SUPPORT_THREAD_ID"));
  });

  it("the fs adapter's THREAD_ID is the same pattern", () => {
    const fs = readFileSync(path.join(REPO, "api", "src", "adapters", "fs.ts"), "utf8");
    const m = /const THREAD_ID = (\/[^;]+\/);/.exec(fs);
    expect(m, "THREAD_ID not found in api/src/adapters/fs.ts").not.toBeNull();
    expect(m![1]).toBe(constant("SUPPORT_THREAD_ID"));
  });

  it("the core module's own copy of the pattern (api/src/core/support.ts) is the same source text", () => {
    const core = readFileSync(path.join(REPO, "api", "src", "core", "support.ts"), "utf8");
    expect(/export const SUPPORT_THREAD_ID = (\/[^;]+\/);/.exec(core)![1]).toBe(constant("SUPPORT_THREAD_ID"));
    expect(/export const SUPPORT_SUBJECT_MAX = (\d+);/.exec(core)![1]).toBe(constant("SUPPORT_SUBJECT_MAX"));
    expect(/export const SUPPORT_BODY_MAX = (\d+);/.exec(core)![1]).toBe(constant("SUPPORT_BODY_MAX"));
  });
});
