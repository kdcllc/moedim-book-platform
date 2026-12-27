// biome-ignore-all lint/style/useNamingConvention: constant-case fixtures, Azure SDK and wire field names
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import {
  ConflictError,
  type CostEntry,
  NotFoundError,
  type OrderRecord,
  type SupportThreadRecord,
} from "../src/ports.js";
import { cleanTempRoots, dec, enc, JPG, PNG, seedOrder, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const fresh = () => {
  const root = tempRoot();
  return { root, s: createFsStores(root) };
};

describe("fs order store", () => {
  it("create assigns an etag; get returns the record; an unknown id is null", async () => {
    const { s } = fresh();
    const o = await seedOrder(s, { id: "fam-aaaaaaaa" });
    expect(o.etag).toBeTruthy();
    const got = await s.orders.get("fam-aaaaaaaa");
    expect(got).toEqual(o);
    expect(await s.orders.get("fam-bbbbbbbb")).toBeNull();
  });

  it("a repeat create conflicts", async () => {
    const { s } = fresh();
    await seedOrder(s, { id: "fam-aaaaaaaa" });
    await expect(seedOrder(s, { id: "fam-aaaaaaaa" })).rejects.toBeInstanceOf(ConflictError);
  });

  it("put saves and renews the etag; a stale etag is a ConflictError and changes nothing", async () => {
    const { s } = fresh();
    const o = await seedOrder(s, { id: "fam-aaaaaaaa" });
    const a = await s.orders.put({ ...o, step: "family" });
    expect(a.etag).not.toBe(o.etag);
    await expect(s.orders.put({ ...o, step: "photos" })).rejects.toBeInstanceOf(ConflictError);
    expect((await s.orders.get("fam-aaaaaaaa"))!.step).toBe("family");
    await expect(s.orders.put({ ...a, etag: undefined })).rejects.toBeInstanceOf(ConflictError);
  });

  it("put of a missing order is NotFoundError", async () => {
    const { s } = fresh();
    const o: OrderRecord = { ...(await seedOrder(fresh().s, { id: "fam-aaaaaaaa" })) };
    await expect(s.orders.put(o)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("two concurrent puts with the same etag: exactly one wins, one ConflictError", async () => {
    const { s } = fresh();
    const o = await seedOrder(s, { id: "fam-aaaaaaaa" });
    const results = await Promise.allSettled([
      s.orders.put({ ...o, step: "family" }),
      s.orders.put({ ...o, step: "photos" }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.reason).toBeInstanceOf(ConflictError);
    const winner = (ok[0] as PromiseFulfilledResult<OrderRecord>).value;
    expect((await s.orders.get("fam-aaaaaaaa"))!.step).toBe(winner.step);
  });

  it("delete removes the record and is silent for an unknown one", async () => {
    const { s } = fresh();
    await seedOrder(s, { id: "fam-aaaaaaaa" });
    await s.orders.delete("fam-aaaaaaaa");
    expect(await s.orders.get("fam-aaaaaaaa")).toBeNull();
    await expect(s.orders.delete("fam-aaaaaaaa")).resolves.toBeUndefined();
  });
});

describe("fs file store", () => {
  it("put returns the stored file; get returns bytes and the given content type (also for odd extensions)", async () => {
    const { s } = fresh();
    const f = await s.files.put("photos", "fam-aaaaaaaa", "ima/1.png", PNG, "image/png");
    expect(f).toMatchObject({ path: "ima/1.png", size: PNG.length, contentType: "image/png" });
    expect(Date.parse(f.modifiedAt)).not.toBeNaN();
    const got = await s.files.get("photos", "fam-aaaaaaaa", "ima/1.png");
    expect(got!.bytes).toEqual(PNG);
    expect(got!.file.contentType).toBe("image/png");
    await s.files.put("work", "fam-aaaaaaaa", "notes.dat", enc("hi"), "text/x-special");
    expect((await s.files.get("work", "fam-aaaaaaaa", "notes.dat"))!.file.contentType).toBe("text/x-special");
  });

  it("get of a missing file is null; a put overwrites", async () => {
    const { s } = fresh();
    expect(await s.files.get("work", "fam-aaaaaaaa", "none.json")).toBeNull();
    await s.files.put("work", "fam-aaaaaaaa", "a.json", enc("1"), "application/json");
    await s.files.put("work", "fam-aaaaaaaa", "a.json", enc("22"), "application/json");
    expect(dec((await s.files.get("work", "fam-aaaaaaaa", "a.json"))!.bytes)).toBe("22");
  });

  it("content type falls back to the extension when no sidecar exists", async () => {
    const { root, s } = fresh();
    const dir = path.join(root, "files", "pdf", "fam-aaaaaaaa");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "book.pdf"), "%PDF");
    writeFileSync(path.join(dir, "blob.bin"), "x");
    expect((await s.files.get("pdf", "fam-aaaaaaaa", "book.pdf"))!.file.contentType).toBe("application/pdf");
    expect((await s.files.get("pdf", "fam-aaaaaaaa", "blob.bin"))!.file.contentType).toBe("application/octet-stream");
    const listed = await s.files.list("pdf", "fam-aaaaaaaa");
    expect(Object.fromEntries(listed.map((f) => [f.path, f.contentType]))).toEqual({
      "blob.bin": "application/octet-stream",
      "book.pdf": "application/pdf",
    });
  });

  it("list returns everything sorted, a directory prefix narrows it, an unknown prefix or order is empty", async () => {
    const { s } = fresh();
    for (const p of ["sheets/ima.png", "sheets/abba.png", "state.json", "images/p3.png"])
      await s.files.put("work", "fam-aaaaaaaa", p, PNG, "image/png");
    expect((await s.files.list("work", "fam-aaaaaaaa")).map((f) => f.path)).toEqual([
      "images/p3.png",
      "sheets/abba.png",
      "sheets/ima.png",
      "state.json",
    ]);
    expect((await s.files.list("work", "fam-aaaaaaaa", "sheets/")).map((f) => f.path)).toEqual([
      "sheets/abba.png",
      "sheets/ima.png",
    ]);
    expect((await s.files.list("work", "fam-aaaaaaaa", "sheets")).map((f) => f.path)).toEqual([
      "sheets/abba.png",
      "sheets/ima.png",
    ]);
    expect(await s.files.list("work", "fam-aaaaaaaa", "nothing/")).toEqual([]);
    expect(await s.files.list("work", "fam-bbbbbbbb")).toEqual([]);
  });

  it("list with a file prefix returns that file", async () => {
    const { s } = fresh();
    await s.files.put("pdf", "fam-aaaaaaaa", "book.pdf", enc("%PDF"), "application/pdf");
    await s.files.put("pdf", "fam-aaaaaaaa", "other.pdf", enc("%PDF"), "application/pdf");
    const hit = await s.files.list("pdf", "fam-aaaaaaaa", "book.pdf");
    expect(hit.map((f) => f.path)).toEqual(["book.pdf"]);
    expect(hit[0]!.contentType).toBe("application/pdf");
    expect(hit[0]!.size).toBe(4);
  });

  it("real files named *.tmp and *.ctype are stored and listed; the adapter's own temp and sidecar files are not", async () => {
    const { root, s } = fresh();
    await s.files.put("work", "fam-aaaaaaaa", "draft.tmp", enc("a"), "text/plain");
    await s.files.put("work", "fam-aaaaaaaa", "notes.ctype", enc("b"), "text/plain");
    await s.files.put("work", "fam-aaaaaaaa", "x.json", enc("{}"), "application/json");
    expect((await s.files.list("work", "fam-aaaaaaaa")).map((f) => f.path)).toEqual([
      "draft.tmp",
      "notes.ctype",
      "x.json",
    ]);
    expect(dec((await s.files.get("work", "fam-aaaaaaaa", "draft.tmp"))!.bytes)).toBe("a");
    // the sidecars exist on disk but never show
    expect(
      readdirSync(path.join(root, "files", "work", "fam-aaaaaaaa")).some(
        (n) => n.startsWith("~") && n.endsWith(".ctype"),
      ),
    ).toBe(true);
  });

  it("delete removes the file and its content type; a missing file is not an error", async () => {
    const { root, s } = fresh();
    await s.files.put("work", "fam-aaaaaaaa", "a.json", enc("1"), "application/json");
    await s.files.delete("work", "fam-aaaaaaaa", "a.json");
    expect(await s.files.get("work", "fam-aaaaaaaa", "a.json")).toBeNull();
    expect(readdirSync(path.join(root, "files", "work", "fam-aaaaaaaa"))).toEqual([]);
    await expect(s.files.delete("work", "fam-aaaaaaaa", "a.json")).resolves.toBeUndefined();
  });

  it("deleteOrder removes every area of that order and no other order", async () => {
    const { s } = fresh();
    for (const area of ["photos", "work", "orders", "pdf"] as const) {
      await s.files.put(area, "fam-aaaaaaaa", "a.png", JPG, "image/jpeg");
      await s.files.put(area, "fam-bbbbbbbb", "a.png", JPG, "image/jpeg");
    }
    await s.files.deleteOrder("fam-aaaaaaaa");
    for (const area of ["photos", "work", "orders", "pdf"] as const) {
      expect(await s.files.list(area, "fam-aaaaaaaa")).toEqual([]);
      expect(await s.files.list(area, "fam-bbbbbbbb")).toHaveLength(1);
    }
    await expect(s.files.deleteOrder("fam-cccccccc")).resolves.toBeUndefined();
  });

  it("areas are separate", async () => {
    const { s } = fresh();
    await s.files.put("work", "fam-aaaaaaaa", "a.json", enc("w"), "application/json");
    expect(await s.files.get("orders", "fam-aaaaaaaa", "a.json")).toBeNull();
  });
});

describe("fs cost and audit logs", () => {
  const entry = (n: number, over: Partial<CostEntry> = {}): CostEntry => ({
    orderId: "fam-aaaaaaaa",
    at: `2026-12-01T12:00:0${n}Z`,
    kind: "claude",
    model: "m",
    inputTokens: n,
    outputTokens: 1,
    latencyMs: 5,
    outcome: "ok",
    usd: 0.5 * n,
    ...over,
  });

  it("appends entries in order and lists them per order", async () => {
    const { s } = fresh();
    expect(await s.costs.listByOrder("fam-aaaaaaaa")).toEqual([]);
    await s.costs.add(entry(1));
    await s.costs.add(entry(2, { kind: "image", images: 1, inputTokens: undefined, model: null }));
    await s.costs.add(entry(3, { orderId: "fam-bbbbbbbb" }));
    const mine = await s.costs.listByOrder("fam-aaaaaaaa");
    expect(mine.map((e) => e.usd)).toEqual([0.5, 1]);
    expect(mine[1]).toMatchObject({ kind: "image", images: 1, model: null });
    expect(await s.costs.listByOrder("fam-bbbbbbbb")).toHaveLength(1);
  });

  it("audit entries are appended one JSON line each", async () => {
    const { root, s } = fresh();
    await s.audit.add({ at: "t1", action: "order.create", orderId: "fam-aaaaaaaa", userHash: "h" });
    await s.audit.add({ at: "t2", action: "order.delete", orderId: "fam-aaaaaaaa", userHash: "h" });
    const lines = readFileSync(path.join(root, "audit.jsonl"), "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).action)).toEqual(["order.create", "order.delete"]);
  });
});

describe("fs deletes used by the person erase", () => {
  const cost = (orderId: string, usd: number) => ({
    orderId,
    at: "2026-12-01T12:00:00Z",
    kind: "claude" as const,
    model: "m",
    latencyMs: 1,
    outcome: "ok" as const,
    usd,
  });

  it("accounts.delete removes only that account and is silent for a missing one", async () => {
    const { s } = fresh();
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
    expect(await s.accounts.get("u-ada")).toBeNull();
    expect(await s.accounts.get("u-bo")).not.toBeNull();
    await expect(s.accounts.delete("u-ada")).resolves.toBeUndefined();
  });

  it("support.delete removes only that thread and is silent for a missing or malformed id", async () => {
    const { s } = fresh();
    const thread = (id: string): SupportThreadRecord => ({
      id,
      ownerId: "u-ada",
      ownerEmail: "ada@example.test",
      subject: "S",
      orderId: null,
      status: "open",
      createdAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
      entries: [],
      customerReadAt: null,
      adminReadAt: null,
      assignee: null,
    });
    const a = "a".repeat(30);
    const b = "b".repeat(30);
    await s.support.create(thread(a));
    await s.support.create(thread(b));
    await s.support.delete(a);
    expect((await s.support.listByOwner("u-ada")).map((t) => t.id)).toEqual([b]);
    await expect(s.support.delete(a)).resolves.toBeUndefined();
    await expect(s.support.delete("../x")).resolves.toBeUndefined();
  });

  it("costs.deleteByOrders removes only the given orders, counts each entry once and ignores missing ids", async () => {
    const { s } = fresh();
    await s.costs.add(cost("fam-aaaaaaaa", 1));
    await s.costs.add(cost("fam-aaaaaaaa", 2));
    await s.costs.add(cost("fam-bbbbbbbb", 3));
    await s.costs.add(cost("fam-cccccccc", 4));
    const ids = ["fam-aaaaaaaa", "fam-bbbbbbbb", "fam-aaaaaaaa", "fam-zzzzzzzz"];
    expect(await s.costs.deleteByOrders(ids)).toBe(3);
    expect(await s.costs.sumByOrders(["fam-aaaaaaaa", "fam-bbbbbbbb"])).toBe(0);
    expect(await s.costs.listByOrder("fam-cccccccc")).toHaveLength(1);
    expect(await s.costs.deleteByOrders(ids)).toBe(0);
    expect(await s.costs.deleteByOrders([])).toBe(0);
  });

  it("costs.deleteByOrders refuses a bad id before removing anything", async () => {
    const { s } = fresh();
    await s.costs.add(cost("fam-aaaaaaaa", 1));
    await expect(s.costs.deleteByOrders(["fam-aaaaaaaa", "../x"])).rejects.toThrow("bad path");
    expect(await s.costs.listByOrder("fam-aaaaaaaa")).toHaveLength(1);
  });
});

describe("fs path safety: refused before any I/O", () => {
  const bad = [
    "../x.json",
    "a/../b.json",
    "/etc/passwd",
    "a//b.json",
    "./a.json",
    "",
    "a b.json",
    "a\\b.json",
    "a/",
    "~tmp.json",
    "..",
    "a/..",
  ];

  it("rejects bad file paths for put, get, list prefix and delete without touching the disk", async () => {
    const { root, s } = fresh();
    for (const p of bad) {
      await expect(s.files.put("work", "fam-aaaaaaaa", p, PNG, "image/png"), `put ${p}`).rejects.toThrow("bad path");
      await expect(s.files.get("work", "fam-aaaaaaaa", p), `get ${p}`).rejects.toThrow("bad path");
      await expect(s.files.delete("work", "fam-aaaaaaaa", p), `delete ${p}`).rejects.toThrow("bad path");
    }
    for (const p of ["../x", "/abs", "a//b", ".."])
      await expect(s.files.list("work", "fam-aaaaaaaa", p), `list ${p}`).rejects.toThrow("bad path");
    expect(readdirSync(root)).toEqual([]); // nothing was created
  });

  it("rejects bad order ids and areas in every store", async () => {
    const { root, s } = fresh();
    for (const id of ["../x", "/abs", "FAM-1", "", "a b", "-lead", "x".repeat(41), "a/b"]) {
      await expect(s.files.put("work", id, "a.json", PNG, "x"), id).rejects.toThrow("bad path");
      await expect(s.files.list("work", id), id).rejects.toThrow("bad path");
      await expect(s.files.deleteOrder(id), id).rejects.toThrow("bad path");
      await expect(s.orders.get(id), id).rejects.toThrow("bad path");
      await expect(s.orders.delete(id), id).rejects.toThrow("bad path");
      await expect(s.costs.listByOrder(id), id).rejects.toThrow("bad path");
      await expect(
        s.costs.add({ orderId: id, at: "t", kind: "claude", model: null, latencyMs: null, outcome: "ok", usd: 0 }),
        id,
      ).rejects.toThrow("bad path");
    }
    await expect(s.files.put("secrets" as never, "fam-aaaaaaaa", "a.json", PNG, "x")).rejects.toThrow("bad path");
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("fs order store: findByShareToken", () => {
  const TOKEN = "S".repeat(43);

  it("finds the order that holds the token; unknown, revoked and share-less orders are not found", async () => {
    const { s } = fresh();
    await seedOrder(s, { id: "fam-aaaaaaaa" });
    const b = await seedOrder(s, { id: "fam-bbbbbbbb", share: { token: TOKEN, createdAt: "t" } });
    expect((await s.orders.findByShareToken(TOKEN))?.id).toBe("fam-bbbbbbbb");
    expect(await s.orders.findByShareToken("R".repeat(43))).toBeNull();
    await s.orders.put({ ...b, share: null });
    expect(await s.orders.findByShareToken(TOKEN)).toBeNull();
    await s.orders.delete("fam-bbbbbbbb");
    expect(await s.orders.findByShareToken(TOKEN)).toBeNull();
  });

  it("is null when there is no orders folder yet", async () => {
    const { s } = fresh();
    expect(await s.orders.findByShareToken(TOKEN)).toBeNull();
  });

  it("skips a corrupt record instead of failing the lookup", async () => {
    const { root, s } = fresh();
    await seedOrder(s, { id: "fam-aaaaaaaa", share: { token: TOKEN, createdAt: "t" } });
    writeFileSync(path.join(root, "orders", "fam-zzzzzzzz.json"), "{ not json");
    expect((await s.orders.findByShareToken(TOKEN))?.id).toBe("fam-aaaaaaaa");
  });
});

describe("fs support store", () => {
  const thread = (id: string, over: Partial<SupportThreadRecord> = {}): SupportThreadRecord => ({
    id,
    ownerId: "u-dana",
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
  const C = "c".repeat(25);

  it("create stores the thread with an etag and writes support/<tid>.json; get reads it back", async () => {
    const { root, s } = fresh();
    const made = await s.support.create(thread(A));
    expect(made.etag).toBeTruthy();
    expect(JSON.parse(readFileSync(path.join(root, "support", `${A}.json`), "utf8")).subject).toBe("S");
    expect(await s.support.get(A)).toEqual(made);
  });

  it("get of an unknown id, and of an id that is not a thread id, is null", async () => {
    const { s } = fresh();
    expect(await s.support.get(A)).toBeNull();
    expect(await s.support.get("../orders")).toBeNull();
    expect(await s.support.get("UPPER" + "a".repeat(30))).toBeNull();
    expect(await s.support.get("")).toBeNull();
  });

  it("create of an existing id is a ConflictError and keeps the first thread; a bad id never touches the disk", async () => {
    const { root, s } = fresh();
    await s.support.create(thread(A, { subject: "first" }));
    await expect((async () => s.support.create(thread(A, { subject: "second" })))()).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect((await s.support.get(A))!.subject).toBe("first");
    await expect((async () => s.support.create(thread("../evil")))()).rejects.toThrow("bad thread id");
    await expect((async () => s.support.create(thread("short")))()).rejects.toThrow("bad thread id");
    expect(readdirSync(path.join(root, "support"))).toEqual([`${A}.json`]);
  });

  it("put replaces with the current etag and returns a new one; a stale etag is a ConflictError and changes nothing", async () => {
    const { s } = fresh();
    const made = await s.support.create(thread(A));
    const next = await s.support.put({ ...made, subject: "changed" });
    expect(next.etag).not.toBe(made.etag);
    expect((await s.support.get(A))!.subject).toBe("changed");
    await expect((async () => s.support.put({ ...made, subject: "stale" }))()).rejects.toBeInstanceOf(ConflictError);
    expect((await s.support.get(A))!.subject).toBe("changed");
  });

  it("put without an etag, or for a thread that is not there, is NotFoundError", async () => {
    const { s } = fresh();
    await expect((async () => s.support.put(thread(A)))()).rejects.toBeInstanceOf(NotFoundError);
    await expect((async () => s.support.put(thread(B, { etag: "e1" })))()).rejects.toBeInstanceOf(NotFoundError);
  });

  it("listByOwner returns only that owner's threads, listAll every thread; both are empty before the first thread", async () => {
    const { s } = fresh();
    expect(await s.support.listAll()).toEqual([]);
    expect(await s.support.listByOwner("u-dana")).toEqual([]);
    await s.support.create(thread(A));
    await s.support.create(thread(B, { ownerId: "u-noa" }));
    await s.support.create(thread(C.padEnd(22, "c")));
    expect((await s.support.listByOwner("u-dana")).map((t) => t.id).sort()).toEqual([A, C.padEnd(22, "c")].sort());
    expect((await s.support.listByOwner("u-noa")).map((t) => t.id)).toEqual([B]);
    expect(await s.support.listByOwner("u-nobody")).toEqual([]);
    expect(await s.support.listAll()).toHaveLength(3);
  });

  it("listAll skips files that are not thread files (other names, other extensions)", async () => {
    const { root, s } = fresh();
    await s.support.create(thread(A));
    writeFileSync(path.join(root, "support", "notes.json"), "{}");
    writeFileSync(path.join(root, "support", `${B}.txt`), "x");
    expect((await s.support.listAll()).map((t) => t.id)).toEqual([A]);
  });
});

describe("fs waitlist store", () => {
  const store = () => {
    const { root, s } = fresh();
    if (!s.waitlist) throw new Error("no waitlist store");
    return { root, w: s.waitlist };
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

  it("writes waitlist/<id>.json, pages newest first, keeps lists apart and deletes", async () => {
    const { root, w } = store();
    const first = await w.putRow(row("a", "2026-12-01T10:00:00.000Z"));
    await w.putRow(row("b", "2026-12-01T11:00:00.000Z"));
    await expect(w.putRow(row("a", "2026-12-01T12:00:00.000Z"))).rejects.toBeInstanceOf(ConflictError);
    expect(readdirSync(path.join(root, "waitlist")).sort()).toHaveLength(2);
    const page = await w.listRows("family-books-2027", { limit: 1, cursor: null });
    expect(page?.rows.map((r) => r.email)).toEqual(["b@example.com"]);
    const rest = await w.listRows("family-books-2027", { limit: 1, cursor: page?.next ?? null });
    expect(rest?.rows.map((r) => r.email)).toEqual(["a@example.com"]);
    expect(rest?.next).toBeNull();
    expect((await w.listRows("other"))?.rows).toEqual([]);
    expect(await w.deleteRow(first.id)).toBe(true);
    expect(await w.deleteRow(first.id)).toBe(false);
  });

  it("concurrent counter increments all count; a bad id is refused before any I/O", async () => {
    const { w } = store();
    const c = {
      id: "v-family-books-2027-a-2026-12-01",
      list_id: "family-books-2027",
      variant: "a",
      day: "2026-12-01",
    };
    await Promise.all(Array.from({ length: 5 }, () => w.incrementCounter(c)));
    expect((await w.listCounters("family-books-2027"))[0]?.count).toBe(5);
    await expect(w.getRow("../orders")).rejects.toThrow("bad id");
    await expect(w.deleteRow("w-short")).rejects.toThrow("bad id");
  });
});
