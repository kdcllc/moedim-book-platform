// Filesystem stores for local runs and tests (STORE=fs).
import { createHash, randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import {
  ConflictError,
  NotFoundError,
  type AccountRecord,
  type AccountStore,
  type AuditEntry,
  type AuditLog,
  type CostEntry,
  type CostLog,
  type FileArea,
  type FileStore,
  type OrderRecord,
  type OrderStore,
  type SettingsRecord,
  type SettingsStore,
  type SupportStore,
  type SupportThreadRecord,
  type StoredFile,
  type Stores,
} from "../ports.js";
import { FILE_AREAS, checkArea, checkOrderId, checkPath, checkPrefix, contentTypeFor } from "./paths.js";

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
    get: (userId) => readRecord<AccountRecord>(accountFile(userId)),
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
        if (a) out.push(a);
      }
      return out;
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
        let entries;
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
        let st;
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
      for (const area of FILE_AREAS) await fsp.rm(areaDir(area, orderId), { recursive: true, force: true });
    },
  };

  const costs: CostLog = {
    async add(e: CostEntry) {
      const file = inside(root, path.join(root, "costs", `${checkOrderId(e.orderId)}.jsonl`));
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, JSON.stringify(e) + "\n");
    },
    async listByOrder(orderId) {
      const file = inside(root, path.join(root, "costs", `${checkOrderId(orderId)}.jsonl`));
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
  };

  return { orders, files, costs, audit, accounts, settings, support };
}
