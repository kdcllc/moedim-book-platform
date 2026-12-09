// Azure Cosmos DB stores: orders (/id, _etag concurrency), costs (/orderId), audit (/action).
import { randomUUID } from "node:crypto";
import { CosmosClient } from "@azure/cosmos";
import type { TokenCredential } from "@azure/identity";
import {
  ConflictError,
  NotFoundError,
  type AccountRecord,
  type AccountStore,
  type AuditEntry,
  type AuditLog,
  type CostEntry,
  type CostLog,
  type OrderRecord,
  type OrderStore,
  type SettingsRecord,
  type SettingsStore,
  type SupportStore,
  type SupportThreadRecord,
} from "../ports.js";
import { checkOrderId } from "./paths.js";

function code(e: unknown): number | undefined {
  const c = (e as { code?: number | string })?.code;
  return typeof c === "number" ? c : undefined;
}

function strip<T extends object>(doc: Record<string, unknown>): T {
  const { _rid, _self, _attachments, _ts, _etag, ...rest } = doc;
  void _rid; void _self; void _attachments; void _ts;
  const out = rest as Record<string, unknown>;
  if (typeof _etag === "string") out.etag = _etag;
  return out as T;
}

export function createCosmosStores(endpoint: string, database: string, credential: TokenCredential) {
  const db = new CosmosClient({ endpoint, aadCredentials: credential }).database(database);
  const ordersC = db.container("orders");
  const costsC = db.container("costs");
  const auditC = db.container("audit");
  const accountsC = db.container("accounts");
  const settingsC = db.container("settings");
  const supportC = db.container("support");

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
    get: (userId) => readDoc<AccountRecord>(accountsC, userId),
    put: (a) => putDoc(accountsC, a),
    async list() {
      const { resources } = await accountsC.items.query({ query: "SELECT * FROM c" }).fetchAll();
      return resources.map((r) => strip<AccountRecord>(r as unknown as Record<string, unknown>));
    },
  };

  const settings: SettingsStore = {
    get: () => readDoc<SettingsRecord>(settingsC, "global"),
    put: (s) => putDoc(settingsC, s),
  };

  const costs: CostLog = {
    async add(e: CostEntry) {
      checkOrderId(e.orderId);
      await costsC.items.create({ id: randomUUID(), ...e });
    },
    async listByOrder(orderId) {
      checkOrderId(orderId);
      const { resources } = await costsC.items
        .query(
          { query: "SELECT * FROM c WHERE c.orderId = @o ORDER BY c.at", parameters: [{ name: "@o", value: orderId }] },
          { partitionKey: orderId },
        )
        .fetchAll();
      return resources.map((r) => {
        const { id, _rid, _self, _etag, _attachments, _ts, ...rest } = r as Record<string, unknown>;
        void id; void _rid; void _self; void _etag; void _attachments; void _ts;
        return rest as unknown as CostEntry;
      });
    },
    async sumByOrders(orderIds) {
      if (orderIds.length === 0) return 0;
      for (const id of orderIds) checkOrderId(id);
      const { resources } = await costsC.items
        .query({
          query: "SELECT VALUE SUM(c.usd) FROM c WHERE ARRAY_CONTAINS(@ids, c.orderId)",
          parameters: [{ name: "@ids", value: orderIds }],
        })
        .fetchAll();
      const v = resources[0] as unknown;
      return typeof v === "number" ? v : 0;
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
  };

  return { orders, costs, audit, accounts, settings, support };
}
