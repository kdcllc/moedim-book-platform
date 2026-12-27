// biome-ignore-all lint/style/useNamingConvention: constant-case fixtures, Azure SDK and wire field names
// The Blob and Cosmos adapters against in-memory fakes of the Azure SDK clients. No network, no credentials.
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeBlob {
  bytes: Uint8Array;
  contentType: string;
  lastModified: Date;
}
const az = vi.hoisted(() => ({
  containers: new Map<string, Map<string, FakeBlob>>(),
  blobClientArgs: [] as Array<{ url: string; cred: unknown }>,
  cosmosArgs: [] as Array<{ endpoint: string; aadCredentials: unknown; database?: string }>,
  docs: new Map<string, Map<string, Record<string, any>>>(),
  queries: [] as Array<{ container: string; spec: any; options: any }>,
  etagN: 0,
  credentialArgs: [] as any[],
  fail: null as null | { op: string; code: number },
  /** When set, every query answers with exactly these resources. */
  queryResult: null as null | unknown[],
}));

const err = (code: number) => Object.assign(new Error(`status ${code}`), { statusCode: code, code });

vi.mock("@azure/storage-blob", () => {
  class BlobServiceClient {
    constructor(url: string, cred: unknown) {
      az.blobClientArgs.push({ url, cred });
    }
    getContainerClient(name: string) {
      if (!az.containers.has(name)) az.containers.set(name, new Map());
      const c = az.containers.get(name)!;
      return {
        getBlockBlobClient(blobName: string) {
          return {
            async uploadData(bytes: Uint8Array, o: { blobHTTPHeaders?: { blobContentType?: string } }) {
              c.set(blobName, {
                bytes: new Uint8Array(bytes),
                contentType: o.blobHTTPHeaders?.blobContentType ?? "",
                lastModified: new Date("2026-12-01T12:00:00Z"),
              });
            },
            async getProperties() {
              const b = c.get(blobName);
              if (!b) throw err(404);
              return { contentLength: b.bytes.length, lastModified: b.lastModified, contentType: b.contentType };
            },
            async download() {
              const b = c.get(blobName);
              if (!b) throw err(404);
              return {
                contentLength: b.bytes.length,
                contentType: b.contentType,
                lastModified: b.lastModified,
                readableStreamBody: (async function* () {
                  yield Buffer.from(b.bytes);
                })(),
              };
            },
            async delete() {
              if (az.fail?.op === "blobDelete") throw err(az.fail.code);
              if (!c.has(blobName)) throw err(404);
              c.delete(blobName);
            },
          };
        },
        async *listBlobsFlat(o: { prefix?: string } = {}) {
          if (az.fail?.op === "listMissing") throw err(az.fail.code);
          for (const [name, b] of [...c.entries()]) {
            if (name.startsWith(o.prefix ?? ""))
              yield {
                name,
                properties: { contentLength: b.bytes.length, lastModified: b.lastModified, contentType: b.contentType },
              };
          }
        },
      };
    }
  }
  return { BlobServiceClient };
});

vi.mock("@azure/cosmos", () => {
  class CosmosClient {
    constructor(o: { endpoint: string; aadCredentials: unknown }) {
      az.cosmosArgs.push({ ...o });
    }
    database(name: string) {
      az.cosmosArgs[az.cosmosArgs.length - 1]!.database = name;
      return {
        container(cname: string) {
          if (!az.docs.has(cname)) az.docs.set(cname, new Map());
          const d = az.docs.get(cname)!;
          return {
            items: {
              async create(doc: Record<string, any>) {
                if (d.has(doc.id)) throw err(409);
                const saved = { ...doc, _etag: `e${++az.etagN}`, _rid: "r", _self: "s", _ts: 1, _attachments: "a" };
                d.set(doc.id, saved);
                return { resource: saved };
              },
              query(spec: any, options: any) {
                if (az.fail?.op === "queryMissing") throw err(az.fail.code);
                az.queries.push({ container: cname, spec, options });
                const wanted = spec.parameters?.[0]?.value;
                const text = String(spec.query);
                const all = [...d.values()];
                let resources: unknown[];
                if (az.queryResult) resources = az.queryResult;
                else if (text.includes("ARRAY_CONTAINS")) {
                  const hit = all.filter((x) => (wanted as string[]).includes(x.orderId));
                  resources = hit.length ? [hit.reduce((n, x) => n + Number(x.usd), 0)] : [];
                } else if (text.includes("c.share.token")) resources = all.filter((x) => x.share?.token === wanted);
                else if (text.includes("LOWER(c.email)"))
                  resources = all.filter((x) => typeof x.email === "string" && x.email.toLowerCase() === wanted);
                else if (text.includes("c.list_id"))
                  resources = all.filter(
                    (x) => x.list_id === wanted && String(x.id).startsWith(spec.parameters[1].value),
                  );
                else if (text.includes("c.userId")) resources = all.filter((x) => x.userId === wanted);
                else if (text.includes("c.ownerId")) resources = all.filter((x) => x.ownerId === wanted);
                else if (!spec.parameters) resources = all;
                else
                  resources = all
                    .filter((x) => x.orderId === wanted)
                    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
                return { fetchAll: async () => ({ resources }) };
              },
            },
            item(id: string, pk: string) {
              return {
                async read() {
                  const x = d.get(id);
                  if (!x) throw err(404);
                  void pk;
                  return { resource: x };
                },
                async replace(doc: Record<string, any>, o: { accessCondition?: { type: string; condition: string } }) {
                  const cur = d.get(id);
                  if (!cur) throw err(404);
                  if (o.accessCondition && o.accessCondition.condition !== cur._etag) throw err(412);
                  const saved = { ...doc, _etag: `e${++az.etagN}`, _rid: "r" };
                  d.set(id, saved);
                  return { resource: saved };
                },
                async delete() {
                  if (!d.has(id)) throw err(404);
                  d.delete(id);
                },
              };
            },
          };
        },
      };
    }
  }
  return { CosmosClient };
});

vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: class {
    constructor(o?: unknown) {
      az.credentialArgs.push(o);
    }
  },
}));

import { createBlobFileStore } from "../src/adapters/blob.js";
import { createCosmosStores } from "../src/adapters/cosmos.js";
import { createAzureStores, createStores } from "../src/adapters/index.js";
import {
  type AccountRecord,
  ConflictError,
  type LoginCodeRecord,
  NotFoundError,
  type OrderRecord,
  type RateRecord,
  type SessionRecord,
  type SettingsRecord,
  type SupportThreadRecord,
} from "../src/ports.js";
import { bookRecord, dec, enc, PNG, seedOrder } from "./helpers.js";

const cred = { getToken: async () => null } as never;

beforeEach(() => {
  az.containers.clear();
  az.docs.clear();
  az.blobClientArgs.length = 0;
  az.cosmosArgs.length = 0;
  az.queries.length = 0;
  az.credentialArgs.length = 0;
  az.fail = null;
  az.queryResult = null;
});

describe("blob file store", () => {
  it("uses one container per area and blob names <orderId>/<path>, with the content type", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    for (const area of ["photos", "work", "orders", "pdf"] as const)
      await s.put(area, "fam-aaaaaaaa", "dir/a.png", PNG, "image/png");
    expect([...az.containers.keys()].sort()).toEqual(["orders", "pdf", "photos", "work"]);
    expect([...az.containers.get("work")!.keys()]).toEqual(["fam-aaaaaaaa/dir/a.png"]);
    expect(az.containers.get("work")!.get("fam-aaaaaaaa/dir/a.png")!.contentType).toBe("image/png");
    expect(az.blobClientArgs[0]).toEqual({ url: "http://127.0.0.1:10000/devstoreaccount1", cred });
  });

  it("put returns the stored file; get returns bytes and metadata; a missing blob is null", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    const f = await s.put("work", "fam-aaaaaaaa", "state.json", enc('{"a":1}'), "application/json");
    expect(f).toEqual({
      path: "state.json",
      size: 7,
      modifiedAt: "2026-12-01T12:00:00.000Z",
      contentType: "application/json",
    });
    const got = await s.get("work", "fam-aaaaaaaa", "state.json");
    expect(dec(got!.bytes)).toBe('{"a":1}');
    expect(got!.file).toEqual({
      path: "state.json",
      size: 7,
      modifiedAt: "2026-12-01T12:00:00.000Z",
      contentType: "application/json",
    });
    expect(await s.get("work", "fam-aaaaaaaa", "none.json")).toBeNull();
  });

  it("list strips the order prefix, narrows by prefix and does not mix orders", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    await s.put("work", "fam-aaaaaaaa", "sheets/ima.png", PNG, "image/png");
    await s.put("work", "fam-aaaaaaaa", "state.json", enc("{}"), "application/json");
    await s.put("work", "fam-bbbbbbbb", "sheets/x.png", PNG, "image/png");
    expect((await s.list("work", "fam-aaaaaaaa")).map((f) => f.path).sort()).toEqual(["sheets/ima.png", "state.json"]);
    expect((await s.list("work", "fam-aaaaaaaa", "sheets/")).map((f) => f.path)).toEqual(["sheets/ima.png"]);
    expect((await s.list("work", "fam-aaaaaaaa", "state.json")).map((f) => f.path)).toEqual(["state.json"]);
    expect(await s.list("work", "fam-cccccccc")).toEqual([]);
  });

  it("delete removes the blob and ignores a missing one; other errors surface", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    await s.put("work", "fam-aaaaaaaa", "a.json", enc("1"), "application/json");
    await s.delete("work", "fam-aaaaaaaa", "a.json");
    expect(az.containers.get("work")!.size).toBe(0);
    await expect(s.delete("work", "fam-aaaaaaaa", "a.json")).resolves.toBeUndefined();
    az.fail = { op: "blobDelete", code: 500 };
    await s.put("work", "fam-aaaaaaaa", "b.json", enc("1"), "application/json");
    await expect(s.delete("work", "fam-aaaaaaaa", "b.json")).rejects.toThrow("status 500");
  });

  it("deleteOrder removes that order's blobs from all four containers and keeps other orders", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    for (const area of ["photos", "work", "orders", "pdf"] as const) {
      await s.put(area, "fam-aaaaaaaa", "a/1.png", PNG, "image/png");
      await s.put(area, "fam-aaaaaaaa", "b.png", PNG, "image/png");
      await s.put(area, "fam-bbbbbbbb", "a.png", PNG, "image/png");
    }
    await s.deleteOrder("fam-aaaaaaaa");
    for (const area of ["photos", "work", "orders", "pdf"] as const) {
      expect([...az.containers.get(area)!.keys()]).toEqual(["fam-bbbbbbbb/a.png"]);
    }
  });

  it("refuses bad paths and order ids before calling the SDK", async () => {
    const s = createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);
    await expect(s.put("work", "fam-aaaaaaaa", "../x", PNG, "x")).rejects.toThrow("bad path");
    await expect(s.get("work", "../x", "a.json")).rejects.toThrow("bad path");
    await expect(s.list("work", "fam-aaaaaaaa", "/abs")).rejects.toThrow("bad path");
    await expect(s.deleteOrder("A B")).rejects.toThrow("bad path");
    await expect(s.put("nope" as never, "fam-aaaaaaaa", "a", PNG, "x")).rejects.toThrow("bad path");
    expect([...az.containers.values()].every((c) => c.size === 0)).toBe(true);
  });
});

describe("cosmos stores", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);

  it("connects with the endpoint, the credential and the database", () => {
    stores();
    expect(az.cosmosArgs[0]).toEqual({
      endpoint: "http://127.0.0.1:8081",
      aadCredentials: cred,
      database: "familybook",
    });
  });

  it("order create/get round trip exposes the Cosmos etag and strips system fields", async () => {
    const s = stores();
    const made = await seedOrder({ ...s, files: null as never } as never, { id: "fam-aaaaaaaa" });
    expect(made.etag).toMatch(/^e\d+$/);
    expect(Object.keys(made).filter((k) => k.startsWith("_"))).toEqual([]);
    const got = await s.orders.get("fam-aaaaaaaa");
    expect(got).toEqual(made);
    expect(az.docs.get("orders")!.get("fam-aaaaaaaa")!.etag).toBeUndefined(); // stored as _etag only
    expect(await s.orders.get("fam-bbbbbbbb")).toBeNull();
  });

  it("a duplicate create is ConflictError", async () => {
    const s = stores();
    await seedOrder({ ...s, files: null as never } as never, { id: "fam-aaaaaaaa" });
    await expect(seedOrder({ ...s, files: null as never } as never, { id: "fam-aaaaaaaa" })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it("put sends IfMatch with the etag; 412 is ConflictError, a missing doc is NotFoundError, no etag is ConflictError", async () => {
    const s = stores();
    const o = await seedOrder({ ...s, files: null as never } as never, { id: "fam-aaaaaaaa" });
    const saved = await s.orders.put({ ...o, step: "family" });
    expect(saved.step).toBe("family");
    expect(saved.etag).not.toBe(o.etag);
    await expect(s.orders.put({ ...o, step: "photos" })).rejects.toBeInstanceOf(ConflictError); // stale: 412
    await expect(s.orders.put({ ...saved, etag: undefined })).rejects.toBeInstanceOf(ConflictError);
    const ghost: OrderRecord = { ...saved, id: "fam-cccccccc" };
    await expect(s.orders.put(ghost)).rejects.toBeInstanceOf(NotFoundError);
    expect((await s.orders.get("fam-aaaaaaaa"))!.step).toBe("family");
  });

  it("delete removes the order and ignores a missing one", async () => {
    const s = stores();
    await seedOrder({ ...s, files: null as never } as never, { id: "fam-aaaaaaaa" });
    await s.orders.delete("fam-aaaaaaaa");
    expect(await s.orders.get("fam-aaaaaaaa")).toBeNull();
    await expect(s.orders.delete("fam-aaaaaaaa")).resolves.toBeUndefined();
  });

  it("costs: add stores a document with an id; listByOrder runs a query partitioned by the order id and strips system fields", async () => {
    const s = stores();
    const base = { kind: "claude" as const, model: "m", latencyMs: 1, outcome: "ok" as const, usd: 1 };
    await s.costs.add({ ...base, orderId: "fam-aaaaaaaa", at: "2026-12-01T12:00:02Z" });
    await s.costs.add({ ...base, orderId: "fam-aaaaaaaa", at: "2026-12-01T12:00:01Z", usd: 2 });
    await s.costs.add({ ...base, orderId: "fam-bbbbbbbb", at: "2026-12-01T12:00:03Z", usd: 4 });
    const list = await s.costs.listByOrder("fam-aaaaaaaa");
    expect(list.map((e) => e.usd)).toEqual([2, 1]);
    expect(list.every((e) => e.orderId === "fam-aaaaaaaa")).toBe(true);
    expect(Object.keys(list[0]!).filter((k) => k === "id" || k.startsWith("_"))).toEqual([]);
    expect(az.queries).toHaveLength(1);
    expect(az.queries[0]!.container).toBe("costs");
    expect(az.queries[0]!.options).toEqual({ partitionKey: "fam-aaaaaaaa" });
    expect(az.queries[0]!.spec.parameters).toEqual([{ name: "@o", value: "fam-aaaaaaaa" }]);
    expect(az.queries[0]!.spec.query).not.toContain("fam-aaaaaaaa"); // parameterized, never concatenated
    expect([...az.docs.get("costs")!.keys()].every((id) => id.length > 10)).toBe(true);
  });

  it("audit add creates a document with an id in the audit container", async () => {
    const s = stores();
    await s.audit.add({ at: "t", action: "order.create", orderId: "fam-aaaaaaaa", userHash: "h" });
    const docs = [...az.docs.get("audit")!.values()];
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ action: "order.create", orderId: "fam-aaaaaaaa", userHash: "h" });
    expect(typeof docs[0]!.id).toBe("string");
  });

  it("refuses a bad order id before calling the SDK", async () => {
    const s = stores();
    await expect(s.orders.get("../x")).rejects.toThrow("bad path");
    await expect(s.costs.listByOrder("A B")).rejects.toThrow("bad path");
    expect(az.queries).toHaveLength(0);
  });
});

describe("cosmos accounts, settings, listByOwner and sumByOrders", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);
  const account = (over: Partial<AccountRecord> = {}): AccountRecord => ({
    id: "user-dana-1",
    email: "dana@example.com",
    firstSeen: "t1",
    lastSeen: "t1",
    orderIds: ["fam-aaaaaaaa"],
    capOverrideUsd: null,
    ...over,
  });
  const settings = (over: Partial<SettingsRecord> = {}): SettingsRecord => ({
    id: "global",
    userCapUsd: 20,
    orderCapUsd: 20,
    admins: ["noa@example.com"],
    updatedAt: "t1",
    updatedBy: null,
    ...over,
  });
  const cost = (orderId: string, usd: number) => ({
    orderId,
    at: "2026-12-01T12:00:00Z",
    kind: "claude" as const,
    model: "m",
    latencyMs: 1,
    outcome: "ok" as const,
    usd,
  });

  it("accounts: create exposes the Cosmos etag, strips system fields and stores no etag field", async () => {
    const s = stores();
    const made = await s.accounts.put(account());
    expect(made.etag).toMatch(/^e\d+$/);
    expect(Object.keys(made).filter((k) => k.startsWith("_"))).toEqual([]);
    expect(made).toMatchObject({ id: "user-dana-1", email: "dana@example.com", orderIds: ["fam-aaaaaaaa"] });
    expect(az.docs.get("accounts")!.get("user-dana-1")!.etag).toBeUndefined();
    expect(await s.accounts.get("user-dana-1")).toEqual({ ...made, profile: null });
  });

  it("accounts: a stored record without email and orderIds reads as no email and no books", async () => {
    const s = stores();
    const { email, orderIds, ...bare } = account();
    void email;
    void orderIds;
    await s.accounts.put(bare as ReturnType<typeof account>);
    expect(await s.accounts.get("user-dana-1")).toMatchObject({ email: null, orderIds: [] });
    expect((await s.accounts.list())[0]).toMatchObject({ email: null, orderIds: [] });
  });

  it("accounts: get of an unknown person (404) is null", async () => {
    expect(await stores().accounts.get("user-noa-2")).toBeNull();
  });

  it("accounts: put with the current etag replaces; the new etag differs", async () => {
    const s = stores();
    const made = await s.accounts.put(account());
    const next = await s.accounts.put({ ...made, capOverrideUsd: 40 });
    expect(next.etag).not.toBe(made.etag);
    expect((await s.accounts.get("user-dana-1"))!.capOverrideUsd).toBe(40);
  });

  it("accounts: a create that exists (409) and a replace with a stale etag (412) are ConflictError", async () => {
    const s = stores();
    const made = await s.accounts.put(account());
    await expect(s.accounts.put(account({ capOverrideUsd: 1 }))).rejects.toBeInstanceOf(ConflictError);
    await s.accounts.put({ ...made, capOverrideUsd: 40 });
    await expect(s.accounts.put({ ...made, capOverrideUsd: 50 })).rejects.toBeInstanceOf(ConflictError);
    expect((await s.accounts.get("user-dana-1"))!.capOverrideUsd).toBe(40);
  });

  it("accounts: put with an etag for a missing record (404) is NotFoundError", async () => {
    await expect(stores().accounts.put(account({ etag: "e1" }))).rejects.toBeInstanceOf(NotFoundError);
  });

  it("accounts: list queries the container and strips system fields", async () => {
    const s = stores();
    await s.accounts.put(account());
    await s.accounts.put(account({ id: "user-noa-2", email: "noa@example.com" }));
    const list = await s.accounts.list();
    expect(list.map((a) => a.id).sort()).toEqual(["user-dana-1", "user-noa-2"]);
    expect(list.every((a) => !Object.keys(a).some((k) => k.startsWith("_")) && typeof a.etag === "string")).toBe(true);
    expect(az.queries.at(-1)!.container).toBe("accounts");
    expect(az.queries.at(-1)!.spec.query).toBe("SELECT * FROM c");
  });

  it("settings: get is null before the first save; put creates, then replaces; a stale etag is ConflictError", async () => {
    const s = stores();
    expect(await s.settings.get()).toBeNull();
    const made = await s.settings.put(settings());
    expect(made.etag).toMatch(/^e\d+$/);
    expect(az.docs.get("settings")!.has("global")).toBe(true);
    expect(await s.settings.get()).toEqual(made);
    const next = await s.settings.put({ ...made, userCapUsd: 33, admins: [] });
    expect(await s.settings.get()).toMatchObject({ id: "global", userCapUsd: 33, orderCapUsd: 20, admins: [] });
    await expect(s.settings.put({ ...made, userCapUsd: 44 })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.settings.put(settings())).rejects.toBeInstanceOf(ConflictError);
    expect((await s.settings.get())!.etag).toBe(next.etag);
  });

  it("orders.listByOwner sends a parameterised @o query and returns that owner's orders without system fields", async () => {
    const s = stores();
    const into = { ...s, files: null as never } as never;
    await seedOrder(into, { id: "fam-aaaaaaaa", ownerId: "user-dana-1" });
    await seedOrder(into, { id: "fam-bbbbbbbb", ownerId: "user-noa-2" });
    const list = await s.orders.listByOwner("user-dana-1");
    expect(list.map((o) => o.id)).toEqual(["fam-aaaaaaaa"]);
    expect(list[0]!.etag).toMatch(/^e\d+$/);
    expect(Object.keys(list[0]!).filter((k) => k.startsWith("_"))).toEqual([]);
    const q = az.queries.at(-1)!;
    expect(q.container).toBe("orders");
    expect(q.spec.query).toBe("SELECT * FROM c WHERE c.ownerId = @o");
    expect(q.spec.parameters).toEqual([{ name: "@o", value: "user-dana-1" }]);
    expect(q.spec.query).not.toContain("user-dana-1");
    expect(await s.orders.listByOwner("nobody")).toEqual([]);
  });

  it("orders.findByShareToken sends a parameterised @t query, never the token in the text, and strips system fields", async () => {
    const s = stores();
    const into = { ...s, files: null as never } as never;
    const TOKEN = "T".repeat(43);
    await seedOrder(into, { id: "fam-aaaaaaaa", share: { token: TOKEN, createdAt: "2026-12-01T12:00:00.000Z" } });
    await seedOrder(into, {
      id: "fam-bbbbbbbb",
      share: { token: "U".repeat(43), createdAt: "2026-12-01T12:00:00.000Z" },
    });
    await seedOrder(into, { id: "fam-cccccccc" });
    az.queries.length = 0;
    const hit = await s.orders.findByShareToken(TOKEN);
    expect(hit?.id).toBe("fam-aaaaaaaa");
    expect(hit?.share?.token).toBe(TOKEN);
    expect(hit?.etag).toMatch(/^e\d+$/);
    expect(Object.keys(hit!).filter((k) => k.startsWith("_"))).toEqual([]);
    expect(az.queries).toHaveLength(1);
    const q = az.queries[0]!;
    expect(q.container).toBe("orders");
    expect(q.spec.query).toBe("SELECT * FROM c WHERE c.share.token = @t");
    expect(q.spec.parameters).toEqual([{ name: "@t", value: TOKEN }]);
    expect(q.spec.query).not.toContain(TOKEN);
  });

  it("orders.findByShareToken: an unknown or revoked token is null, and a hostile token stays a parameter value", async () => {
    const s = stores();
    const into = { ...s, files: null as never } as never;
    const o = await seedOrder(into, { id: "fam-aaaaaaaa", share: { token: "T".repeat(43), createdAt: "t" } });
    expect(await s.orders.findByShareToken("Z".repeat(43))).toBeNull();
    await s.orders.put({ ...o, share: null });
    expect(await s.orders.findByShareToken("T".repeat(43))).toBeNull();
    az.queries.length = 0;
    const evil = "x' OR 1=1 --";
    expect(await s.orders.findByShareToken(evil)).toBeNull();
    expect(az.queries[0]!.spec.query).not.toContain("OR 1=1");
    expect(az.queries[0]!.spec.parameters).toEqual([{ name: "@t", value: evil }]);
  });

  it("costs.sumByOrders([]) is 0 and sends no query", async () => {
    const s = stores();
    expect(await s.costs.sumByOrders([])).toBe(0);
    expect(az.queries).toHaveLength(0);
  });

  it("costs.sumByOrders sends one parameterised ARRAY_CONTAINS query and returns the sum", async () => {
    const s = stores();
    await s.costs.add(cost("fam-aaaaaaaa", 1.5));
    await s.costs.add(cost("fam-bbbbbbbb", 2));
    await s.costs.add(cost("fam-cccccccc", 100));
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa", "fam-bbbbbbbb"])).toBeCloseTo(3.5, 10);
    expect(az.queries).toHaveLength(1);
    const q = az.queries[0]!;
    expect(q.container).toBe("costs");
    expect(q.spec.query).toBe("SELECT VALUE SUM(c.usd) FROM c WHERE ARRAY_CONTAINS(@ids, c.orderId)");
    expect(q.spec.parameters).toEqual([{ name: "@ids", value: ["fam-aaaaaaaa", "fam-bbbbbbbb"] }]);
    expect(q.spec.query).not.toContain("fam-aaaaaaaa");
  });

  it("costs.sumByOrders: no matching entries, an empty result and a null result are all 0", async () => {
    const s = stores();
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBe(0);
    az.queryResult = [];
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBe(0);
    az.queryResult = [null];
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBe(0);
    az.queryResult = [{}];
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa"])).toBe(0);
  });

  it("costs.sumByOrders refuses a bad order id before any query", async () => {
    const s = stores();
    await expect(s.costs.sumByOrders(["fam-aaaaaaaa", "../x"])).rejects.toThrow("bad path");
    expect(az.queries).toHaveLength(0);
  });
});

describe("cosmos deletes used by the person erase", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);
  const cost = (orderId: string, usd: number) => ({
    orderId,
    at: "2026-12-01T12:00:00Z",
    kind: "claude" as const,
    model: "m",
    latencyMs: 1,
    outcome: "ok" as const,
    usd,
  });

  it("accounts.delete removes only that account; a missing one (404) is not an error", async () => {
    const s = stores();
    for (const id of ["u-ada", "u-bo"])
      await s.accounts.put({
        id,
        email: `${id}@example.test`,
        firstSeen: "t",
        lastSeen: "t",
        orderIds: [],
        capOverrideUsd: null,
      });
    await s.accounts.delete("u-ada");
    expect([...az.docs.get("accounts")!.keys()]).toEqual(["u-bo"]);
    await expect(s.accounts.delete("u-ada")).resolves.toBeUndefined();
  });

  it("support.delete removes only that thread; a missing one is not an error", async () => {
    const s = stores();
    const thread = (id: string): SupportThreadRecord => ({
      id,
      ownerId: "u-ada",
      ownerEmail: "ada@example.test",
      subject: "S",
      orderId: null,
      status: "open",
      createdAt: "t",
      updatedAt: "t",
      entries: [],
      customerReadAt: null,
      adminReadAt: null,
      assignee: null,
    });
    await s.support.create(thread("a".repeat(30)));
    await s.support.create(thread("b".repeat(30)));
    await s.support.delete("a".repeat(30));
    expect([...az.docs.get("support")!.keys()]).toEqual(["b".repeat(30)]);
    await expect(s.support.delete("a".repeat(30))).resolves.toBeUndefined();
  });

  it("costs.deleteByOrders queries each order's partition once, removes only those entries and returns the count", async () => {
    const s = stores();
    await s.costs.add(cost("fam-aaaaaaaa", 1));
    await s.costs.add(cost("fam-aaaaaaaa", 2));
    await s.costs.add(cost("fam-cccccccc", 4));
    az.queries.length = 0;
    expect(await s.costs.deleteByOrders(["fam-aaaaaaaa", "fam-zzzzzzzz", "fam-aaaaaaaa"])).toBe(2);
    expect([...az.docs.get("costs")!.values()].map((d) => d.orderId)).toEqual(["fam-cccccccc"]);
    expect(az.queries.map((q) => q.options.partitionKey)).toEqual(["fam-aaaaaaaa", "fam-zzzzzzzz"]);
    expect(await s.costs.deleteByOrders(["fam-aaaaaaaa"])).toBe(0);
  });

  it("costs.deleteByOrders: an entry that is already gone (404) is skipped, not counted", async () => {
    const s = stores();
    az.queryResult = [{ id: "already-gone" }];
    expect(await s.costs.deleteByOrders(["fam-aaaaaaaa"])).toBe(0);
  });

  it("costs.deleteByOrders refuses a bad order id before any query", async () => {
    const s = stores();
    await expect(s.costs.deleteByOrders(["fam-aaaaaaaa", "../x"])).rejects.toThrow("bad path");
    expect(az.queries).toHaveLength(0);
  });
});

describe("createStores / createAzureStores", () => {
  it("azure stores combine the blob file store with the cosmos stores", async () => {
    const s = createAzureStores({
      blobUrl: "http://127.0.0.1:10000/devstoreaccount1",
      cosmosEndpoint: "http://127.0.0.1:8081",
      cosmosDatabase: "db1",
      credential: cred,
    });
    await s.files.put("work", "fam-aaaaaaaa", "a.json", enc("1"), "application/json");
    await s.audit.add({ at: "t", action: "a", orderId: null, userHash: null });
    expect(az.containers.get("work")!.has("fam-aaaaaaaa/a.json")).toBe(true);
    expect(az.docs.get("audit")!.size).toBe(1);
    expect(az.cosmosArgs[0]!.database).toBe("db1");
  });

  it("STORE=azure builds from the settings, the default database familybook and the managed identity client id", () => {
    const s = createStores({
      STORE: "azure",
      STORAGE_BLOB_URL: "http://127.0.0.1:10000/devstoreaccount1",
      COSMOS_ENDPOINT: "http://127.0.0.1:8081",
      AZURE_CLIENT_ID: "client-1",
    });
    expect(Object.keys(s).sort()).toEqual([
      "accounts",
      "audit",
      "books",
      "catalog",
      "codes",
      "costs",
      "files",
      "orders",
      "sessions",
      "settings",
      "support",
      "waitlist",
    ]);
    expect(az.docs.has("waitlist")).toBe(true);
    expect(az.cosmosArgs[0]!.database).toBe("familybook");
    expect(az.credentialArgs).toEqual([{ managedIdentityClientId: "client-1" }]);
  });

  it("names the missing setting", () => {
    expect(() => createStores({ STORE: "azure", COSMOS_ENDPOINT: "http://127.0.0.1:8081" })).toThrow(
      "missing setting STORAGE_BLOB_URL",
    );
    expect(() => createStores({ STORE: "azure", STORAGE_BLOB_URL: "http://127.0.0.1:10000" })).toThrow(
      "missing setting COSMOS_ENDPOINT",
    );
    expect(() => createStores({ STORE: "azure", STORAGE_BLOB_URL: "", COSMOS_ENDPOINT: "x" })).toThrow(
      "missing setting STORAGE_BLOB_URL",
    );
  });

  it("an unknown STORE is an error naming the setting; fs is the default", () => {
    expect(() => createStores({ STORE: "s3" })).toThrow("bad setting STORE");
    expect(() => createStores({ STORE: "fs", STORE_FS_ROOT: "/nonexistent-never-created/x" })).not.toThrow();
  });
});

describe("book stores on the Azure fakes", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);
  const blob = () => createBlobFileStore("http://127.0.0.1:10000/devstoreaccount1", cred);

  it("cosmos books: container books, create, get, optimistic put, delete, list", async () => {
    const s = stores();
    const made = await s.books.create(bookRecord("purim"));
    expect(made.etag).toMatch(/^e\d+$/);
    expect([...az.docs.keys()]).toContain("books");
    expect(az.docs.get("books")?.get("purim")?.etag).toBeUndefined();
    await expect(s.books.create(bookRecord("purim"))).rejects.toBeInstanceOf(ConflictError);
    const next = await s.books.put({ ...made, title: "Purim" });
    expect(next.title).toBe("Purim");
    await expect(s.books.put({ ...made, title: "Stale" })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.books.put({ ...next, etag: undefined })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.books.put({ ...next, id: "esther" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await s.books.list()).map((b) => b.id)).toEqual(["purim"]);
    expect(await s.books.get("none")).toBeNull();
    await s.books.delete("purim");
    await expect(s.books.delete("purim")).resolves.toBeUndefined();
    expect(await s.books.get("purim")).toBeNull();
  });

  it("cosmos books: a missing container lists as empty, reads as none, and a bad id is refused", async () => {
    const s = stores();
    az.fail = { op: "queryMissing", code: 404 };
    expect(await s.books.list()).toEqual([]);
    az.fail = null;
    expect(await s.books.get("none")).toBeNull();
    await expect(s.books.get("../x")).rejects.toThrow("bad id");
    az.fail = { op: "queryMissing", code: 500 };
    await expect(s.books.list()).rejects.toThrow("status 500");
  });

  it("blob: container books, blob names <bookId>/<path>; a missing container lists as empty", async () => {
    const s = blob();
    await s.put("books", "purim", "v/1.0.0/book.json", enc("{}"), "application/json");
    expect([...az.containers.keys()]).toEqual(["books"]);
    expect([...(az.containers.get("books")?.keys() ?? [])]).toEqual(["purim/v/1.0.0/book.json"]);
    expect((await s.list("books", "purim", "v/")).map((f) => f.path)).toEqual(["v/1.0.0/book.json"]);
    az.fail = { op: "listMissing", code: 404 };
    expect(await s.list("books", "purim")).toEqual([]);
    az.fail = { op: "listMissing", code: 500 };
    await expect(s.list("books", "purim")).rejects.toThrow("status 500");
  });

  it("cosmos costs take a 45-character book- id and refuse a 41-character plain id; blob files refuse 45", async () => {
    const s = stores();
    const id = `book-${"a".repeat(40)}`;
    await s.costs.add({ orderId: id, at: "t", kind: "claude", model: null, latencyMs: null, outcome: "ok", usd: 1 });
    expect((await s.costs.listByOrder(id)).length).toBe(1);
    await expect(
      s.costs.add({
        orderId: "a".repeat(41),
        at: "t",
        kind: "claude",
        model: null,
        latencyMs: null,
        outcome: "ok",
        usd: 1,
      }),
    ).rejects.toThrow("bad path");
    await expect(s.costs.listByOrder("a".repeat(41))).rejects.toThrow("bad path");
    await expect(s.costs.sumByOrders(["a".repeat(41)])).rejects.toThrow("bad path");
    await expect(blob().list("books", id)).rejects.toThrow("bad path");
  });

  it("blob deleteOrder never touches the books container", async () => {
    const s = blob();
    await s.put("books", "fam-aaaaaaaa", "pool/images/p1.jpg", PNG, "image/jpeg");
    await s.put("work", "fam-aaaaaaaa", "a.json", enc("1"), "application/json");
    await s.deleteOrder("fam-aaaaaaaa");
    expect([...(az.containers.get("books")?.keys() ?? [])]).toEqual(["fam-aaaaaaaa/pool/images/p1.jpg"]);
    expect(az.containers.get("work")?.size).toBe(0);
  });

  it("a missing container of any other area is an error, not an empty list", async () => {
    const s = blob();
    az.fail = { op: "listMissing", code: 404 };
    await expect(s.list("photos", "fam-aaaaaaaa")).rejects.toThrow("status 404");
    await expect(s.list("work", "fam-aaaaaaaa")).rejects.toThrow("status 404");
  });
});

describe("cosmos support store", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);
  const thread = (id: string, over: Partial<SupportThreadRecord> = {}): SupportThreadRecord => ({
    id,
    ownerId: "user-dana-1",
    ownerEmail: "dana@example.com",
    subject: "S",
    orderId: null,
    status: "open",
    createdAt: "2026-12-01T12:00:00.000Z",
    updatedAt: "2026-12-01T12:00:00.000Z",
    entries: [
      { id: "e1", at: "2026-12-01T12:00:00.000Z", kind: "customer", authorId: null, authorEmail: null, body: "hello" },
    ],
    customerReadAt: null,
    adminReadAt: null,
    assignee: null,
    ...over,
  });
  const A = "a".repeat(30);
  const B = "b".repeat(30);

  it("create exposes the Cosmos etag, strips the system fields and stores no etag field, in the support container", async () => {
    const s = stores();
    const made = await s.support.create(thread(A));
    expect(made.etag).toMatch(/^e\d+$/);
    expect(Object.keys(made).filter((k) => k.startsWith("_"))).toEqual([]);
    expect(made).toMatchObject({ id: A, ownerId: "user-dana-1", subject: "S" });
    expect(az.docs.get("support")!.get(A)!.etag).toBeUndefined();
    expect(await s.support.get(A)).toEqual(made);
  });

  it("get of an unknown thread (404) is null", async () => {
    expect(await stores().support.get(A)).toBeNull();
  });

  it("a create that exists (409) and a replace with a stale etag (412) are ConflictError; the thread keeps the newer text", async () => {
    const s = stores();
    const made = await s.support.create(thread(A));
    await expect((async () => s.support.create(thread(A)))()).rejects.toBeInstanceOf(ConflictError);
    const next = await s.support.put({ ...made, subject: "new" });
    expect(next.etag).not.toBe(made.etag);
    await expect((async () => s.support.put({ ...made, subject: "stale" }))()).rejects.toBeInstanceOf(ConflictError);
    expect((await s.support.get(A))!.subject).toBe("new");
  });

  it("put without an etag, or with an etag for a missing thread (404), is NotFoundError", async () => {
    const s = stores();
    await expect((async () => s.support.put(thread(A)))()).rejects.toBeInstanceOf(NotFoundError);
    await expect((async () => s.support.put(thread(B, { etag: "e1" })))()).rejects.toBeInstanceOf(NotFoundError);
  });

  it("listByOwner sends a parameterized @o query (the owner id is never in the query text) and returns only that owner's threads", async () => {
    const s = stores();
    await s.support.create(thread(A));
    await s.support.create(thread(B, { ownerId: "user-noa-2" }));
    az.queries.length = 0;
    const mine = await s.support.listByOwner("user-dana-1");
    expect(mine.map((t) => t.id)).toEqual([A]);
    expect(Object.keys(mine[0]!).filter((k) => k.startsWith("_"))).toEqual([]);
    expect(az.queries).toHaveLength(1);
    expect(az.queries[0]!.container).toBe("support");
    expect(az.queries[0]!.spec.query).toBe("SELECT * FROM c WHERE c.ownerId = @o");
    expect(az.queries[0]!.spec.parameters).toEqual([{ name: "@o", value: "user-dana-1" }]);
    expect(az.queries[0]!.spec.query).not.toContain("user-dana-1");
    // an owner id that looks like SQL is only ever a parameter value
    az.queries.length = 0;
    expect(await s.support.listByOwner("x' OR 1=1 --")).toEqual([]);
    expect(az.queries[0]!.spec.query).toBe("SELECT * FROM c WHERE c.ownerId = @o");
    expect(az.queries[0]!.spec.parameters[0].value).toBe("x' OR 1=1 --");
  });

  it("listAll queries the whole container and strips system fields", async () => {
    const s = stores();
    await s.support.create(thread(A));
    await s.support.create(thread(B, { ownerId: "user-noa-2" }));
    az.queries.length = 0;
    const all = await s.support.listAll();
    expect(all.map((t) => t.id).sort()).toEqual([A, B]);
    expect(az.queries[0]).toMatchObject({ container: "support", spec: { query: "SELECT * FROM c" } });
    for (const t of all) expect(Object.keys(t).filter((k) => k.startsWith("_"))).toEqual([]);
  });
});

describe("cosmos codes, sessions and accounts.findByEmail", () => {
  const stores = () => createCosmosStores("http://127.0.0.1:8081", "familybook", cred);
  const later = () => new Date(Date.now() + 600_000).toISOString();
  const earlier = () => new Date(Date.now() - 1_000).toISOString();
  const CODE_ID = "c-" + "a".repeat(64);
  const code = (over: Partial<LoginCodeRecord> = {}): LoginCodeRecord => ({
    id: CODE_ID,
    codeHash: "h1",
    salt: "s1",
    expiresAt: later(),
    tries: 0,
    ttl: 600,
    ...over,
  });
  const rate = (over: Partial<RateRecord> = {}): RateRecord => ({
    id: "r-email-" + "b".repeat(64),
    hits: [new Date().toISOString()],
    expiresAt: later(),
    ttl: 3600,
    ...over,
  });
  const SID = "d".repeat(64);
  const session = (over: Partial<SessionRecord> = {}): SessionRecord => ({
    id: SID,
    userId: "user-dana-1",
    email: "dana@example.com",
    createdAt: new Date().toISOString(),
    expiresAt: later(),
    ttl: 2_592_000,
    ...over,
  });
  const account = (over: Partial<AccountRecord> = {}): AccountRecord => ({
    id: "user-dana-1",
    email: "dana@example.com",
    firstSeen: "2026-01-01T00:00:00.000Z",
    lastSeen: "t1",
    orderIds: [],
    capOverrideUsd: null,
    ...over,
  });

  it("codes: create stores the record with its ttl in the codes container and exposes the etag; get reads it back", async () => {
    const s = stores();
    const made = await s.codes.put(code());
    expect(made.etag).toMatch(/^e\d+$/);
    expect(Object.keys(made).filter((k) => k.startsWith("_"))).toEqual([]);
    const doc = az.docs.get("codes")!.get(CODE_ID)!;
    expect(doc.ttl).toBe(600);
    expect(doc.etag).toBeUndefined();
    expect(await s.codes.get(CODE_ID)).toEqual(made);
    expect(await s.codes.get("c-" + "f".repeat(64))).toBeNull();
  });

  it("codes: replace with the read etag; a stale etag and a create that exists are ConflictError", async () => {
    const s = stores();
    const made = await s.codes.put(code());
    const next = await s.codes.put({ ...made, tries: 1 });
    expect(next.etag).not.toBe(made.etag);
    await expect(s.codes.put({ ...made, tries: 2 })).rejects.toBeInstanceOf(ConflictError);
    await expect(s.codes.put(code({ codeHash: "h2" }))).rejects.toBeInstanceOf(ConflictError);
    expect(await s.codes.get(CODE_ID)).toMatchObject({ tries: 1, codeHash: "h1" });
  });

  it("codes and rate records: an expired record reads as null, and a create over it (ttl not yet run) replaces it", async () => {
    const s = stores();
    await s.codes.put(code({ expiresAt: earlier() }));
    await s.codes.put(rate({ expiresAt: earlier() }));
    expect(await s.codes.get(CODE_ID)).toBeNull();
    expect(await s.codes.get(rate().id)).toBeNull();
    const fresh = await s.codes.put(code({ codeHash: "h2" }));
    expect(await s.codes.get(CODE_ID)).toMatchObject({ codeHash: "h2", etag: fresh.etag });
    const r = await s.codes.put(rate({ hits: ["x"] }));
    expect(await s.codes.get(r.id)).toMatchObject({ hits: ["x"] });
  });

  it("codes: delete removes the record and ignores a missing one", async () => {
    const s = stores();
    await s.codes.put(code());
    await s.codes.delete(CODE_ID);
    expect(az.docs.get("codes")!.has(CODE_ID)).toBe(false);
    await expect(s.codes.delete(CODE_ID)).resolves.toBeUndefined();
  });

  it("sessions: create stores the record with its ttl in the sessions container; get returns it without an etag", async () => {
    const s = stores();
    const want = session();
    const made = await s.sessions.create(want);
    expect(made).toEqual(want);
    expect(az.docs.get("sessions")!.get(SID)!.ttl).toBe(2_592_000);
    expect(await s.sessions.get(SID)).toEqual(want);
    await expect(s.sessions.create(session())).rejects.toBeInstanceOf(ConflictError);
    expect(await s.sessions.get("e".repeat(64))).toBeNull();
  });

  it("sessions: an expired session reads as null; delete ignores a missing one", async () => {
    const s = stores();
    await s.sessions.create(session({ expiresAt: earlier() }));
    expect(await s.sessions.get(SID)).toBeNull();
    await s.sessions.delete(SID);
    expect(az.docs.get("sessions")!.has(SID)).toBe(false);
    await expect(s.sessions.delete(SID)).resolves.toBeUndefined();
  });

  it("sessions.deleteByUser sends a parameterised c.userId query, deletes that user's sessions and returns how many", async () => {
    const s = stores();
    await s.sessions.create(session({ id: "1".repeat(64) }));
    await s.sessions.create(session({ id: "2".repeat(64), expiresAt: earlier() }));
    await s.sessions.create(session({ id: "3".repeat(64), userId: "user-noa-2", email: "noa@example.com" }));
    az.queries.length = 0;
    expect(await s.sessions.deleteByUser("user-dana-1")).toBe(2);
    expect(az.queries).toHaveLength(1);
    const q = az.queries[0]!;
    expect(q.container).toBe("sessions");
    expect(q.spec.query).toBe("SELECT c.id FROM c WHERE c.userId = @u");
    expect(q.spec.parameters).toEqual([{ name: "@u", value: "user-dana-1" }]);
    expect(q.spec.query).not.toContain("user-dana-1");
    expect([...az.docs.get("sessions")!.keys()]).toEqual(["3".repeat(64)]);
    expect(await s.sessions.deleteByUser("user-dana-1")).toBe(0);
  });

  it("accounts.findByEmail sends a parameterised LOWER(c.email) = @e query with the lower-cased email", async () => {
    const s = stores();
    await s.accounts.put(account({ email: "Dana@Example.com" }));
    await s.accounts.put(account({ id: "user-noa-2", email: "noa@example.com" }));
    await s.accounts.put(account({ id: "user-old-3", email: null }));
    az.queries.length = 0;
    expect((await s.accounts.findByEmail!("DANA@example.COM"))?.id).toBe("user-dana-1");
    expect(az.queries).toHaveLength(1);
    const q = az.queries[0]!;
    expect(q.container).toBe("accounts");
    expect(q.spec.query).toBe("SELECT * FROM c WHERE LOWER(c.email) = @e");
    expect(q.spec.parameters).toEqual([{ name: "@e", value: "dana@example.com" }]);
    expect(q.spec.query).not.toContain("dana");
    expect(await s.accounts.findByEmail!("nobody@example.com")).toBeNull();
  });

  it("accounts.findByEmail picks the account with the most orderIds, then the earliest firstSeen", async () => {
    const s = stores();
    await s.accounts.put(account({ id: "user-a", firstSeen: "2026-01-01T00:00:00.000Z", orderIds: ["fam-aaaaaaaa"] }));
    await s.accounts.put(
      account({
        id: "user-b",
        email: "DANA@example.com",
        firstSeen: "2026-03-01T00:00:00.000Z",
        orderIds: ["fam-bbbbbbbb", "fam-cccccccc"],
      }),
    );
    await s.accounts.put(
      account({ id: "user-c", firstSeen: "2026-02-01T00:00:00.000Z", orderIds: ["fam-dddddddd", "fam-eeeeeeee"] }),
    );
    const hit = await s.accounts.findByEmail!("dana@example.com");
    expect(hit?.id).toBe("user-c");
    expect(Object.keys(hit!).filter((k) => k.startsWith("_"))).toEqual([]);
  });

  it("refuses bad code and session ids before calling the SDK", async () => {
    const s = stores();
    for (const id of ["../x", "A", "", "a/b", "a".repeat(81)]) {
      await expect(s.codes.get(id)).rejects.toThrow("bad id");
      await expect(s.codes.put(code({ id }))).rejects.toThrow("bad id");
      await expect(s.codes.delete(id)).rejects.toThrow("bad id");
      await expect(s.sessions.get(id)).rejects.toThrow("bad id");
      await expect(s.sessions.create(session({ id }))).rejects.toThrow("bad id");
      await expect(s.sessions.delete(id)).rejects.toThrow("bad id");
    }
    expect(az.docs.get("codes")?.size ?? 0).toBe(0);
    expect(az.docs.get("sessions")?.size ?? 0).toBe(0);
  });
});

describe("cosmos waitlist store", () => {
  const store = () => {
    const s = createCosmosStores("http://127.0.0.1:8081", "db1", cred).waitlist;
    if (!s) throw new Error("no waitlist store");
    return s;
  };
  const row = (hex: string, at: string) => ({
    id: `w-${hex.repeat(64)}`,
    email: `${hex}@example.com`,
    stage: "email" as const,
    submitted_at: at,
    list_id: "family-books-2027",
    variant: "a",
    tokenHash: null,
    tokenExpiresAt: null,
  });

  it("rows create, replace with the etag, page newest first and delete", async () => {
    const s = store();
    const first = await s.putRow(row("a", "2026-12-01T10:00:00.000Z"));
    await s.putRow(row("b", "2026-12-01T11:00:00.000Z"));
    await expect(s.putRow(row("a", "2026-12-01T12:00:00.000Z"))).rejects.toThrow("conflict");
    await s.putRow({ ...first, variant: "b" });
    await expect(s.putRow({ ...first, variant: "a" })).rejects.toThrow("conflict");
    const page = await s.listRows("family-books-2027", { limit: 1, cursor: null });
    expect(page?.rows.map((r) => r.email)).toEqual(["b@example.com"]);
    const rest = await s.listRows("family-books-2027", { limit: 1, cursor: page?.next ?? null });
    expect(rest?.rows.map((r) => r.email)).toEqual(["a@example.com"]);
    expect(rest?.next).toBeNull();
    expect(await s.listRows("family-books-2027", { limit: 1, cursor: "nonsense" })).toBeNull();
    expect(await s.deleteRow(first.id)).toBe(true);
    expect(await s.deleteRow(first.id)).toBe(false);
    await expect(s.getRow("../x")).rejects.toThrow("bad id");
  });

  it("the counter is created once and then incremented", async () => {
    const s = store();
    const c = {
      id: "v-family-books-2027-a-2026-12-01",
      list_id: "family-books-2027",
      variant: "a",
      day: "2026-12-01",
    };
    await s.incrementCounter(c);
    await s.incrementCounter(c);
    expect((await s.listCounters("family-books-2027")).map((x) => x.count)).toEqual([2]);
    expect((await s.listRows("family-books-2027"))?.rows).toEqual([]);
  });
});
