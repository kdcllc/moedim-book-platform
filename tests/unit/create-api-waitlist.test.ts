// The local waiting-list routes (scripts/create-api), driven over a real http server on port 0 with a temp repo
// root. Synthetic addresses only; nothing touches the repo or the network.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as contract from "../../src/create/api-types";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;

// @ts-expect-error plain .mjs script, no type declarations
const serverMod: unknown = await import("../../scripts/create-api/server.mjs");
const {
  createApiHandler,
  WAITLIST_CHOICES,
  WAITLIST_LIMITS,
  WAITLIST_LISTS,
  WAITLIST_VARIANTS,
  WAITLIST_DEFAULT_LIST,
  WAITLIST_DEFAULT_VARIANT,
} = serverMod as Record<string, unknown> & {
  createApiHandler: (options: object) => Handler;
};

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: { token: string; error?: string; problems?: string[] };
}

const open: { server: http.Server; root: string }[] = [];

afterEach(() => {
  for (const { server, root } of open.splice(0)) {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function start(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "waitlist-api-"));
  const clock = { at: Date.parse("2026-12-26T12:00:00Z") };
  const handler = createApiHandler({ repoRoot: root, runner: {}, now: () => clock.at, env });
  const server = http.createServer((req, res) => handler(req, res, () => res.end()));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ server, root });
  const port = (server.address() as { port: number }).port;

  const call = (path: string, body?: unknown, type = "application/json", method = "POST") =>
    new Promise<Res>((resolve, reject) => {
      const payload = Buffer.from(typeof body === "string" ? body : JSON.stringify(body ?? {}));
      const headers = { "content-type": type, "content-length": String(payload.length), connection: "close" };
      const req = http.request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: JSON.parse(text.startsWith("{") ? text : "{}"),
          });
        });
      });
      req.on("error", reject);
      req.end(payload);
    });

  const dir = join(root, "family-test", ".waitlist");
  return {
    root,
    clock,
    call,
    join: (body: object) => call("/api/waitlist", body),
    answers: (body: unknown) => call("/api/waitlist/answers", body),
    files: () => (existsSync(dir) ? readdirSync(dir).sort() : []),
    read: (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")),
  };
}

const EMAIL = "reader@example.com";
const ROW = `w-${createHash("sha256").update(EMAIL).digest("hex")}`;
const SIGN_UP = { email: EMAIL, adult: true };
const ANSWERS = {
  situation: "Other",
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  situation_other: "  Aunt  ",
  outcome: "A keepsake gift",
  obstacle: "Too expensive",
  budget: "$15–29",
  format: "Both",
  language: ["English", "Hebrew"],
  ages: ["3–5"],
  stories: ["Ruth", "Other"],
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  stories_other: "Jonah",
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  anything_else: "Thank you",
};
const TOKEN = /^w-[0-9a-f]{64}\.[A-Za-z0-9_-]{32}$/;

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => !d.isDirectory())
    .map((d) => join(d.parentPath, d.name));

describe("local waiting-list API", () => {
  it("copies the contract's lists and limits", () => {
    expect([
      WAITLIST_CHOICES,
      WAITLIST_LIMITS,
      WAITLIST_LISTS,
      WAITLIST_VARIANTS,
      WAITLIST_DEFAULT_LIST,
      WAITLIST_DEFAULT_VARIANT,
    ]).toEqual([
      contract.WAITLIST_CHOICES,
      contract.WAITLIST_LIMITS,
      contract.WAITLIST_LISTS,
      contract.WAITLIST_VARIANTS,
      contract.WAITLIST_DEFAULT_LIST,
      contract.WAITLIST_DEFAULT_VARIANT,
    ]);
  });

  it("stores one row per email and answers new, repeat and honeypot the same way", async () => {
    const api = await start();
    const first = await api.join({ email: "  Reader@Example.COM ", adult: true, variant: "b", list: "nope" });
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.headers["x-robots-tag"]).toBe("noindex");
    expect(Object.keys(first.json)).toEqual(["token"]);
    expect(first.json.token).toMatch(TOKEN);
    expect(first.json.token.startsWith(`${ROW}.`)).toBe(true);
    const row = api.read(`${ROW}.json`);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    expect(row).toMatchObject({ email: EMAIL, stage: "email", list_id: "family-books-2027", variant: "b" });
    const secret = first.json.token.split(".")[1] ?? "";
    expect(row.tokenHash).toBe(createHash("sha256").update(secret).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(Date.parse(row.tokenExpiresAt) - api.clock.at).toBe(24 * 60 * 60 * 1000);

    api.clock.at += 1000;
    const again = await api.join(SIGN_UP);
    expect(again.status).toBe(200);
    expect(Object.keys(again.json)).toEqual(["token"]);
    expect(again.json.token).not.toBe(first.json.token);
    expect(again.text).not.toContain(EMAIL);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    expect(api.read(`${ROW}.json`)).toMatchObject({ submitted_at: row.submitted_at, variant: "a" });

    const trap = await api.join({ email: "bot@example.com", adult: true, website: "x" });
    expect(trap.status).toBe(200);
    expect(trap.json.token).toMatch(TOKEN);
    expect(api.files()).toEqual([`${ROW}.json`]);
    expect((await api.answers({ token: trap.json.token, answers: ANSWERS })).status).toBe(404);
  });

  it("refuses bad bodies", async () => {
    // biome-ignore lint/style/useNamingConvention: environment variable name
    const api = await start({ WAITLIST_RATE_LIMIT: "100" });
    for (const body of [
      { email: "a@b", adult: true },
      { email: "a@b@example.com", adult: true },
      { email: `${"a".repeat(250)}@example.com`, adult: true },
      { email: EMAIL },
      { email: EMAIL, adult: "true" },
    ]) {
      const r = await api.join(body);
      expect(r.status).toBe(400);
      expect(r.json.error).toBeTruthy();
      expect(r.json.problems?.length).toBeGreaterThan(0);
    }
    expect((await api.call("/api/waitlist", "{")).status).toBe(400);
    expect((await api.call("/api/waitlist", "x", "text/plain")).status).toBe(415);
    expect((await api.join({ email: "a".repeat(17 * 1024) })).status).toBe(413);
    expect((await api.call("/api/waitlist", {}, "application/json", "GET")).status).toBe(404);
    expect((await api.call("/api/admin/waitlist", {}, "application/json", "GET")).status).toBe(404);
    expect(api.files()).toEqual([]);

    const { token } = (await api.join(SIGN_UP)).json;
    for (const patch of [
      { budget: "Free" },
      { situation: undefined },
      { situation: "Parent" }, // situation_other without "Other"
      { stories: [] },
      { ages: ["3–5", "3–5"] },
      { language: ["Latin"] },
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      { stories_other: "   " },
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      { situation_other: "a".repeat(101) },
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      { anything_else: "a".repeat(1001) },
      // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
      { budget_other: "x" },
      { email: "other@example.com" },
    ]) {
      const r = await api.answers({ token, answers: { ...ANSWERS, ...patch } });
      expect(r.status, JSON.stringify(patch)).toBe(400);
      expect(r.json.problems?.length).toBeGreaterThan(0);
    }
    expect((await api.answers({ token, answers: ANSWERS, extra: 1 })).status).toBe(400);
    expect(api.read(`${ROW}.json`).stage).toBe("email");
  });

  it("saves the answers once and answers 404 for any other token", async () => {
    // biome-ignore lint/style/useNamingConvention: environment variable name
    const api = await start({ WAITLIST_RATE_LIMIT: "100" });
    const { token } = (await api.join(SIGN_UP)).json;
    for (const bad of [
      "",
      "nope",
      `../${token}`,
      `${ROW}.${"A".repeat(32)}`,
      `w-${"0".repeat(64)}.${"A".repeat(32)}`,
    ]) {
      const r = await api.answers({ token: bad, answers: {} });
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: "not found" });
    }
    api.clock.at += 1000;
    const done = await api.answers({ token, answers: ANSWERS });
    expect(done.status).toBe(204);
    expect(done.text).toBe("");
    expect(done.headers["cache-control"]).toBe("no-store");
    const row = api.read(`${ROW}.json`);
    // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
    expect(row).toMatchObject({ ...ANSWERS, situation_other: "Aunt", stage: "complete", email: EMAIL });
    expect(row.submitted_at).toBe(new Date(api.clock.at).toISOString());
    expect(row).not.toHaveProperty("tokenHash");
    expect(row).not.toHaveProperty("tokenExpiresAt");
    expect((await api.answers({ token, answers: ANSWERS })).status).toBe(404);

    const next = (await api.join(SIGN_UP)).json.token;
    expect(api.read(`${ROW}.json`)).toMatchObject({ stage: "complete", budget: "$15–29" });
    api.clock.at += 24 * 60 * 60 * 1000;
    expect((await api.answers({ token: next, answers: ANSWERS })).status).toBe(404);
  });

  it.each([
    ["by default", {}, 10],
    // biome-ignore lint/style/useNamingConvention: environment variable name
    ["with an invalid setting", { WAITLIST_RATE_LIMIT: "lots" }, 10],
    // biome-ignore lint/style/useNamingConvention: environment variable name
    ["as WAITLIST_RATE_LIMIT says", { WAITLIST_RATE_LIMIT: "2" }, 2],
  ])("limits join and answers together %s", async (_name, env, limit) => {
    const api = await start(env as Record<string, string>);
    expect((await api.answers({ token: "nope" })).status).toBe(404);
    for (let i = 1; i < limit; i++) expect((await api.join(SIGN_UP)).status).toBe(200);
    const over = await api.join({ email: "late@example.com", adult: true });
    expect(over.status).toBe(429);
    expect(over.json).toEqual({ error: "too many tries; try again later" });
    expect((await api.answers({ token: "nope" })).status).toBe(429);
    expect(api.files()).not.toContain(`w-${createHash("sha256").update("late@example.com").digest("hex")}.json`);
    api.clock.at += 60 * 60 * 1000 + 1;
    expect((await api.join(SIGN_UP)).status).toBe(200);
  });

  it("answers 204 to a visit over 16 KB and counts nothing", async () => {
    const api = await start();
    const r = await api.call("/api/waitlist/visit", { list: "a".repeat(17 * 1024) });
    expect(r.status).toBe(204);
    expect(api.files()).toEqual([]);
  });

  it("counts visits by day and writes nothing outside .waitlist/", async () => {
    const api = await start();
    const day = "v-family-books-2027-a-2026-12-26.json";
    const first = await api.call("/api/waitlist/visit", {});
    expect(first.status).toBe(204);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect((await api.call("/api/waitlist/visit", { list: "../x", variant: "z" })).status).toBe(204);
    expect((await api.call("/api/waitlist/visit", "x", "text/plain")).status).toBe(204);
    expect((await api.call("/api/waitlist/visit", { variant: "b" })).status).toBe(204);
    expect(api.read(day).count).toBe(2);
    expect(api.read(day.replace("-a-", "-b-")).count).toBe(1);
    for (let i = 0; i < 30; i++) expect((await api.call("/api/waitlist/visit", {})).status).toBe(204);
    expect(api.read(day).count).toBe(28); // 30 calls an hour, four used above

    await api.join(SIGN_UP);
    const written = filesUnder(api.root).map((f) => relative(api.root, f));
    expect(written).toHaveLength(3);
    for (const f of written) expect(f.startsWith(join("family-test", ".waitlist") + sep)).toBe(true);
  });
});
