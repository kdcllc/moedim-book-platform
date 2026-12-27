// The /api/admin/* routes of docs/family-book/ux-api.md § Admin API. The handler checks the admin first; every route here is admin-only.
import type {
  AdminAdmins,
  AdminBook,
  AdminCost,
  AdminMe,
  AdminOrder,
  AdminPerson,
  AdminSettings,
} from "../../../src/create/api-types.js";
import { normalizeEmail } from "../auth/routes.js";
import {
  type AccountRecord,
  ConflictError,
  type CoreRequest,
  type CoreResponse,
  NotFoundError,
  type OrderRecord,
  type Principal,
  type SettingsRecord,
} from "../ports.js";
import { eraseAccount } from "./account-erase.js";
import { MAX_ADMIN_CAP_USD, type ProjectContext } from "./book-project-run.js";
import { handleAdminProjects } from "./book-projects.js";
import { emptyResponse, HttpError, isObject, jsonResponse } from "./http.js";
import { type EffectiveSettings, envUserCap, isAdmin, isOwner, personCap } from "./limits.js";
import { envCap, readerUrlOf } from "./order-view.js";
import { handleAdminSupport, type SupportContext } from "./support.js";
import { handleAdminWaitlist } from "./waitlist.js";

export { MAX_ADMIN_CAP_USD };

const MAX_ADMINS = 50;
const MAX_ADMIN_ENTRY = 200;
/** Orders read at the same time by GET /api/admin/orders. */
const ORDERS_AT_ONCE = 8;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The cost entries of a book project are kept under `book-<id>` (up to 45 characters). */
const BOOK_COST_ID = /^book-[a-z0-9][a-z0-9-]{0,39}$/;

export interface AdminContext extends ProjectContext {
  /** The support routes' context (email sender, rate clock, error reporter). */
  support: SupportContext;
  /** Settles a run whose workflow has ended (the handler's order refresh). */
  refresh: (o: OrderRecord) => Promise<OrderRecord>;
  /** The owner delete's own removal: 409 while a run is going, then the files and the record. */
  removeOrder: (o: OrderRecord) => Promise<void>;
}

const validCap = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_ADMIN_CAP_USD;
const capProblem = `must be a number above 0 and at most ${MAX_ADMIN_CAP_USD}`;

export async function handleAdmin(
  ctx: AdminContext,
  req: CoreRequest,
  who: Principal,
  rest: string[],
): Promise<CoreResponse> {
  const { stores, env } = ctx;
  const method = req.method.toUpperCase();
  const settings = await ctx.settingsNow();
  const key = rest[0];

  const personOf = async (a: AccountRecord): Promise<AdminPerson> => ({
    userId: a.id,
    email: a.email,
    firstSeen: a.firstSeen,
    lastSeen: a.lastSeen,
    books: a.orderIds.length,
    spentUsd: await stores.costs.sumByOrders(a.orderIds),
    capUsd: personCap(a, settings),
    capOverrideUsd: a.capOverrideUsd,
    admin: isAdmin({ userId: a.id, email: a.email }, settings, env),
    owner: isOwner({ userId: a.id, email: a.email }, env),
    name: a.profile?.name || null,
    heardFrom: a.profile?.heardFrom ?? null,
    place: a.profile?.place ?? null,
    updatesOptIn: a.profile?.updatesOptIn ?? false,
  });

  /** One book row (live or deleted) of an order id; `baseBook` is the order's own, undefined when it is gone. */
  async function bookOf(id: string): Promise<{ book: AdminBook; baseBook: string | undefined }> {
    const o = await stores.orders.get(id);
    const spentUsd = await stores.costs.sumByOrders([id]);
    if (!o) {
      return {
        baseBook: undefined,
        book: {
          orderId: id,
          createdAt: "",
          updatedAt: "",
          step: "",
          runState: "deleted",
          runStatus: null,
          spentUsd,
          capUsd: 0,
          pdfUrl: null,
          readerUrl: null,
          deleted: true,
        },
      };
    }
    const pdf = (await stores.files.list("pdf", id)).some((f) => f.path === "book.pdf");
    return {
      baseBook: o.baseBook,
      book: {
        orderId: id,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        step: o.step,
        runState: o.run.state,
        runStatus: o.run.status,
        spentUsd,
        capUsd: Number(o.run.capUsd) > 0 ? Number(o.run.capUsd) : settings.orderCapUsd,
        pdfUrl: pdf ? `/api/orders/${id}/pdf` : null,
        readerUrl: await readerUrlOf(stores.files, id),
        deleted: false,
      },
    };
  }

  /** Read-modify-write of the settings record with one retry on a stale etag, then 409. */
  async function changeSettings(fn: (rec: SettingsRecord) => void): Promise<SettingsRecord> {
    for (let attempt = 0; ; attempt++) {
      const cur = await stores.settings.get();
      const rec: SettingsRecord = cur ?? {
        id: "global",
        userCapUsd: envUserCap(env),
        orderCapUsd: envCap(env),
        admins: [],
        updatedAt: ctx.iso(),
        updatedBy: null,
      };
      fn(rec);
      rec.updatedAt = ctx.iso();
      rec.updatedBy = ctx.userHash(who.userId);
      try {
        return await stores.settings.put(rec);
      } catch (e) {
        if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
        if (attempt >= 1) throw new HttpError(409, "the settings changed at the same time; try again");
      }
    }
  }

  const settingsView = (s: EffectiveSettings): AdminSettings => ({
    userCapUsd: s.userCapUsd,
    orderCapUsd: s.orderCapUsd,
    updatedAt: s.updatedAt,
    source: s.source,
  });

  // /api/admin/support...
  if (key === "waitlist") return handleAdminWaitlist(ctx, req, who, rest.slice(1));
  if (key === "support") return handleAdminSupport(ctx.support, req, who, rest.slice(1), settings);

  // /api/admin/projects...: a segment that holds a slash (an encoded %2F) never reaches the project router.
  if (key === "projects") {
    const parts = rest.slice(1);
    if (parts.some((p) => p.includes("/"))) throw new HttpError(404, "not found");
    return handleAdminProjects({ ...ctx, actorHash: ctx.userHash(who.userId) }, req, parts.join("/"));
  }

  // /api/admin/catalog...
  if (key === "catalog")
    return ctx.catalog.handleAdmin(req, rest.slice(1), ctx.userHash(who.userId), (r) => ctx.jsonBody(r));

  // GET /api/admin/me
  if (key === "me" && rest.length === 1 && method === "GET") {
    const me: AdminMe = { email: who.email, userId: who.userId, owner: isOwner(who, env) };
    return jsonResponse(200, me);
  }

  // GET /api/admin/people
  if (key === "people" && rest.length === 1 && method === "GET") {
    const accounts = await stores.accounts.list();
    const people = await Promise.all(accounts.map(personOf));
    people.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0));
    return jsonResponse(200, people);
  }

  // DELETE /api/admin/people/{userId}
  if (key === "people" && rest.length === 2 && method === "DELETE") {
    const body = ctx.jsonBody(req);
    const result = await eraseAccount(stores, {
      userId: rest[1],
      confirmEmail: isObject(body) ? body.confirmEmail : undefined,
      caller: who,
      env,
      settle: ctx.refresh,
    });
    await stores.audit.add({
      at: ctx.iso(),
      action: "admin.person.delete",
      orderId: null,
      userHash: ctx.userHash(result.userId),
    });
    return jsonResponse(200, result);
  }

  // DELETE /api/admin/orders/{orderId}: the cost entries and the owner's orderIds stay, so the spend still counts
  if (key === "orders" && rest.length === 2 && method === "DELETE") {
    const o = ORDER_ID.test(rest[1]) ? await stores.orders.get(rest[1]) : null;
    if (!o) throw new HttpError(404, "unknown order");
    await ctx.removeOrder(o);
    await stores.audit.add({
      at: ctx.iso(),
      action: "admin.order.delete",
      orderId: o.id,
      userHash: ctx.userHash(who.userId),
    });
    return emptyResponse(204);
  }

  // PUT /api/admin/people/{userId}/cap
  if (key === "people" && rest.length === 3 && rest[2] === "cap" && method === "PUT") {
    const body = ctx.jsonBody(req);
    if (!isObject(body) || !("capUsd" in body) || !(body.capUsd === null || validCap(body.capUsd))) {
      throw new HttpError(400, `capUsd ${capProblem}, or null to clear it`);
    }
    const capUsd = body.capUsd as number | null;
    for (let attempt = 0; ; attempt++) {
      const a = await stores.accounts.get(rest[1]);
      if (!a) throw new HttpError(404, "unknown person");
      a.capOverrideUsd = capUsd;
      try {
        const saved = await stores.accounts.put(a);
        await stores.audit.add({
          at: ctx.iso(),
          action: "admin.cap",
          orderId: null,
          userHash: ctx.userHash(who.userId),
        });
        return jsonResponse(200, await personOf(saved));
      } catch (e) {
        if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
        if (attempt >= 1) throw new HttpError(409, "the person changed at the same time; try again");
      }
    }
  }

  // PUT /api/admin/people/{userId}/email: the owner links a sign-in email to an account whose stored email is not an address.
  // Messages and logs never carry the email.
  if (key === "people" && rest.length === 3 && rest[2] === "email" && method === "PUT") {
    if (!isOwner(who, env)) throw new HttpError(403, "only the owner can link a sign-in email");
    const body = ctx.jsonBody(req);
    const email = isObject(body) ? normalizeEmail(body.email) : null;
    if (!email) throw new HttpError(400, "enter a valid email address");
    for (let attempt = 0; ; attempt++) {
      const a = await stores.accounts.get(rest[1]);
      if (!a) throw new HttpError(404, "unknown person");
      if (a.email?.includes("@")) throw new HttpError(409, "this person already has a sign-in email");
      // absent findByEmail = code sign-in is not set up: nothing to compare with
      if (stores.accounts.findByEmail) {
        const other = await stores.accounts.findByEmail(email);
        if (other && other.id !== a.id && other.orderIds.length > 0)
          throw new HttpError(409, "another account with books already uses this email");
      }
      a.email = email;
      try {
        const saved = await stores.accounts.put(a);
        await stores.audit.add({
          at: ctx.iso(),
          action: "admin.email",
          orderId: null,
          userHash: ctx.userHash(who.userId),
        });
        return jsonResponse(200, await personOf(saved));
      } catch (e) {
        if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
        if (attempt >= 1) throw new HttpError(409, "the person changed at the same time; try again");
      }
    }
  }

  // GET /api/admin/people/{userId}/books
  if (key === "people" && rest.length === 3 && rest[2] === "books" && method === "GET") {
    const a = await stores.accounts.get(rest[1]);
    if (!a) throw new HttpError(404, "unknown person");
    const books: AdminBook[] = [];
    for (const id of new Set(a.orderIds)) books.push((await bookOf(id)).book);
    // live books newest first, deleted ones after them
    books.sort(
      (x, y) =>
        Number(x.deleted) - Number(y.deleted) || (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0),
    );
    return jsonResponse(200, books);
  }

  // GET /api/admin/orders: every order of every person, each id once (first account wins)
  if (key === "orders" && rest.length === 1 && method === "GET") {
    const owners = new Map<string, AccountRecord>();
    for (const a of await stores.accounts.list()) {
      for (const id of a.orderIds) if (!owners.has(id)) owners.set(id, a);
    }
    const ids = [...owners];
    const out: AdminOrder[] = [];
    // Each order takes several store reads, so they run a few orders at a time.
    for (let i = 0; i < ids.length; i += ORDERS_AT_ONCE) {
      const rows = ids.slice(i, i + ORDERS_AT_ONCE).map(async ([id, a]): Promise<AdminOrder> => {
        const { book, baseBook } = await bookOf(id);
        return {
          ...book,
          ownerId: a.id,
          ownerEmail: a.email ?? null,
          baseBook: book.deleted ? "" : (baseBook ?? "hanukkah"),
        };
      });
      out.push(...(await Promise.all(rows)));
    }
    const byId = (x: AdminOrder, y: AdminOrder) => (x.orderId < y.orderId ? -1 : x.orderId > y.orderId ? 1 : 0);
    out.sort(
      (x, y) =>
        Number(x.deleted) - Number(y.deleted) ||
        (x.deleted ? 0 : x.updatedAt < y.updatedAt ? 1 : x.updatedAt > y.updatedAt ? -1 : 0) ||
        byId(x, y),
    );
    return jsonResponse(200, out);
  }

  // GET /api/admin/books/{orderId}/costs
  if (key === "books" && rest.length === 3 && rest[2] === "costs" && method === "GET") {
    if (!ORDER_ID.test(rest[1]) && !BOOK_COST_ID.test(rest[1])) throw new HttpError(400, "bad order id");
    const entries = [...(await stores.costs.listByOrder(rest[1]))].sort((x, y) =>
      x.at < y.at ? -1 : x.at > y.at ? 1 : 0,
    );
    const out: AdminCost[] = entries.map((e) => ({
      at: e.at,
      kind: e.kind,
      model: e.model,
      ...(e.inputTokens !== undefined ? { inputTokens: e.inputTokens } : {}),
      ...(e.outputTokens !== undefined ? { outputTokens: e.outputTokens } : {}),
      ...(e.images !== undefined ? { images: e.images } : {}),
      latencyMs: e.latencyMs,
      outcome: e.outcome,
      usd: e.usd,
    }));
    return jsonResponse(200, out);
  }

  // /api/admin/settings
  if (key === "settings" && rest.length === 1) {
    if (method === "GET") return jsonResponse(200, settingsView(settings));
    if (method === "PUT") {
      const body = ctx.jsonBody(req);
      if (!isObject(body) || !validCap(body.userCapUsd) || !validCap(body.orderCapUsd)) {
        throw new HttpError(400, `userCapUsd and orderCapUsd ${capProblem}`);
      }
      const saved = await changeSettings((rec) => {
        rec.userCapUsd = body.userCapUsd;
        rec.orderCapUsd = body.orderCapUsd;
      });
      await stores.audit.add({
        at: ctx.iso(),
        action: "admin.settings",
        orderId: null,
        userHash: ctx.userHash(who.userId),
      });
      return jsonResponse(
        200,
        settingsView({
          ...settings,
          userCapUsd: saved.userCapUsd,
          orderCapUsd: saved.orderCapUsd,
          source: "database",
          updatedAt: saved.updatedAt,
        }),
      );
    }
  }

  // /api/admin/admins
  if (key === "admins" && rest.length === 1) {
    const owner = (env.OWNER_EMAIL ?? "").trim();
    if (method === "GET") {
      const out: AdminAdmins = { owner, admins: settings.admins };
      return jsonResponse(200, out);
    }
    if (method === "PUT") {
      const body = ctx.jsonBody(req);
      if (!isObject(body) || !Array.isArray(body.admins)) throw new HttpError(400, "admins must be a list");
      if (body.admins.length > MAX_ADMINS) throw new HttpError(400, `at most ${MAX_ADMINS} admins`);
      const list: string[] = [];
      for (const raw of body.admins) {
        const entry = typeof raw === "string" ? raw.trim() : "";
        if (entry.length < 1 || entry.length > MAX_ADMIN_ENTRY)
          throw new HttpError(400, `each admin must be 1 to ${MAX_ADMIN_ENTRY} characters`);
        const value = entry.includes("@") ? entry.toLowerCase() : entry;
        // the owner is always admin and never stored
        if (owner && (value === owner || value.toLowerCase() === owner.toLowerCase())) continue;
        if (!list.includes(value)) list.push(value);
      }
      const saved = await changeSettings((rec) => {
        rec.admins = list;
      });
      await stores.audit.add({
        at: ctx.iso(),
        action: "admin.admins",
        orderId: null,
        userHash: ctx.userHash(who.userId),
      });
      const out: AdminAdmins = { owner, admins: saved.admins };
      return jsonResponse(200, out);
    }
  }

  throw new HttpError(404, "not found");
}
