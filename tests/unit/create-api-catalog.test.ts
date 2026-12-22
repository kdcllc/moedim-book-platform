// The local wizard API's catalog route and `baseBook` on POST /api/orders (scripts/create-api/server.mjs), driven over
// a real http server on port 0 with the fake runner, a temp repo root and a temp STORE_FS_ROOT. No network.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogEntryView, CatalogListView, OrderView } from "../../src/create/api-types";

// @ts-expect-error plain .mjs script, no type declarations
const serverMod = (await import("../../scripts/create-api/server.mjs")) as Record<string, unknown>;
// @ts-expect-error plain .mjs script, no type declarations
const fakeMod = (await import("../../scripts/create-api/fake-runner.mjs")) as Record<string, unknown>;
const createApiHandler = serverMod.createApiHandler as (
  o: Record<string, unknown>,
) => (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;
const createFakeRunner = fakeMod.createFakeRunner as (o: Record<string, unknown>) => unknown;

const REPO = join(__dirname, "..", "..");
const PEOPLE = [{ id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "reference" }];

function entry(id: string, over: Partial<CatalogEntryView> = {}): CatalogEntryView {
  return {
    id,
    title: id,
    language: "en",
    version: "1.0.0",
    status: "published",
    sortOrder: 5,
    personalizable: true,
    bundle: { kind: "static", bookUrl: id === "hanukkah" ? "/book/book.json" : `/books/${id}/book.json` },
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function call(
  port: number,
  method: string,
  path: string,
  json?: unknown,
): Promise<{ status: number; json: Record<string, unknown> & Partial<CatalogListView> & Partial<OrderView> }> {
  return new Promise((resolve, reject) => {
    const payload = json === undefined ? undefined : Buffer.from(JSON.stringify(json));
    const headers: Record<string, string> = { connection: "close" };
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(payload.length);
    }
    const req = http.request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let body = {} as Record<string, unknown>;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, json: body });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

describe("local wizard API: catalog and baseBook", () => {
  let root: string;
  let store: string;
  let port: number;
  let server: http.Server;
  const ids = (books: CatalogEntryView[] | undefined) => (books ?? []).map((b) => b.id);
  const clearStore = () => rmSync(join(store, "catalog"), { recursive: true, force: true });
  const putEntry = (e: CatalogEntryView) => {
    mkdirSync(join(store, "catalog"), { recursive: true });
    writeFileSync(join(store, "catalog", `${e.id}.json`), JSON.stringify(e));
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "create-api-catalog-"));
    store = join(root, "store");
    mkdirSync(join(root, "public", "book"), { recursive: true });
    cpSync(join(REPO, "public", "book", "book.json"), join(root, "public", "book", "book.json"));
    const handler = createApiHandler({
      repoRoot: root,
      runner: createFakeRunner({ repoRoot: root, delayMs: 10 }),
      env: Object.fromEntries([["STORE_FS_ROOT", store]]),
    });
    server = http.createServer((req, res) =>
      handler(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      }),
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("answers the built-in Hanukkah entry when the catalog folder is missing", async () => {
    const r = await call(port, "GET", "/api/catalog");
    expect(r.status).toBe(200);
    expect(r.json.source).toBe("built-in");
    expect((r.json.books ?? []).map((b: CatalogEntryView) => b.id)).toEqual(["hanukkah"]);
  });

  it("a draft-only store still lists the built-in Hanukkah (source database)", async () => {
    putEntry(entry("sketch", { status: "draft" }));
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("database");
    expect(ids(r.json.books)).toEqual(["hanukkah"]);
  });

  it("lists published entries only", async () => {
    putEntry(entry("hanukkah", { title: "Hanukkah", sortOrder: 0 }));
    putEntry(entry("hidden-one", { status: "hidden", sortOrder: 0 }));
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("database");
    expect((r.json.books ?? []).map((b: CatalogEntryView) => b.id)).toEqual(["hanukkah"]);
  });

  it("sorts by sortOrder, then title, whatever the file names are", async () => {
    putEntry(entry("a-file", { title: "Zebra", sortOrder: 2 }));
    putEntry(entry("b-file", { title: "Apple", sortOrder: 2 }));
    putEntry(entry("c-file", { title: "Mango", sortOrder: 1 }));
    const r = await call(port, "GET", "/api/catalog");
    expect((r.json.books ?? []).map((b: CatalogEntryView) => b.id)).toEqual(["hanukkah", "c-file", "b-file", "a-file"]);
    for (const id of ["a-file", "b-file", "c-file"]) rmSync(join(store, "catalog", `${id}.json`));
    putEntry(entry("purim", { title: "Purim", sortOrder: 5 }));
  });

  it("defaults baseBook to hanukkah and reports it on the view", async () => {
    const r = await call(port, "POST", "/api/orders", { consent: true, adult: true });
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("hanukkah");
    expect((await call(port, "GET", `/api/orders/${r.json.orderId}`)).json.baseBook).toBe("hanukkah");
  });

  it("writes an explicit hanukkah baseBook into family.json, and none when it was not sent", async () => {
    const sent = await call(port, "POST", "/api/orders", { consent: true, adult: true, baseBook: "hanukkah" });
    await call(port, "PUT", `/api/orders/${sent.json.orderId}/family`, { people: PEOPLE });
    const famOf = (id: unknown) =>
      JSON.parse(readFileSync(join(root, "family-test", String(id), "family.json"), "utf8"));
    expect(famOf(sent.json.orderId).baseBook).toBe("hanukkah");
    const plain = await call(port, "POST", "/api/orders", { consent: true, adult: true });
    await call(port, "PUT", `/api/orders/${plain.json.orderId}/family`, { people: PEOPLE });
    expect("baseBook" in famOf(plain.json.orderId)).toBe(false);
  });

  it("accepts a published, personalizable baseBook and writes it into family.json", async () => {
    const r = await call(port, "POST", "/api/orders", { consent: true, adult: true, baseBook: "purim" });
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("purim");
    const put = await call(port, "PUT", `/api/orders/${r.json.orderId}/family`, { people: PEOPLE });
    expect(put.status).toBe(200);
    expect(put.json.baseBook).toBe("purim");
    const fam = JSON.parse(readFileSync(join(root, "family-test", String(r.json.orderId), "family.json"), "utf8"));
    expect(fam.baseBook).toBe("purim");
  });

  it("rejects an unknown, draft, hidden or not personalizable baseBook", async () => {
    putEntry(entry("fixed", { personalizable: false }));
    for (const baseBook of ["nope", "sketch", "hidden-one", "fixed", "Bad Id", 7]) {
      const r = await call(port, "POST", "/api/orders", { consent: true, adult: true, baseBook });
      expect(r.status, String(baseBook)).toBe(400);
      expect(r.json.error).toBe("this book cannot be personalized");
    }
  });

  it("an other-books-only store lists Hanukkah too, and a Hanukkah order works", async () => {
    clearStore();
    putEntry(entry("purim", { title: "Purim", sortOrder: 5 }));
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("database");
    expect(ids(r.json.books)).toEqual(["hanukkah", "purim"]);
    const o = await call(port, "POST", "/api/orders", { consent: true, adult: true, baseBook: "hanukkah" });
    expect(o.status).toBe(201);
  });

  it("a stored hidden hanukkah wins: it is not listed and not accepted", async () => {
    clearStore();
    putEntry(entry("hanukkah", { status: "hidden" }));
    putEntry(entry("purim", { title: "Purim" }));
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("database");
    expect(ids(r.json.books)).toEqual(["purim"]);
    const o = await call(port, "POST", "/api/orders", { consent: true, adult: true, baseBook: "hanukkah" });
    expect(o.status).toBe(400);
    expect(o.json.error).toBe("this book cannot be personalized");
  });

  it("a stored draft hanukkah is not listed either", async () => {
    clearStore();
    putEntry(entry("hanukkah", { status: "draft" }));
    const r = await call(port, "GET", "/api/catalog");
    expect(ids(r.json.books)).toEqual([]);
  });

  it("an empty store answers the built-in entry (source built-in)", async () => {
    clearStore();
    mkdirSync(join(store, "catalog"), { recursive: true });
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("built-in");
    expect(ids(r.json.books)).toEqual(["hanukkah"]);
  });

  it("breaks a title tie by code point, like the hosted API (Z before a)", async () => {
    clearStore();
    putEntry(entry("hanukkah", { title: "Hanukkah", sortOrder: 0 }));
    putEntry(entry("lower", { title: "apple", sortOrder: 3 }));
    putEntry(entry("upper", { title: "Zebra", sortOrder: 3 }));
    const r = await call(port, "GET", "/api/catalog");
    expect(ids(r.json.books)).toEqual(["hanukkah", "upper", "lower"]);
  });

  it("does not return the etag of a stored record", async () => {
    clearStore();
    putEntry({ ...entry("hanukkah"), etag: "abc" } as CatalogEntryView);
    putEntry({ ...entry("purim"), etag: "def" } as CatalogEntryView);
    const r = await call(port, "GET", "/api/catalog");
    expect(ids(r.json.books)).toEqual(["hanukkah", "purim"]);
    for (const b of r.json.books ?? []) expect("etag" in b).toBe(false);
  });

  it("one corrupt record fails the whole read to the built-in entry, as the hosted fs adapter does", async () => {
    clearStore();
    putEntry(entry("purim"));
    writeFileSync(join(store, "catalog", "broken.json"), "{ not json");
    const r = await call(port, "GET", "/api/catalog");
    expect(r.json.source).toBe("built-in");
    expect(ids(r.json.books)).toEqual(["hanukkah"]);
  });
});
