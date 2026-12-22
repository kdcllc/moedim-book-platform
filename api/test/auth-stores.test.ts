// The fs code and session stores and accounts.findByEmail (STORE=fs): layout, etag rule, expiry, bad ids.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import {
  type AccountRecord,
  ConflictError,
  type LoginCodeRecord,
  NotFoundError,
  type RateRecord,
  type SessionRecord,
} from "../src/ports.js";
import { cleanTempRoots, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const fresh = () => {
  const root = tempRoot();
  const s = createFsStores(root);
  return { root, codes: s.codes!, sessions: s.sessions!, accounts: s.accounts };
};

const later = () => new Date(Date.now() + 600_000).toISOString();
const earlier = () => new Date(Date.now() - 1_000).toISOString();
const CODE_ID = "c-" + "a".repeat(64);
const RATE_ID = "r-email-" + "b".repeat(64);
const SID = "d".repeat(64);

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
  id: RATE_ID,
  hits: [new Date().toISOString()],
  expiresAt: later(),
  ttl: 3600,
  ...over,
});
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

describe("fs code store (login codes and rate records)", () => {
  it("create writes <root>/auth/codes/<id>.json with an etag; get reads it back; an unknown id is null", async () => {
    const { root, codes } = fresh();
    const made = await codes.put(code());
    expect(made.etag).toBeTruthy();
    const file = path.join(root, "auth", "codes", `${CODE_ID}.json`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(made);
    expect(await codes.get(CODE_ID)).toEqual(made);
    expect(await codes.get("c-" + "f".repeat(64))).toBeNull();
    expect(readdirSync(path.dirname(file))).toEqual([`${CODE_ID}.json`]); // no temp files left
  });

  it("replace with the read etag renews it; a stale etag and a create that exists are ConflictError and change nothing", async () => {
    const { codes } = fresh();
    const made = await codes.put(code());
    const next = await codes.put({ ...made, tries: 1 });
    expect(next.etag).not.toBe(made.etag);
    await expect(codes.put({ ...made, tries: 2 })).rejects.toBeInstanceOf(ConflictError);
    await expect(codes.put(code({ codeHash: "h2" }))).rejects.toBeInstanceOf(ConflictError);
    expect(await codes.get(CODE_ID)).toEqual(next);
  });

  it("a replace of a missing record is NotFoundError", async () => {
    const { codes } = fresh();
    await expect(codes.put(code({ etag: "e1" }))).rejects.toBeInstanceOf(NotFoundError);
  });

  it("two concurrent replaces with the same etag: exactly one wins", async () => {
    const { codes } = fresh();
    const made = await codes.put(code());
    const results = await Promise.allSettled([codes.put({ ...made, tries: 1 }), codes.put({ ...made, tries: 2 })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(bad).toHaveLength(1);
    expect(bad[0]!.reason).toBeInstanceOf(ConflictError);
  });

  it("rate records: create, replace, stale etag", async () => {
    const { codes } = fresh();
    const made = await codes.put(rate());
    const next = await codes.put({ ...made, hits: [...made.hits, new Date().toISOString()] });
    expect((await codes.get(RATE_ID)) as RateRecord).toEqual(next);
    expect(next.hits).toHaveLength(2);
    await expect(codes.put({ ...made, hits: [] })).rejects.toBeInstanceOf(ConflictError);
  });

  it("an expired code or rate record reads as null and its file is deleted; a create then succeeds", async () => {
    const { root, codes } = fresh();
    await codes.put(code({ expiresAt: earlier() }));
    await codes.put(rate({ expiresAt: earlier() }));
    expect(await codes.get(CODE_ID)).toBeNull();
    expect(await codes.get(RATE_ID)).toBeNull();
    expect(existsSync(path.join(root, "auth", "codes", `${CODE_ID}.json`))).toBe(false);
    expect(existsSync(path.join(root, "auth", "codes", `${RATE_ID}.json`))).toBe(false);
    const again = await codes.put(code({ codeHash: "h2" }));
    expect(await codes.get(CODE_ID)).toEqual(again);
  });

  it("a create over an expired record that was never read replaces it", async () => {
    const { codes } = fresh();
    await codes.put(code({ expiresAt: earlier() }));
    const again = await codes.put(code({ codeHash: "h2" }));
    expect(await codes.get(CODE_ID)).toEqual(again);
  });

  it("delete removes the record and is silent for an unknown one", async () => {
    const { codes } = fresh();
    await codes.put(code());
    await codes.delete(CODE_ID);
    expect(await codes.get(CODE_ID)).toBeNull();
    await expect(codes.delete(CODE_ID)).resolves.toBeUndefined();
  });
});

describe("fs session store", () => {
  it("create writes <root>/auth/sessions/<id>.json without an etag; get reads it; a second create is ConflictError", async () => {
    const { root, sessions } = fresh();
    const want = session();
    expect(await sessions.create(want)).toEqual(want);
    const file = path.join(root, "auth", "sessions", `${SID}.json`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(want);
    expect(await sessions.get(SID)).toEqual(want);
    await expect(sessions.create(session({ userId: "user-noa-2" }))).rejects.toBeInstanceOf(ConflictError);
    expect(await sessions.get(SID)).toEqual(want);
    expect(await sessions.get("e".repeat(64))).toBeNull();
  });

  it("an expired session reads as null and its file is deleted", async () => {
    const { root, sessions } = fresh();
    await sessions.create(session({ expiresAt: earlier() }));
    expect(await sessions.get(SID)).toBeNull();
    expect(existsSync(path.join(root, "auth", "sessions", `${SID}.json`))).toBe(false);
  });

  it("delete removes the session and is silent for an unknown one", async () => {
    const { sessions } = fresh();
    await sessions.create(session());
    await sessions.delete(SID);
    expect(await sessions.get(SID)).toBeNull();
    await expect(sessions.delete(SID)).resolves.toBeUndefined();
  });

  it("deleteByUser deletes every session of that user, keeps the others and returns how many", async () => {
    const { root, sessions } = fresh();
    await sessions.create(session({ id: "1".repeat(64) }));
    await sessions.create(session({ id: "2".repeat(64) }));
    await sessions.create(session({ id: "3".repeat(64), userId: "user-noa-2", email: "noa@example.com" }));
    // a temp file and a stray file in the folder are left alone
    const dir = path.join(root, "auth", "sessions");
    writeFileSync(path.join(dir, "~stray.tmp"), "x");
    writeFileSync(path.join(dir, "notes.txt"), "x");
    expect(await sessions.deleteByUser("user-dana-1")).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([`${"3".repeat(64)}.json`, "notes.txt", "~stray.tmp"]);
    expect(await sessions.get("3".repeat(64))).not.toBeNull();
    expect(await sessions.deleteByUser("user-dana-1")).toBe(0);
  });

  it("deleteByUser with no sessions folder is 0", async () => {
    const { sessions } = fresh();
    expect(await sessions.deleteByUser("user-dana-1")).toBe(0);
  });
});

describe("fs accounts.findByEmail", () => {
  it("compares the stored email lower-cased", async () => {
    const { accounts } = fresh();
    await accounts.put(account({ email: "Dana@Example.com" }));
    await accounts.put(account({ id: "user-noa-2", email: "noa@example.com" }));
    await accounts.put(account({ id: "user-old-3", email: null }));
    expect((await accounts.findByEmail!("dana@EXAMPLE.com"))?.id).toBe("user-dana-1");
    expect((await accounts.findByEmail!("NOA@example.com"))?.id).toBe("user-noa-2");
  });

  it("is null when no account has that email, also with no accounts folder", async () => {
    const { accounts } = fresh();
    expect(await accounts.findByEmail!("dana@example.com")).toBeNull();
    await accounts.put(account());
    expect(await accounts.findByEmail!("noa@example.com")).toBeNull();
  });

  it("with several matches picks the most orderIds, then the earliest firstSeen", async () => {
    const { accounts } = fresh();
    await accounts.put(account({ id: "user-a", firstSeen: "2026-01-01T00:00:00.000Z", orderIds: ["fam-aaaaaaaa"] }));
    await accounts.put(
      account({
        id: "user-b",
        email: "DANA@example.com",
        firstSeen: "2026-03-01T00:00:00.000Z",
        orderIds: ["fam-bbbbbbbb", "fam-cccccccc"],
      }),
    );
    await accounts.put(
      account({ id: "user-c", firstSeen: "2026-02-01T00:00:00.000Z", orderIds: ["fam-dddddddd", "fam-eeeeeeee"] }),
    );
    expect((await accounts.findByEmail!("dana@example.com"))?.id).toBe("user-c");
    await accounts.put(
      account({ id: "user-d", firstSeen: "2025-12-01T00:00:00.000Z", orderIds: ["fam-ffffffff", "fam-gggggggg"] }),
    );
    expect((await accounts.findByEmail!("dana@example.com"))?.id).toBe("user-d");
  });
});

describe("fs auth ids", () => {
  const BAD = ["../x", "..", "a/b", "a\\b", "A", "a.b", "", "a b", "a".repeat(81)];

  it("a bad id throws on every code and session operation, and nothing is written", async () => {
    const { root, codes, sessions } = fresh();
    for (const id of BAD) {
      await expect(codes.get(id), id).rejects.toThrow("bad id");
      await expect(codes.put(code({ id })), id).rejects.toThrow("bad id");
      await expect(codes.delete(id), id).rejects.toThrow("bad id");
      await expect(sessions.get(id), id).rejects.toThrow("bad id");
      await expect(sessions.create(session({ id })), id).rejects.toThrow("bad id");
      await expect(sessions.delete(id), id).rejects.toThrow("bad id");
    }
    expect(existsSync(path.join(root, "auth"))).toBe(false);
  });

  it("the longest valid id (80) works", async () => {
    const { codes } = fresh();
    const id = "a".repeat(80);
    await codes.put(code({ id }));
    expect((await codes.get(id))?.id).toBe(id);
  });

  it("deleteByUser skips files whose names are not valid ids, even when they hold a session of that user", async () => {
    const { root, sessions } = fresh();
    const dir = path.join(root, "auth", "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "BAD.json"), JSON.stringify(session({ id: "BAD" })));
    expect(await sessions.deleteByUser("user-dana-1")).toBe(0);
    expect(readdirSync(dir)).toEqual(["BAD.json"]);
  });
});
