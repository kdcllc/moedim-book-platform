// Azure Cosmos DB stores: orders (/id, _etag concurrency), costs (/orderId), audit (/action);
// books (/id, _etag concurrency); waitlist (/id, _etag concurrency); codes and sessions (/id, per-item ttl in seconds, so Cosmos removes them).
import { randomUUID } from "node:crypto";
import { CosmosClient } from "@azure/cosmos";
import type { TokenCredential } from "@azure/identity";
import {
  type AccountRecord,
  type AccountStore,
  type AuditEntry,
  type AuditLog,
  type BookProjectRecord,
  type BookProjectStore,
  type CatalogRecord,
  type CatalogStore,
  type CodeStore,
  ConflictError,
  type CostEntry,
  type CostLog,
  type LoginCodeRecord,
  NotFoundError,
  type OrderRecord,
  type OrderStore,
  type RateRecord,
  type SessionRecord,
  type SessionStore,
  type SettingsRecord,
  type SettingsStore,
  type SupportStore,
  type SupportThreadRecord,
  type WaitlistCounterRecord,
  type WaitlistRowRecord,
  type WaitlistStore,
} from "../ports.js";
import { asAccount } from "./accounts.js";
import { checkWaitlistId, pageWaitlist } from "./fs.js";
import { checkCostId, checkOrderId } from "./paths.js";

// Duplicate of BOOK_ID (src/create/api-types.ts): the API cannot import runtime values from src/create.
const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

function checkBookId(id: string): string {
  if (typeof id !== "string" || !BOOK_ID.test(id)) throw new Error("bad id");
  return id;
}

function code(e: unknown): number | undefined {
  const c = (e as { code?: number | string })?.code;
  return typeof c === "number" ? c : undefined;
}

function strip<T extends object>(doc: Record<string, unknown>): T {
  const { _rid, _self, _attachments, _ts, _etag, ...rest } = doc;
  void _rid;
  void _self;
  void _attachments;
  void _ts;
  const out = rest as Record<string, unknown>;
  if (typeof _etag === "string") out.etag = _etag;
  return out as T;
}

/** Ids of login codes, rate windows and sessions. */
const AUTH_ID = /^[a-z0-9-]{1,80}$/;

function checkAuthId(id: string): string {
  if (typeof id !== "string" || !AUTH_ID.test(id)) throw new Error("bad id");
  return id;
}

/** A code, rate window or session whose `expiresAt` has passed (Cosmos removes it by ttl, not at once). */
function expired(r: { expiresAt?: unknown } | null): boolean {
  return !!r && typeof r.expiresAt === "string" && Date.parse(r.expiresAt) <= Date.now();
}

/** findByEmail's pick among several accounts with one email: most orderIds, then the earliest firstSeen. */
function pickAccount(list: AccountRecord[]): AccountRecord | null {
  const sorted = [...list].sort(
    (a, b) =>
      (b.orderIds?.length ?? 0) - (a.orderIds?.length ?? 0) || String(a.firstSeen).localeCompare(String(b.firstSeen)),
  );
  return sorted[0] ?? null;
}

export function createCosmosStores(endpoint: string, database: string, credential: TokenCredential) {
  const db = new CosmosClient({ endpoint, aadCredentials: credential }).database(database);
  const ordersC = db.container("orders");
  const costsC = db.container("costs");
  const auditC = db.container("audit");
  const accountsC = db.container("accounts");
  const settingsC = db.container("settings");
  const supportC = db.container("support");
  const catalogC = db.container("catalog");
  const booksC = db.container("books");
  const codesC = db.container("codes");
  const sessionsC = db.container("sessions");
  const waitlistC = db.container("waitlist");

  const toDoc = (o: OrderRecord) => {
    const { etag, ...rest } = o;
    void etag;
    return rest;
  };

  const orders: OrderStore = {
    async create(o) {
      checkOrderId(o.id);
      try {
        const { resource } = await ordersC.items.create(toDoc(o));
        return strip<OrderRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 409) throw new ConflictError();
        throw e;
      }
    },
    async get(id) {
      checkOrderId(id);
      try {
        const { resource } = await ordersC.item(id, id).read();
        return resource ? strip<OrderRecord>(resource as unknown as Record<string, unknown>) : null;
      } catch (e) {
        if (code(e) === 404) return null;
        throw e;
      }
    },
    async put(o) {
      checkOrderId(o.id);
      if (!o.etag) throw new ConflictError();
      try {
        const { resource } = await ordersC
          .item(o.id, o.id)
          .replace(toDoc(o), { accessCondition: { type: "IfMatch", condition: o.etag } });
        return strip<OrderRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 412) throw new ConflictError();
        if (code(e) === 404) throw new NotFoundError();
        throw e;
      }
    },
    async delete(id) {
      checkOrderId(id);
      try {
        await ordersC.item(id, id).delete();
      } catch (e) {
        if (code(e) !== 404) throw e;
      }
    },
    async listByOwner(ownerId) {
      const { resources } = await ordersC.items
        .query({ query: "SELECT * FROM c WHERE c.ownerId = @o", parameters: [{ name: "@o", value: ownerId }] })
        .fetchAll();
      return resources.map((r) => strip<OrderRecord>(r as unknown as Record<string, unknown>));
    },
    async findByShareToken(token) {
      const { resources } = await ordersC.items
        .query({ query: "SELECT * FROM c WHERE c.share.token = @t", parameters: [{ name: "@t", value: token }] })
        .fetchAll();
      return resources.length ? strip<OrderRecord>(resources[0] as unknown as Record<string, unknown>) : null;
    },
  };

  const withoutEtag = <T extends { etag?: string }>(r: T) => {
    const { etag, ...rest } = r;
    void etag;
    return rest;
  };

  async function readDoc<T extends object>(c: typeof accountsC, id: string): Promise<T | null> {
    try {
      const { resource } = await c.item(id, id).read();
      return resource ? strip<T>(resource as unknown as Record<string, unknown>) : null;
    } catch (e) {
      if (code(e) === 404) return null;
      throw e;
    }
  }

  async function putDoc<T extends { id: string; etag?: string }>(c: typeof accountsC, r: T): Promise<T> {
    try {
      if (!r.etag) {
        const { resource } = await c.items.create(withoutEtag(r));
        return strip<T>(resource as unknown as Record<string, unknown>);
      }
      const { resource } = await c
        .item(r.id, r.id)
        .replace(withoutEtag(r), { accessCondition: { type: "IfMatch", condition: r.etag } });
      return strip<T>(resource as unknown as Record<string, unknown>);
    } catch (e) {
      if (code(e) === 409 || code(e) === 412) throw new ConflictError();
      if (code(e) === 404) throw new NotFoundError();
      throw e;
    }
  }

  const accounts: AccountStore = {
    async get(userId) {
      const a = await readDoc<AccountRecord>(accountsC, userId);
      return a && asAccount(a);
    },
    put: (a) => putDoc(accountsC, a),
    async list() {
      const { resources } = await accountsC.items.query({ query: "SELECT * FROM c" }).fetchAll();
      return resources.map((r) => asAccount(strip<AccountRecord>(r as unknown as Record<string, unknown>)));
    },
    async findByEmail(email) {
      const { resources } = await accountsC.items
        .query({
          query: "SELECT * FROM c WHERE LOWER(c.email) = @e",
          parameters: [{ name: "@e", value: email.toLowerCase() }],
        })
        .fetchAll();
      return pickAccount(
        resources.map((r) => asAccount(strip<AccountRecord>(r as unknown as Record<string, unknown>))),
      );
    },
    async delete(userId) {
      await deleteDoc(accountsC, userId);
    },
  };

  /** readDoc, except that an expired record reads as null. */
  async function readLive<T extends { expiresAt?: unknown }>(c: typeof accountsC, id: string): Promise<T | null> {
    const r = await readDoc<T>(c, checkAuthId(id));
    return expired(r) ? null : r;
  }

  /** putDoc, except that a create over an expired record (not yet removed by ttl) replaces it. */
  async function putLive<T extends { id: string; expiresAt: string; etag?: string }>(
    c: typeof accountsC,
    r: T,
  ): Promise<T> {
    checkAuthId(r.id);
    try {
      return await putDoc(c, r);
    } catch (e) {
      if (r.etag || !(e instanceof ConflictError)) throw e;
      const cur = await readDoc<T>(c, r.id);
      if (cur && !expired(cur)) throw e;
      try {
        return await putDoc(c, { ...r, etag: cur?.etag });
      } catch (e2) {
        if (e2 instanceof NotFoundError) throw new ConflictError();
        throw e2;
      }
    }
  }

  async function deleteDoc(c: typeof accountsC, id: string): Promise<boolean> {
    try {
      await c.item(id, id).delete();
      return true;
    } catch (e) {
      if (code(e) === 404) return false;
      throw e;
    }
  }

  const noEtag = (s: SessionRecord): SessionRecord => {
    const { etag, ...rest } = s as SessionRecord & { etag?: string };
    void etag;
    return rest;
  };

  const codes: CodeStore = {
    get: async (id) => readLive<LoginCodeRecord | RateRecord>(codesC, id),
    put: async (r) => putLive(codesC, r),
    async delete(id) {
      await deleteDoc(codesC, checkAuthId(id));
    },
  };

  const sessions: SessionStore = {
    async get(id) {
      const s = await readLive<SessionRecord>(sessionsC, id);
      return s ? noEtag(s) : null;
    },
    async create(s) {
      return noEtag(await putLive(sessionsC, { ...s, etag: undefined }));
    },
    async delete(id) {
      await deleteDoc(sessionsC, checkAuthId(id));
    },
    async deleteByUser(userId) {
      const { resources } = await sessionsC.items
        .query({ query: "SELECT c.id FROM c WHERE c.userId = @u", parameters: [{ name: "@u", value: userId }] })
        .fetchAll();
      let n = 0;
      for (const r of resources as Array<{ id?: unknown }>) {
        if (typeof r.id === "string" && (await deleteDoc(sessionsC, r.id))) n++;
      }
      return n;
    },
  };

  const settings: SettingsStore = {
    get: () => readDoc<SettingsRecord>(settingsC, "global"),
    put: (s) => putDoc(settingsC, s),
  };

  const costs: CostLog = {
    async add(e: CostEntry) {
      checkCostId(e.orderId);
      await costsC.items.create({ id: randomUUID(), ...e });
    },
    async listByOrder(orderId) {
      checkCostId(orderId);
      const { resources } = await costsC.items
        .query(
          { query: "SELECT * FROM c WHERE c.orderId = @o ORDER BY c.at", parameters: [{ name: "@o", value: orderId }] },
          { partitionKey: orderId },
        )
        .fetchAll();
      return resources.map((r) => {
        const { id, _rid, _self, _etag, _attachments, _ts, ...rest } = r as Record<string, unknown>;
        void id;
        void _rid;
        void _self;
        void _etag;
        void _attachments;
        void _ts;
        return rest as unknown as CostEntry;
      });
    },
    async sumByOrders(orderIds) {
      if (orderIds.length === 0) return 0;
      for (const id of orderIds) checkCostId(id);
      const { resources } = await costsC.items
        .query({
          query: "SELECT VALUE SUM(c.usd) FROM c WHERE ARRAY_CONTAINS(@ids, c.orderId)",
          parameters: [{ name: "@ids", value: orderIds }],
        })
        .fetchAll();
      const v = resources[0] as unknown;
      return typeof v === "number" ? v : 0;
    },
    async deleteByOrders(orderIds) {
      const ids = [...new Set(orderIds)];
      for (const id of ids) checkCostId(id);
      let n = 0;
      for (const orderId of ids) {
        const { resources } = await costsC.items
          .query(
            { query: "SELECT c.id FROM c WHERE c.orderId = @o", parameters: [{ name: "@o", value: orderId }] },
            { partitionKey: orderId },
          )
          .fetchAll();
        for (const r of resources as Array<{ id: string }>) {
          try {
            await costsC.item(r.id, orderId).delete();
            n++;
          } catch (e) {
            if (code(e) !== 404) throw e;
          }
        }
      }
      return n;
    },
  };

  const audit: AuditLog = {
    async add(e: AuditEntry) {
      await auditC.items.create({ id: randomUUID(), ...e });
    },
  };

  const support: SupportStore = {
    create: (t) => putDoc(supportC, { ...t, etag: undefined }),
    get: (id) => readDoc<SupportThreadRecord>(supportC, id),
    put(t) {
      if (!t.etag) throw new NotFoundError();
      return putDoc(supportC, t);
    },
    async listByOwner(ownerId) {
      const { resources } = await supportC.items
        .query({ query: "SELECT * FROM c WHERE c.ownerId = @o", parameters: [{ name: "@o", value: ownerId }] })
        .fetchAll();
      return resources.map((r) => strip<SupportThreadRecord>(r as unknown as Record<string, unknown>));
    },
    async listAll() {
      const { resources } = await supportC.items.query({ query: "SELECT * FROM c" }).fetchAll();
      return resources.map((r) => strip<SupportThreadRecord>(r as unknown as Record<string, unknown>));
    },
    async delete(id) {
      await deleteDoc(supportC, id);
    },
  };

  // Catalog: partition /id, document id = book id. A missing container reads as "no data" (list() -> null).
  const catalog: CatalogStore = {
    async list() {
      try {
        const { resources } = await catalogC.items.query({ query: "SELECT * FROM c" }).fetchAll();
        return resources.map((r) => strip<CatalogRecord>(r as unknown as Record<string, unknown>));
      } catch (e) {
        if (code(e) === 404) return null;
        throw e;
      }
    },
    async get(id) {
      return readDoc<CatalogRecord>(catalogC, checkBookId(id));
    },
    async create(r) {
      checkBookId(r.id);
      try {
        const { resource } = await catalogC.items.create(withoutEtag(r));
        return strip<CatalogRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 409) throw new ConflictError();
        throw e;
      }
    },
    async put(r, ifMatch) {
      checkBookId(r.id);
      try {
        if (!ifMatch) {
          const { resource } = await catalogC.items.upsert(withoutEtag(r));
          return strip<CatalogRecord>(resource as unknown as Record<string, unknown>);
        }
        const { resource } = await catalogC
          .item(r.id, r.id)
          .replace(withoutEtag(r), { accessCondition: { type: "IfMatch", condition: ifMatch } });
        return strip<CatalogRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 412 || code(e) === 409 || code(e) === 404) throw new ConflictError();
        throw e;
      }
    },
    async delete(id) {
      await deleteDoc(catalogC, checkBookId(id));
    },
  };

  // Book projects: partition /id, document id = book id. A missing container lists as empty and reads as "none".
  const books: BookProjectStore = {
    async create(b) {
      checkBookId(b.id);
      try {
        const { resource } = await booksC.items.create(withoutEtag(b));
        return strip<BookProjectRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 409) throw new ConflictError();
        throw e;
      }
    },
    async get(id) {
      return readDoc<BookProjectRecord>(booksC, checkBookId(id));
    },
    async put(b) {
      checkBookId(b.id);
      if (!b.etag) throw new ConflictError();
      try {
        const { resource } = await booksC
          .item(b.id, b.id)
          .replace(withoutEtag(b), { accessCondition: { type: "IfMatch", condition: b.etag } });
        return strip<BookProjectRecord>(resource as unknown as Record<string, unknown>);
      } catch (e) {
        if (code(e) === 412) throw new ConflictError();
        if (code(e) === 404) throw new NotFoundError();
        throw e;
      }
    },
    async delete(id) {
      await deleteDoc(booksC, checkBookId(id));
    },
    async list() {
      try {
        const { resources } = await booksC.items.query({ query: "SELECT * FROM c" }).fetchAll();
        return resources.map((r) => strip<BookProjectRecord>(r as unknown as Record<string, unknown>));
      } catch (e) {
        if (code(e) === 404) return [];
        throw e;
      }
    },
  };

  // Waiting list: partition /id; rows ("w-") and visit counters ("v-") share the container.
  async function waitlistOf<T extends object>(prefix: "w-" | "v-", listId: string): Promise<T[]> {
    const { resources } = await waitlistC.items
      .query({
        query: "SELECT * FROM c WHERE c.list_id = @l AND STARTSWITH(c.id, @p)",
        parameters: [
          { name: "@l", value: listId },
          { name: "@p", value: prefix },
        ],
      })
      .fetchAll();
    return resources.map((r) => strip<T>(r as unknown as Record<string, unknown>));
  }

  const waitlist: WaitlistStore = {
    getRow: async (id) => readDoc<WaitlistRowRecord>(waitlistC, checkWaitlistId(id)),
    async putRow(r) {
      checkWaitlistId(r.id);
      return putDoc(waitlistC, r);
    },
    async incrementCounter(c) {
      checkWaitlistId(c.id);
      for (let attempt = 0; ; attempt++) {
        const cur = await readDoc<WaitlistCounterRecord>(waitlistC, c.id);
        try {
          await putDoc<WaitlistCounterRecord>(waitlistC, {
            ...c,
            count: (cur?.count ?? 0) + 1,
            ...(cur?.etag ? { etag: cur.etag } : {}),
          });
          return;
        } catch (e) {
          if (!(e instanceof ConflictError || e instanceof NotFoundError) || attempt >= 9) throw e;
        }
      }
    },
    listRows: async (listId, page) => pageWaitlist(await waitlistOf<WaitlistRowRecord>("w-", listId), page),
    listCounters: (listId) => waitlistOf<WaitlistCounterRecord>("v-", listId),
    deleteRow: async (id) => deleteDoc(waitlistC, checkWaitlistId(id)),
  };

  return { orders, costs, audit, accounts, settings, support, catalog, books, codes, sessions, waitlist };
}
