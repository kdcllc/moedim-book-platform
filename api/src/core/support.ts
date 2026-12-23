// Support messaging: the /api/support/threads routes (customer) and the /api/admin/support routes (admin) of
// docs/family-book/ux-api.md § Support. handler.ts and admin.ts call in after their sign-in and admin checks.
// Message text is never logged, audited, emailed or put in an error.
import { randomBytes } from "node:crypto";
import type {
  AdminSupportEntry,
  AdminSupportThreadSummary,
  AdminSupportThreadView,
  SupportStatus,
  SupportThreadSummary,
  SupportThreadView,
} from "../../../src/create/api-types.js";
import type { EmailMessage, EmailSender } from "../email/ports.js";
import { buildAdminNotice, buildCustomerNotice, HANUKKAH_TITLE, siteUrlOf } from "../email/support.js";
import {
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  NotFoundError,
  type Principal,
  type Stores,
  type SupportThreadRecord,
} from "../ports.js";
import { HttpError, isObject, jsonResponse } from "./http.js";
import type { EffectiveSettings } from "./limits.js";
import { readerUrlOf } from "./order-view.js";

// Duplicates of SUPPORT_SUBJECT_MAX, SUPPORT_BODY_MAX and SUPPORT_THREAD_ID in src/create/api-types.ts: the API
// build cannot import runtime values from src/create (a parity test checks them).
export const SUPPORT_SUBJECT_MAX = 120;
export const SUPPORT_BODY_MAX = 4000;
export const SUPPORT_THREAD_ID = /^[a-z0-9]{20,40}$/;

export const SUPPORT_MAX_ENTRIES = 200;
export const SUPPORT_HOURLY_LIMIT = 10;
export const SUPPORT_JSON_BYTES = 16 * 1024;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface SupportContext {
  stores: Stores;
  env: Record<string, string | undefined>;
  iso: () => string;
  now: () => number;
  userHash: (userId: string) => string;
  /** Parses the JSON body; the second argument is the byte limit. */
  jsonBody: (req: CoreRequest, maxBytes?: number) => unknown;
  email?: EmailSender;
  reportError: (e: unknown) => void;
  /** Database settings (the admin list) with the env fallback. */
  settingsNow: () => Promise<EffectiveSettings>;
}

const newId = () => randomBytes(15).toString("hex"); // 30 lower-case hex characters
const byNewest = (a: SupportThreadRecord, b: SupportThreadRecord) =>
  a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

/** Trimmed text of 1..max characters; control characters other than newline and tab are rejected (CRLF counts as newline). */
function cleanText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new HttpError(400, `${label} must be text`);
  const v = value.replace(/\r\n/g, "\n").trim();
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v))
    throw new HttpError(400, `${label} has characters that are not allowed`);
  if (v.length < 1 || v.length > max) throw new HttpError(400, `${label} must be 1 to ${max} characters`);
  return v;
}

const bodyObject = (ctx: SupportContext, req: CoreRequest): Record<string, any> => {
  const body = ctx.jsonBody(req, SUPPORT_JSON_BYTES);
  if (!isObject(body)) throw new HttpError(400, "the body must be a JSON object");
  return body;
};

// ------------------------------------------------------------ views

const customerUnread = (t: SupportThreadRecord): boolean =>
  t.entries.some((e) => e.kind === "reply" && (t.customerReadAt === null || e.at > t.customerReadAt));
const adminUnread = (t: SupportThreadRecord): boolean =>
  t.entries.some((e) => e.kind === "customer" && (t.adminReadAt === null || e.at > t.adminReadAt));

const customerSummary = (t: SupportThreadRecord): SupportThreadSummary => ({
  id: t.id,
  subject: t.subject,
  orderId: t.orderId,
  status: t.status,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  unread: customerUnread(t),
});

const customerView = (t: SupportThreadRecord): SupportThreadView => ({
  ...customerSummary(t),
  messages: t.entries
    .filter((e) => e.kind !== "note")
    .map((e) => ({
      id: e.id,
      at: e.at,
      from: e.kind === "reply" ? ("support" as const) : ("customer" as const),
      body: e.body,
    })),
});

const adminSummary = (t: SupportThreadRecord): AdminSupportThreadSummary => ({
  ...customerSummary(t),
  unread: adminUnread(t),
  customerEmail: t.ownerEmail,
  userId: t.ownerId,
  assignee: t.assignee,
  messageCount: t.entries.filter((e) => e.kind !== "note").length,
});

async function adminView(ctx: SupportContext, t: SupportThreadRecord): Promise<AdminSupportThreadView> {
  const { stores } = ctx;
  let readerUrl: string | null = null;
  let pdfUrl: string | null = null;
  if (t.orderId && ORDER_ID.test(t.orderId) && (await stores.orders.get(t.orderId))) {
    readerUrl = await readerUrlOf(stores.files, t.orderId);
    const pdf = (await stores.files.list("pdf", t.orderId)).some((f) => f.path === "book.pdf");
    pdfUrl = pdf ? `/api/orders/${t.orderId}/pdf` : null;
  }
  const entries: AdminSupportEntry[] = t.entries.map((e) => ({
    id: e.id,
    at: e.at,
    kind: e.kind,
    author: e.kind === "customer" ? null : e.authorEmail,
    body: e.body,
  }));
  return { ...adminSummary(t), entries, readerUrl, pdfUrl };
}

// ------------------------------------------------------------ store helpers

/** Read-modify-write with one retry on a stale etag, then 409. `fn` may throw an HttpError; return false to skip the write. */
async function change(
  ctx: SupportContext,
  tid: string,
  allowed: (t: SupportThreadRecord) => boolean,
  fn: (t: SupportThreadRecord) => boolean | void,
): Promise<{ thread: SupportThreadRecord; wrote: boolean }> {
  for (let attempt = 0; ; attempt++) {
    const cur = await ctx.stores.support.get(tid);
    if (!cur || !allowed(cur)) throw new HttpError(404, "not found");
    if (fn(cur) === false) return { thread: cur, wrote: false };
    try {
      return { thread: await ctx.stores.support.put(cur), wrote: true };
    } catch (e) {
      if (e instanceof NotFoundError) throw new HttpError(404, "not found");
      if (!(e instanceof ConflictError)) throw e;
      if (attempt >= 1) throw new HttpError(409, "the conversation changed at the same time; try again");
    }
  }
}

const audit = (ctx: SupportContext, action: string, who: Principal, threadId: string) =>
  ctx.stores.audit.add({ at: ctx.iso(), action, orderId: null, userHash: ctx.userHash(who.userId), threadId });

/** Best-effort sends; a failure is reported with a fixed message (no address, no text). */
async function notify(ctx: SupportContext, messages: EmailMessage[]): Promise<void> {
  if (!ctx.email || messages.length === 0) return;
  for (const m of messages) {
    try {
      await ctx.email.send(m);
    } catch {
      ctx.reportError(new Error("support email failed"));
    }
  }
}

/** OWNER_EMAIL and the stored admin emails (each only when it holds "@"), without duplicates. */
async function adminAddresses(ctx: SupportContext): Promise<string[]> {
  const out: string[] = [];
  let stored: string[] = [];
  try {
    stored = (await ctx.settingsNow()).admins;
  } catch (e) {
    ctx.reportError(e);
  }
  for (const a of [(ctx.env.OWNER_EMAIL ?? "").trim(), ...stored]) {
    if (a.includes("@") && !out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a);
  }
  return out;
}

/**
 * The title of the book the thread's order personalizes: Hanukkah's fixed title for a Hanukkah order, the catalog title
 * for another book, Hanukkah's when the thread has no order, null (neutral wording in the notice) when the title cannot be read.
 */
async function bookTitleOf(ctx: SupportContext, t: SupportThreadRecord): Promise<string | null> {
  try {
    if (!t.orderId || !ORDER_ID.test(t.orderId)) return HANUKKAH_TITLE; // no order: the wording it always had
    const order = await ctx.stores.orders.get(t.orderId);
    if (!order) return null;
    const base = order.baseBook ?? "hanukkah";
    if (base === "hanukkah") return HANUKKAH_TITLE;
    return (await ctx.stores.catalog.get(base))?.title?.trim() || null;
  } catch {
    return null;
  }
}

async function noticeAdmins(ctx: SupportContext, t: SupportThreadRecord): Promise<void> {
  if (!ctx.email) return;
  const site = siteUrlOf(ctx.env);
  const title = await bookTitleOf(ctx, t);
  await notify(
    ctx,
    (await adminAddresses(ctx)).map((to) => buildAdminNotice(to, t.id, site, title)),
  );
}

async function noticeCustomer(ctx: SupportContext, t: SupportThreadRecord): Promise<void> {
  if (!ctx.email || !t.ownerEmail || !t.ownerEmail.includes("@")) return;
  await notify(ctx, [buildCustomerNotice(t.ownerEmail, t.id, siteUrlOf(ctx.env), await bookTitleOf(ctx, t))]);
}

/** 429 when the person already wrote SUPPORT_HOURLY_LIMIT customer messages in the last hour (from their own threads). */
async function checkRate(ctx: SupportContext, ownerId: string): Promise<void> {
  const since = ctx.now() - 60 * 60 * 1000;
  let n = 0;
  for (const t of await ctx.stores.support.listByOwner(ownerId)) {
    for (const e of t.entries) if (e.kind === "customer" && Date.parse(e.at) > since) n++;
  }
  if (n >= SUPPORT_HOURLY_LIMIT) throw new HttpError(429, "too many messages; try again later");
}

const full = () => new HttpError(409, "this conversation is full; start a new one");

// ------------------------------------------------------------ customer routes

/** `rest` is the path after "/api/support" (so ["threads", ...]). */
export async function handleSupport(
  ctx: SupportContext,
  req: CoreRequest,
  who: Principal,
  rest: string[],
): Promise<CoreResponse> {
  const method = req.method.toUpperCase();
  const { stores } = ctx;
  if (rest[0] !== "threads") throw new HttpError(404, "not found");
  const own = (t: SupportThreadRecord) => t.ownerId === who.userId;

  if (rest.length === 1) {
    if (method === "GET") {
      const list = (await stores.support.listByOwner(who.userId)).sort(byNewest);
      return jsonResponse(200, list.map(customerSummary));
    }
    if (method === "POST") {
      const body = bodyObject(ctx, req);
      const subject = cleanText(body.subject, "subject", SUPPORT_SUBJECT_MAX);
      const text = cleanText(body.body, "body", SUPPORT_BODY_MAX);
      let orderId: string | null = null;
      if (body.orderId !== undefined && body.orderId !== null) {
        if (typeof body.orderId !== "string") throw new HttpError(400, "orderId must be text");
        const o = ORDER_ID.test(body.orderId) ? await stores.orders.get(body.orderId) : null;
        if (!o || o.ownerId !== who.userId) throw new HttpError(404, "unknown order");
        orderId = body.orderId;
      }
      await checkRate(ctx, who.userId);
      const at = ctx.iso();
      for (let tries = 0; ; tries++) {
        const rec: SupportThreadRecord = {
          id: newId(),
          ownerId: who.userId,
          ownerEmail: who.email,
          subject,
          orderId,
          status: "open",
          createdAt: at,
          updatedAt: at,
          entries: [{ id: newId(), at, kind: "customer", authorId: null, authorEmail: null, body: text }],
          customerReadAt: at,
          adminReadAt: null,
          assignee: null,
        };
        try {
          const saved = await stores.support.create(rec);
          await audit(ctx, "support.create", who, saved.id);
          await noticeAdmins(ctx, saved);
          return jsonResponse(201, customerView(saved));
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          if (tries >= 2) throw new HttpError(409, "the conversation changed at the same time; try again");
        }
      }
    }
    throw new HttpError(404, "not found");
  }

  const tid = rest[1];
  if (!SUPPORT_THREAD_ID.test(tid)) throw new HttpError(404, "not found");

  if (rest.length === 2 && method === "GET") {
    const t = await stores.support.get(tid);
    if (!t || !own(t)) throw new HttpError(404, "not found");
    if (!customerUnread(t)) return jsonResponse(200, customerView(t));
    t.customerReadAt = ctx.iso();
    let shown = t;
    try {
      shown = await stores.support.put(t);
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e; // a lost race: still answer with the read state
    }
    return jsonResponse(200, customerView(shown));
  }

  if (rest.length === 3 && method === "POST") {
    if (rest[2] === "messages") {
      // order as in the local API: thread (404), body (415/413/400), full (409), rate limit (429)
      const cur = await stores.support.get(tid);
      if (!cur || !own(cur)) throw new HttpError(404, "not found");
      const text = cleanText(bodyObject(ctx, req).body, "body", SUPPORT_BODY_MAX);
      if (cur.entries.length >= SUPPORT_MAX_ENTRIES) throw full();
      await checkRate(ctx, who.userId);
      const { thread } = await change(ctx, tid, own, (t) => {
        if (t.entries.length >= SUPPORT_MAX_ENTRIES) throw full();
        const at = ctx.iso();
        t.entries.push({ id: newId(), at, kind: "customer", authorId: null, authorEmail: null, body: text });
        t.status = "open";
        t.updatedAt = at;
        if (who.email) t.ownerEmail = who.email;
      });
      await audit(ctx, "support.reply", who, tid);
      await noticeAdmins(ctx, thread);
      return jsonResponse(201, customerView(thread));
    }
    if (rest[2] === "close" || rest[2] === "reopen") {
      const status: SupportStatus = rest[2] === "close" ? "closed" : "open";
      const { thread, wrote } = await change(ctx, tid, own, (t) => {
        if (t.status === status) return false;
        t.status = status;
        t.updatedAt = ctx.iso();
      });
      if (wrote) await audit(ctx, "support.status", who, tid);
      return jsonResponse(200, customerView(thread));
    }
  }
  throw new HttpError(404, "not found");
}

// ------------------------------------------------------------ admin routes

/** `rest` is the path after "/api/admin/support"; the caller has checked that the person is an admin. */
export async function handleAdminSupport(
  ctx: SupportContext,
  req: CoreRequest,
  who: Principal,
  rest: string[],
  settings: Pick<EffectiveSettings, "admins">,
): Promise<CoreResponse> {
  const method = req.method.toUpperCase();
  const { stores } = ctx;
  const any = () => true;

  if (rest.length === 0) {
    if (method !== "GET") throw new HttpError(404, "not found");
    const status = req.query.status ?? "open";
    if (status !== "open" && status !== "closed" && status !== "all")
      throw new HttpError(400, "status must be open, closed or all");
    const list = (await stores.support.listAll()).filter((t) => status === "all" || t.status === status).sort(byNewest);
    list.sort((a, b) => Number(b.status === "open") - Number(a.status === "open")); // stable: open first, then newest
    return jsonResponse(200, list.map(adminSummary));
  }

  const tid = rest[0];
  if (!SUPPORT_THREAD_ID.test(tid)) throw new HttpError(404, "not found");

  if (rest.length === 1 && method === "GET") {
    const t = await stores.support.get(tid);
    if (!t) throw new HttpError(404, "not found");
    if (!adminUnread(t)) return jsonResponse(200, await adminView(ctx, t));
    t.adminReadAt = ctx.iso();
    let shown = t;
    try {
      shown = await stores.support.put(t);
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
    }
    return jsonResponse(200, await adminView(ctx, shown));
  }

  if (rest.length === 2 && method === "POST" && (rest[1] === "messages" || rest[1] === "notes")) {
    const reply = rest[1] === "messages";
    if (!(await stores.support.get(tid))) throw new HttpError(404, "not found"); // thread first, then the body
    const text = cleanText(bodyObject(ctx, req).body, "body", SUPPORT_BODY_MAX);
    const { thread } = await change(ctx, tid, any, (t) => {
      if (t.entries.length >= SUPPORT_MAX_ENTRIES) throw full();
      const at = ctx.iso();
      t.entries.push({
        id: newId(),
        at,
        kind: reply ? "reply" : "note",
        authorId: who.userId,
        authorEmail: who.email,
        body: text,
      });
      // only a reply is customer-visible; it keeps a closed thread closed
      if (reply) t.updatedAt = at;
    });
    await audit(ctx, reply ? "support.reply" : "support.note", who, tid);
    if (reply) await noticeCustomer(ctx, thread);
    return jsonResponse(201, await adminView(ctx, thread));
  }

  if (rest.length === 1 && method === "PUT") {
    const body = bodyObject(ctx, req);
    const hasStatus = body.status !== undefined;
    const hasAssignee = body.assignee !== undefined;
    if (!hasStatus && !hasAssignee) throw new HttpError(400, "send a status or an assignee");
    if (hasStatus && body.status !== "open" && body.status !== "closed")
      throw new HttpError(400, "status must be open or closed");
    let assignee: string | null = null;
    if (hasAssignee && body.assignee !== null) {
      if (typeof body.assignee !== "string") throw new HttpError(400, "assignee must be an email or null");
      assignee = body.assignee.trim().toLowerCase();
      const owner = (ctx.env.OWNER_EMAIL ?? "").trim().toLowerCase();
      const known =
        (owner && assignee === owner) || settings.admins.some((a) => a.includes("@") && a.toLowerCase() === assignee);
      if (!assignee || !known) throw new HttpError(400, "the assignee must be an admin");
    }
    let statusChanged = false;
    let assigneeChanged = false;
    const { thread } = await change(ctx, tid, any, (t) => {
      statusChanged = hasStatus && t.status !== body.status;
      assigneeChanged = hasAssignee && t.assignee !== assignee;
      if (!statusChanged && !assigneeChanged) return false;
      if (statusChanged) t.status = body.status as SupportStatus;
      if (assigneeChanged) t.assignee = assignee; // neither change touches the customer-visible updatedAt
    });
    if (statusChanged) await audit(ctx, "support.status", who, tid);
    if (assigneeChanged) await audit(ctx, "support.assign", who, tid);
    return jsonResponse(200, await adminView(ctx, thread));
  }

  throw new HttpError(404, "not found");
}
