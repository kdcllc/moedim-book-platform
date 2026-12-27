// Filesystem stores for local runs and tests (STORE=fs).
import { createHash, randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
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
  type FileArea,
  type FileStore,
  type LoginCodeRecord,
  NotFoundError,
  type OrderRecord,
  type OrderStore,
  type RateRecord,
  type SessionRecord,
  type SessionStore,
  type SettingsRecord,
  type SettingsStore,
  type StoredFile,
  type Stores,
  type SupportStore,
  type SupportThreadRecord,
  type WaitlistCounterRecord,
  type WaitlistRowRecord,
  type WaitlistStore,
} from "../ports.js";
import { asAccount } from "./accounts.js";
import { checkArea, checkCostId, checkOrderId, checkPath, checkPrefix, contentTypeFor, ORDER_AREAS } from "./paths.js";

function inside(root: string, p: string): string {
  const rel = path.relative(root, p);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("bad path");
  return p;
}

async function atomicWrite(file: string, data: Uint8Array | string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  // "~" cannot occur in a valid path segment, so temp files never collide with stored files.
  const tmp = path.join(path.dirname(file), `~${randomUUID()}.tmp`);
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

const locks = new Map<string, Promise<unknown>>();

/** Serializes read-check-write sections per file, across store instances in this process. */
function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(file) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(file, tail);
  void tail.then(() => {
    if (locks.get(file) === tail) locks.delete(file);
  });
  return run;
}

function isMissing(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** Ids of login codes, rate windows and sessions: no dots or slashes, so no path escapes. */
const AUTH_ID = /^[a-z0-9-]{1,80}$/;

const WAITLIST_ID = /^(w-[0-9a-f]{64}|v-[a-z0-9-]+-[a-z]-\d{4}-\d{2}-\d{2})$/;

export function checkWaitlistId(id: string): string {
  if (typeof id !== "string" || !WAITLIST_ID.test(id)) throw new Error("bad id");
  return id;
}

/** The newest-first order and keyset paging of the waiting list, shared with the Cosmos adapter. */
export function pageWaitlist(
  all: WaitlistRowRecord[],
  page?: { limit: number; cursor: string | null },
): { rows: WaitlistRowRecord[]; next: string | null } | null {
  const key = (r: WaitlistRowRecord) => `${r.submitted_at} ${r.id}`;
  let rows = [...all].sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
  if (!page) return { rows, next: null };
  if (page.cursor !== null) {
    const after = Buffer.from(page.cursor, "base64url").toString("utf8");
    if (!/^\S+ w-[0-9a-f]{64}$/.test(after)) return null;
    rows = rows.filter((r) => key(r) < after);
  }
  const out = rows.slice(0, page.limit);
  const last = out.at(-1);
  return { rows: out, next: rows.length > out.length && last ? Buffer.from(key(last)).toString("base64url") : null };
}

/** A code, rate window or session whose `expiresAt` has passed. */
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

export function createFsStores(rootDir: string): Stores {
  const root = path.resolve(rootDir);

  const orderFile = (id: string) => inside(root, path.join(root, "orders", `${checkOrderId(id)}.json`));

  async function read(id: string): Promise<OrderRecord | null> {
    try {
      return JSON.parse(await fsp.readFile(orderFile(id), "utf8")) as OrderRecord;
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  const orders: OrderStore = {
    async create(o) {
      const file = orderFile(o.id);
      return withLock(file, async () => {
        if (await read(o.id)) throw new ConflictError();
        const saved: OrderRecord = { ...o, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async get(id) {
      return read(id);
    },
    async put(o) {
      const file = orderFile(o.id);
      return withLock(file, async () => {
        const cur = await read(o.id);
        if (!cur) throw new NotFoundError();
        if (!o.etag || o.etag !== cur.etag) throw new ConflictError();
        const saved: OrderRecord = { ...o, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async delete(id) {
      const file = orderFile(id);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
    async listByOwner(ownerId) {
      const dir = inside(root, path.join(root, "orders"));
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
      const out: OrderRecord[] = [];
      for (const n of names) {
        if (!n.endsWith(".json")) continue;
        try {
          const o = JSON.parse(await fsp.readFile(path.join(dir, n), "utf8")) as OrderRecord;
          if (o.ownerId === ownerId) out.push(o);
        } catch (e) {
          if (!isMissing(e)) throw e;
        }
      }
      return out;
    },
    async findByShareToken(token) {
      const dir = inside(root, path.join(root, "orders"));
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
      for (const n of names) {
        if (!n.endsWith(".json")) continue;
        try {
          const o = JSON.parse(await fsp.readFile(path.join(dir, n), "utf8")) as OrderRecord;
          if (o.share?.token === token) return o;
        } catch (e) {
          // a record deleted since the listing or a corrupt one is skipped; anything else fails with a fixed message
          if (!isMissing(e) && !(e instanceof SyntaxError)) throw new Error("order store read failed");
        }
      }
      return null;
    },
  };

  /** Create-or-replace of one JSON record with the etag rule shared by accounts and settings. */
  async function putRecord<T extends { etag?: string }>(file: string, rec: T): Promise<T> {
    return withLock(file, async () => {
      let cur: T | null = null;
      try {
        cur = JSON.parse(await fsp.readFile(file, "utf8")) as T;
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
      if (!rec.etag) {
        if (cur) throw new ConflictError();
      } else {
        if (!cur) throw new NotFoundError();
        if (rec.etag !== cur.etag) throw new ConflictError();
      }
      const saved: T = { ...rec, etag: randomUUID() };
      await atomicWrite(file, JSON.stringify(saved));
      return saved;
    });
  }

  async function readRecord<T>(file: string): Promise<T | null> {
    try {
      return JSON.parse(await fsp.readFile(file, "utf8")) as T;
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  const accountFile = (userId: string) =>
    inside(root, path.join(root, "accounts", `${createHash("sha256").update(userId).digest("hex")}.json`));

  const accounts: AccountStore = {
    async get(userId) {
      const a = await readRecord<AccountRecord>(accountFile(userId));
      return a && asAccount(a);
    },
    put: (a) => putRecord(accountFile(a.id), a),
    async list() {
      const dir = inside(root, path.join(root, "accounts"));
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
      const out: AccountRecord[] = [];
      for (const n of names) {
        if (!n.endsWith(".json")) continue;
        const a = await readRecord<AccountRecord>(path.join(dir, n));
        if (a) out.push(asAccount(a));
      }
      return out;
    },
    async findByEmail(email) {
      const want = email.toLowerCase();
      const hits = (await accounts.list()).filter((a) => typeof a.email === "string" && a.email.toLowerCase() === want);
      return pickAccount(hits);
    },
    async delete(userId) {
      const file = accountFile(userId);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
  };

  // Login codes, rate windows and sessions: auth/<codes|sessions>/<id>.json, same lock and etag rule as accounts.
  const authFile = (kind: "codes" | "sessions", id: string) => {
    if (typeof id !== "string" || !AUTH_ID.test(id)) throw new Error("bad id");
    return inside(root, path.join(root, "auth", kind, `${id}.json`));
  };

  /** Reads a record; an expired one reads as null and its file is deleted (re-checked under the lock). */
  async function readLive<T extends { expiresAt?: unknown }>(file: string): Promise<T | null> {
    const r = await readRecord<T>(file);
    if (!expired(r)) return r;
    await withLock(file, async () => {
      if (expired(await readRecord<T>(file))) await fsp.rm(file, { force: true });
    });
    return null;
  }

  /** putRecord's etag rule, except that an expired record does not block a create. */
  async function putAuth<T extends { expiresAt: string; etag?: string }>(
    file: string,
    rec: T,
    keepEtag: boolean,
  ): Promise<T> {
    return withLock(file, async () => {
      const cur = await readRecord<T>(file);
      if (!rec.etag) {
        if (cur && !expired(cur)) throw new ConflictError();
      } else {
        if (!cur) throw new NotFoundError();
        if (rec.etag !== cur.etag) throw new ConflictError();
      }
      const { etag, ...rest } = rec;
      void etag;
      const saved = (keepEtag ? { ...rest, etag: randomUUID() } : rest) as T;
      await atomicWrite(file, JSON.stringify(saved));
      return saved;
    });
  }

  const codes: CodeStore = {
    get: async (id) => readLive<LoginCodeRecord | RateRecord>(authFile("codes", id)),
    put: async (r) => putAuth(authFile("codes", r.id), r, true),
    async delete(id) {
      const file = authFile("codes", id);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
  };

  const sessions: SessionStore = {
    get: async (id) => readLive<SessionRecord>(authFile("sessions", id)),
    create: async (s) => putAuth(authFile("sessions", s.id), { ...s, etag: undefined }, false),
    async delete(id) {
      const file = authFile("sessions", id);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
    async deleteByUser(userId) {
      const dir = inside(root, path.join(root, "auth", "sessions"));
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return 0;
        throw e;
      }
      let n = 0;
      for (const name of names) {
        if (!name.endsWith(".json") || !AUTH_ID.test(name.slice(0, -5))) continue;
        const file = authFile("sessions", name.slice(0, -5));
        const gone = await withLock(file, async () => {
          let s: SessionRecord | null;
          try {
            s = await readRecord<SessionRecord>(file);
          } catch (e) {
            if (e instanceof SyntaxError) return false; // a corrupt file is skipped
            throw e;
          }
          if (!s || s.userId !== userId) return false;
          await fsp.rm(file, { force: true });
          return true;
        });
        if (gone) n++;
      }
      return n;
    },
  };

  const waitlistDir = path.join(root, "waitlist");
  const waitlistFile = (id: string) => inside(root, path.join(waitlistDir, `${checkWaitlistId(id)}.json`));

  /** Every stored record of one list whose id starts with `prefix`. */
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  async function waitlistOf<T extends { list_id: string }>(prefix: "w-" | "v-", listId: string): Promise<T[]> {
    let names: string[];
    try {
      names = await fsp.readdir(waitlistDir);
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
    const out: T[] = [];
    for (const n of names) {
      if (!n.startsWith(prefix) || !n.endsWith(".json")) continue;
      const r = await readRecord<T>(path.join(waitlistDir, n));
      if (r && r.list_id === listId) out.push(r);
    }
    return out;
  }

  const waitlist: WaitlistStore = {
    getRow: async (id) => readRecord<WaitlistRowRecord>(waitlistFile(id)),
    putRow: async (r) => putRecord(waitlistFile(r.id), r),
    async incrementCounter(c) {
      const file = waitlistFile(c.id);
      await withLock(file, async () => {
        const cur = await readRecord<WaitlistCounterRecord>(file);
        const saved: WaitlistCounterRecord = { ...c, count: (cur?.count ?? 0) + 1, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
      });
    },
    listRows: async (listId, page) => pageWaitlist(await waitlistOf<WaitlistRowRecord>("w-", listId), page),
    listCounters: (listId) => waitlistOf<WaitlistCounterRecord>("v-", listId),
    async deleteRow(id) {
      const file = waitlistFile(id);
      return withLock(file, async () => {
        if (!(await readRecord(file))) return false;
        await fsp.rm(file, { force: true });
        return true;
      });
    },
  };

  const settingsFile = inside(root, path.join(root, "settings", "global.json"));
  const settings: SettingsStore = {
    get: () => readRecord<SettingsRecord>(settingsFile),
    put: (s) => putRecord(settingsFile, s),
  };

  const areaDir = (area: FileArea, orderId: string) =>
    inside(root, path.join(root, "files", checkArea(area), checkOrderId(orderId)));
  const fileOf = (area: FileArea, orderId: string, p: string) => {
    const segs = checkPath(p);
    return inside(root, path.join(areaDir(area, orderId), ...segs));
  };

  async function describe(full: string, rel: string): Promise<StoredFile> {
    const st = await fsp.stat(full);
    return { path: rel, size: st.size, modifiedAt: st.mtime.toISOString(), contentType: contentTypeFor(rel) };
  }

  const sidecar = (full: string) => path.join(path.dirname(full), `~${path.basename(full)}.ctype`);

  const files: FileStore = {
    async put(area, orderId, p, bytes, contentType) {
      const full = fileOf(area, orderId, p);
      await atomicWrite(full, bytes);
      await atomicWrite(sidecar(full), contentType);
      const f = await describe(full, p);
      return { ...f, contentType };
    },
    async get(area, orderId, p) {
      const full = fileOf(area, orderId, p);
      try {
        const bytes = await fsp.readFile(full);
        const f = await describe(full, p);
        try {
          f.contentType = await fsp.readFile(sidecar(full), "utf8");
        } catch {
          /* derived from the extension */
        }
        return { file: f, bytes: new Uint8Array(bytes) };
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
    async list(area, orderId, prefix) {
      const base = areaDir(area, orderId);
      const pre = checkPrefix(prefix);
      const out: StoredFile[] = [];
      const walk = async (dir: string, rel: string[]): Promise<void> => {
        let entries: import("node:fs").Dirent[];
        try {
          entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch (e) {
          if (isMissing(e)) return;
          throw e;
        }
        for (const ent of entries) {
          if (ent.name.startsWith("~")) continue;
          const r = [...rel, ent.name];
          if (ent.isDirectory()) await walk(path.join(dir, ent.name), r);
          else if (ent.isFile()) {
            const relPath = r.join("/");
            const full = path.join(dir, ent.name);
            const f = await describe(full, relPath);
            try {
              f.contentType = await fsp.readFile(sidecar(full), "utf8");
            } catch {
              /* derived */
            }
            out.push(f);
          }
        }
      };
      if (pre.length) {
        const target = inside(root, path.join(base, ...pre));
        let st: import("node:fs").Stats;
        try {
          st = await fsp.stat(target);
        } catch (e) {
          if (isMissing(e)) return [];
          throw e;
        }
        if (st.isFile()) {
          const f = await describe(target, pre.join("/"));
          try {
            f.contentType = await fsp.readFile(sidecar(target), "utf8");
          } catch {
            /* derived */
          }
          return [f];
        }
        await walk(target, pre);
      } else {
        await walk(base, []);
      }
      out.sort((a, b) => a.path.localeCompare(b.path));
      return out;
    },
    async delete(area, orderId, p) {
      const full = fileOf(area, orderId, p);
      await fsp.rm(full, { force: true });
      await fsp.rm(sidecar(full), { force: true });
    },
    async deleteOrder(orderId) {
      for (const area of ORDER_AREAS) await fsp.rm(areaDir(area, orderId), { recursive: true, force: true });
    },
  };

  const costs: CostLog = {
    async add(e: CostEntry) {
      const file = inside(root, path.join(root, "costs", `${checkCostId(e.orderId)}.jsonl`));
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, JSON.stringify(e) + "\n");
    },
    async listByOrder(orderId) {
      const file = inside(root, path.join(root, "costs", `${checkCostId(orderId)}.jsonl`));
      try {
        const text = await fsp.readFile(file, "utf8");
        return text
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l) as CostEntry);
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
    },
    async sumByOrders(orderIds) {
      let sum = 0;
      for (const id of orderIds) {
        for (const e of await costs.listByOrder(id)) sum += e.usd;
      }
      return sum;
    },
    async deleteByOrders(orderIds) {
      const ids = [...new Set(orderIds)];
      for (const id of ids) checkCostId(id);
      let n = 0;
      for (const id of ids) {
        n += (await costs.listByOrder(id)).length;
        await fsp.rm(inside(root, path.join(root, "costs", `${id}.jsonl`)), { force: true });
      }
      return n;
    },
  };

  const audit: AuditLog = {
    async add(e: AuditEntry) {
      const file = path.join(root, "audit.jsonl");
      await fsp.mkdir(root, { recursive: true });
      await fsp.appendFile(file, JSON.stringify(e) + "\n");
    },
  };

  // Support threads: one JSON file per thread (support/<tid>.json), same etag rule as accounts.
  // Duplicate of SUPPORT_THREAD_ID (src/create/api-types.ts): the API cannot import runtime values from src/create.
  // biome-ignore lint/style/useNamingConvention: module-style constant
  const THREAD_ID = /^[a-z0-9]{20,40}$/;
  const supportFile = (id: string) => {
    if (!THREAD_ID.test(id)) throw new Error("bad thread id");
    return inside(root, path.join(root, "support", `${id}.json`));
  };
  async function readThreads(): Promise<SupportThreadRecord[]> {
    const dir = inside(root, path.join(root, "support"));
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
    const out: SupportThreadRecord[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || !THREAD_ID.test(n.slice(0, -5))) continue;
      const t = await readRecord<SupportThreadRecord>(path.join(dir, n));
      if (t) out.push(t);
    }
    return out;
  }

  const support: SupportStore = {
    create: (t) => putRecord(supportFile(t.id), { ...t, etag: undefined }),
    async get(id) {
      return THREAD_ID.test(id) ? readRecord<SupportThreadRecord>(supportFile(id)) : null;
    },
    put(t) {
      if (!t.etag) throw new NotFoundError();
      return putRecord(supportFile(t.id), t);
    },
    async listByOwner(ownerId) {
      return (await readThreads()).filter((t) => t.ownerId === ownerId);
    },
    listAll: readThreads,
    async delete(id) {
      if (!THREAD_ID.test(id)) return;
      const file = supportFile(id);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
  };

  // Catalog: one JSON file per book (catalog/<id>.json). Duplicate of BOOK_ID (src/create/api-types.ts).
  // biome-ignore lint/style/useNamingConvention: module-style constant
  const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const catalogDir = inside(root, path.join(root, "catalog"));
  const catalogFile = (id: string) => {
    if (typeof id !== "string" || !BOOK_ID.test(id)) throw new Error("bad id");
    return inside(root, path.join(catalogDir, `${id}.json`));
  };
  const catalog: CatalogStore = {
    async list() {
      let names: string[];
      try {
        names = await fsp.readdir(catalogDir);
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
      const out: CatalogRecord[] = [];
      for (const n of names) {
        if (!n.endsWith(".json") || !BOOK_ID.test(n.slice(0, -5))) continue;
        const r = await readRecord<CatalogRecord>(path.join(catalogDir, n));
        if (r) out.push(r);
      }
      return out;
    },
    async get(id) {
      return readRecord<CatalogRecord>(catalogFile(id));
    },
    async create(r) {
      const file = catalogFile(r.id);
      return withLock(file, async () => {
        if (await readRecord<CatalogRecord>(file)) throw new ConflictError();
        const saved: CatalogRecord = { ...r, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async put(r, ifMatch) {
      const file = catalogFile(r.id);
      return withLock(file, async () => {
        const cur = await readRecord<CatalogRecord>(file);
        if (ifMatch && (!cur || cur.etag !== ifMatch)) throw new ConflictError();
        const saved: CatalogRecord = { ...r, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async delete(id) {
      const file = catalogFile(id);
      await withLock(file, async () => {
        try {
          await fsp.unlink(file);
        } catch (e) {
          if (!isMissing(e)) throw e;
        }
      });
    },
  };

  // Book projects: one JSON file per book (books/<id>.json); a missing folder lists as empty.
  const bookFile = (id: string) => {
    if (typeof id !== "string" || !BOOK_ID.test(id)) throw new Error("bad id");
    return inside(root, path.join(root, "books", `${id}.json`));
  };
  const books: BookProjectStore = {
    async create(b) {
      const file = bookFile(b.id);
      return withLock(file, async () => {
        if (await readRecord<BookProjectRecord>(file)) throw new ConflictError();
        const saved: BookProjectRecord = { ...b, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async get(id) {
      return readRecord<BookProjectRecord>(bookFile(id));
    },
    async put(b) {
      const file = bookFile(b.id);
      return withLock(file, async () => {
        const cur = await readRecord<BookProjectRecord>(file);
        if (!cur) throw new NotFoundError();
        if (!b.etag || b.etag !== cur.etag) throw new ConflictError();
        const saved: BookProjectRecord = { ...b, etag: randomUUID() };
        await atomicWrite(file, JSON.stringify(saved));
        return saved;
      });
    },
    async delete(id) {
      const file = bookFile(id);
      await withLock(file, () => fsp.rm(file, { force: true }));
    },
    async list() {
      const dir = inside(root, path.join(root, "books"));
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
      const out: BookProjectRecord[] = [];
      for (const n of names) {
        if (!n.endsWith(".json") || !BOOK_ID.test(n.slice(0, -5))) continue;
        const r = await readRecord<BookProjectRecord>(path.join(dir, n));
        if (r) out.push(r);
      }
      return out;
    },
  };

  return { orders, files, costs, audit, accounts, settings, support, catalog, books, codes, sessions, waitlist };
}
