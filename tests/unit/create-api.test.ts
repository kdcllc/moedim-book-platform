// The local wizard API (scripts/create-api): the handler driven over a real http server on port 0, with the
// fake runner and a temp repo root. Nothing here touches the repo's family-test/, orders-work/ or public/orders/,
// calls the network or starts the real pipeline.
import { type ChildProcess, spawn as realSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const serverMod = (await import("../../scripts/create-api/server.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const runnerMod = (await import("../../scripts/create-api/runner.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const fakeMod = (await import("../../scripts/create-api/fake-runner.mjs")) as Record<string, any>;
const { createApiHandler, parseEstimate, inside, safeJoin } = serverMod;
const { createProcessRunner } = runnerMod;
const { createFakeRunner } = fakeMod;

const REPO = join(__dirname, "..", "..");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const PEOPLE = [
  { id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "reference" },
  { id: "kid", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "reference" },
];

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: any;
}

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "create-api-"));
  mkdirSync(join(root, "public", "book"), { recursive: true });
  cpSync(join(REPO, "tests", "fixtures", "books", "hanukkah", "book.json"), join(root, "public", "book", "book.json"));
  return root;
}

function listen(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void,
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) =>
    handler(req, res, () => {
      res.statusCode = 404;
      res.end("next");
    }),
  );
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => done({ server, port: (server.address() as { port: number }).port })),
  );
}

function call(
  port: number,
  method: string,
  path: string,
  opts: { json?: unknown; raw?: Buffer; type?: string; headers?: Record<string, string> } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { connection: "close", ...(opts.headers ?? {}) };
    let payload: Buffer | undefined;
    if (opts.json !== undefined) {
      payload = Buffer.from(JSON.stringify(opts.json));
      headers["content-type"] ??= "application/json";
    }
    if (opts.raw) {
      payload = opts.raw;
      headers["content-type"] ??= opts.type ?? "application/octet-stream";
    }
    if (opts.type) headers["content-type"] = opts.type;
    if (payload) headers["content-length"] = String(payload.length);
    const req = http.request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        let json: any = null;
        try {
          json = JSON.parse(body.toString("utf8"));
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

async function waitIdle(port: number, id: string): Promise<any> {
  for (let i = 0; i < 400; i++) {
    const r = await call(port, "GET", `/api/orders/${id}`);
    if (r.json.run.state !== "running") return r.json;
    await new Promise((r2) => setTimeout(r2, 15));
  }
  throw new Error("the run did not finish");
}

const sheetBytes = (root: string, id: string, pid: string) =>
  readFileSync(join(root, "orders-work", id, "sheets", `${pid}.png`));

describe("wizard API with the fake runner", () => {
  let root: string;
  let port: number;
  let server: http.Server;
  let id: string;
  let other: string;

  beforeAll(async () => {
    root = makeRoot();
    const handler = createApiHandler({
      repoRoot: root,
      runner: createFakeRunner({ repoRoot: root, delayMs: 40 }),
      env: {},
    });
    ({ server, port } = await listen(handler));
  });
  afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("creates an order with a random id, a marker and no family yet", async () => {
    expect((await call(port, "POST", "/api/orders", { json: { consent: true, adult: false } })).status).toBe(400);
    expect(
      (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true }, type: "text/plain" })).status,
    ).toBe(415);
    const r = await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } });
    expect(r.status).toBe(201);
    id = r.json.orderId;
    expect(id).toMatch(/^fam-[0-9a-f]{8}$/);
    expect(r.json.family.people).toEqual([]);
    expect(r.json.run.state).toBe("idle");
    expect(r.headers["cache-control"]).toBe("no-store");
    const marker = JSON.parse(readFileSync(join(root, "family-test", id, ".wizard.json"), "utf8"));
    expect(marker).toMatchObject({ version: 1, step: "start", sheetRedos: {}, pageRedos: {} });
    const second = await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } });
    other = second.json.orderId;
    expect(other).not.toBe(id);
  });

  it("termsVersion: a valid value is recorded, a bad one gives 400 and creates nothing, absence is fine", async () => {
    const count = () => readdirSync(join(root, "family-test")).filter((n) => n.startsWith("fam-")).length;
    const ok = await call(port, "POST", "/api/orders", {
      json: { consent: true, adult: true, termsVersion: "2026-12" },
    });
    expect(ok.status).toBe(201);
    const marker = JSON.parse(readFileSync(join(root, "family-test", ok.json.orderId, ".wizard.json"), "utf8"));
    expect(marker.termsVersion).toBe("2026-12");
    const before = count();
    for (const bad of ["", "   ", 5, null, "x".repeat(41)]) {
      const r = await call(port, "POST", "/api/orders", { json: { consent: true, adult: true, termsVersion: bad } });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe("termsVersion must be a non-empty string of at most 40 characters");
    }
    expect(count()).toBe(before);
    const none = await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } });
    expect(none.status).toBe(201);
    const m2 = JSON.parse(readFileSync(join(root, "family-test", none.json.orderId, ".wizard.json"), "utf8"));
    expect(m2.termsVersion).toBeUndefined();
  });

  it("saves the family: invalid gives 400 with problems, valid keeps consent and orderId, null text is dropped", async () => {
    const bad = await call(port, "PUT", `/api/orders/${id}/family`, {
      json: { people: [{ id: "Bad Id", name: "", role: "x", ageGroup: "y" }] },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.problems.length).toBeGreaterThan(0);
    expect(
      (await call(port, "PUT", `/api/orders/${id}/family`, { raw: Buffer.from("{}"), type: "text/plain" })).status,
    ).toBe(415);
    const ok = await call(port, "PUT", `/api/orders/${id}/family`, {
      json: { people: PEOPLE, titleLine: null, dedication: "" },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.family.people).toHaveLength(2);
    expect(ok.json.family.titleLine).toBeNull();
    const saved = JSON.parse(readFileSync(join(root, "family-test", id, "family.json"), "utf8"));
    expect(saved).toEqual({ consent: true, orderId: id, people: PEOPLE });
    expect((await call(port, "PUT", `/api/orders/${id}/step`, { json: { step: "photos" } })).status).toBe(204);
    expect((await call(port, "PUT", `/api/orders/${id}/step`, { json: { step: "nope" } })).status).toBe(400);
  });

  it("takes photos: jpeg and png ok; gif, wrong magic, 6 MB, bad n and traversal ids are refused", async () => {
    const up = (pid: string, n: string, raw: Buffer, type: string) =>
      call(port, "PUT", `/api/orders/${id}/photos/${pid}/${n}`, { raw, type });
    const a = await up("abba", "1", JPG, "image/jpeg");
    expect(a.status).toBe(200);
    expect(a.json.photos.abba).toHaveLength(1);
    expect(a.json.photos.abba[0]).toMatchObject({ n: 1, bytes: JPG.length });
    expect((await up("kid", "1", PNG, "image/png")).status).toBe(200);
    expect((await up("kid", "2", PNG, "image/png")).json.photos.kid).toHaveLength(2);
    expect((await up("abba", "2", Buffer.from("GIF89a....."), "image/gif")).status).toBe(415);
    expect((await up("abba", "2", PNG, "image/jpeg")).status).toBe(415);
    const big = await up("abba", "3", Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), "image/png");
    expect(big.status).toBe(413);
    expect((await up("abba", "4", PNG, "image/png")).status).toBe(400);
    expect((await up("abba", "0", PNG, "image/png")).status).toBe(400);
    expect((await up("ghost", "1", PNG, "image/png")).status).toBe(404);
    expect((await up("..", "1", PNG, "image/png")).status).toBe(404); // the URL parser folds the dot segment away: no route
    expect((await up("%2e%2e", "1", PNG, "image/png")).status).toBe(404); // the URL parser folds the dot segment away: no route
    expect(
      (await call(port, "PUT", `/api/orders/..%2F..%2Fx/photos/abba/1`, { raw: PNG, type: "image/png" })).status,
    ).toBe(400);
    expect((await up("a%2Fb", "1", PNG, "image/png")).status).toBe(400);
    expect(existsSync(join(root, "family-test", id, "photos", "abba", "3.png"))).toBe(false);
    expect(readdirSync(join(root, "family-test", id, "photos")).sort()).toEqual(["abba", "kid"]);
  });

  it("serves files of this order only, with safe names", async () => {
    const view = (await call(port, "GET", `/api/orders/${id}`)).json;
    const url = view.photos.abba[0].url as string;
    const r = await call(port, "GET", url);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("image/jpeg");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body.equals(JPG)).toBe(true);
    // another order has the same person id but no such photo, and this order's photo is not served under it
    expect((await call(port, "GET", `/api/orders/${other}/files/photos/abba-1.jpg`)).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}/files/photos/..%2F..%2F.wizard.json`)).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}/files/photos/%2e%2e-1.jpg`)).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}/files/secrets/x.png`)).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}/files/sheets/abba.png`)).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}/pdf`)).status).toBe(404);
  });

  it("runs until descriptions, then an edited description is stored with edited: true", async () => {
    expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "later" } })).status).toBe(400);
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "descriptions", capUsd: 501 } })).status,
    ).toBe(400);
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "descriptions", capUsd: -1 } })).status,
    ).toBe(400);
    const started = await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "descriptions", capUsd: 12 } });
    expect(started.status).toBe(202);
    expect(started.json.state).toBe("running");
    expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "sheets" } })).status).toBe(409);
    expect((await call(port, "PUT", `/api/orders/${id}/photos/abba/2`, { raw: PNG, type: "image/png" })).status).toBe(
      409,
    );
    expect((await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } })).status).toBe(409);
    const view = await waitIdle(port, id);
    expect(view.run.state).toBe("stopped");
    expect(view.run.until).toBe("descriptions");
    expect(view.cost.capUsd).toBe(12);
    expect(Object.keys(view.descriptions).sort()).toEqual(["abba", "kid"]);
    expect(view.checks.abba[0]).toMatchObject({ n: 1, usable: true });
    expect(JSON.stringify(view)).not.toContain(root);

    const bad = await call(port, "PUT", `/api/orders/${id}/descriptions/abba`, {
      json: { description: "x".repeat(601) },
    });
    expect(bad.status).toBe(400);
    expect((await call(port, "PUT", `/api/orders/${id}/descriptions/abba`, { json: { description: "" } })).status).toBe(
      400,
    );
    const edited = await call(port, "PUT", `/api/orders/${id}/descriptions/abba`, {
      json: { description: "Tall, with a grey beard." },
    });
    expect(edited.status).toBe(200);
    expect(edited.json.descriptions.abba).toEqual({ description: "Tall, with a grey beard.", edited: true });
    expect(
      (await call(port, "PUT", `/api/orders/${id}/descriptions/ghost`, { json: { description: "x" } })).status,
    ).toBe(404);
  });

  it("runs until sheets; every redraw of the same sheet changes its bytes; the fourth is 422", async () => {
    expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "sheets" } })).status).toBe(202);
    const view = await waitIdle(port, id);
    expect(view.run.state).toBe("stopped");
    expect(view.sheets.abba.url).toContain(`/api/orders/${id}/files/sheets/abba.png`);
    expect((await call(port, "GET", view.sheets.abba.url)).status).toBe(200);
    const seen = [sheetBytes(root, id, "abba")];
    for (let i = 1; i <= 3; i++) {
      const r = await call(port, "POST", `/api/orders/${id}/run`, {
        json: { until: "sheets", redo: { sheets: ["abba"] } },
      });
      expect(r.status).toBe(202);
      const v = await waitIdle(port, id);
      expect(v.sheets.abba.redos).toBe(i);
      const now = sheetBytes(root, id, "abba");
      expect(seen.some((b) => b.equals(now))).toBe(false);
      seen.push(now);
    }
    expect(sheetBytes(root, id, "kid").length).toBeGreaterThan(0);
    const fourth = await call(port, "POST", `/api/orders/${id}/run`, {
      json: { until: "sheets", redo: { sheets: ["abba"] } },
    });
    expect(fourth.status).toBe(422);
    expect(sheetBytes(root, id, "abba").equals(seen[3]!)).toBe(true); // a refused redo draws nothing
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "sheets", redo: { sheets: ["nobody"] } } }))
        .status,
    ).toBe(400);
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "sheets", redo: { pages: [3] } } })).status,
    ).toBe(400); // no pages yet
  });

  it("refuses a foreign Host or Origin before doing anything", async () => {
    const evil = await call(port, "GET", `/api/orders/${id}`, { headers: { host: "evil.example" } });
    expect(evil.status).toBe(403);
    expect(evil.json.error).toBeTruthy();
    expect((await call(port, "GET", `/api/orders/${id}`, { headers: { host: "localhost.evil.example" } })).status).toBe(
      403,
    );
    expect((await call(port, "GET", `/api/orders/${id}`, { headers: { origin: "http://evil.example" } })).status).toBe(
      403,
    );
    expect(
      (
        await call(port, "POST", "/api/orders", {
          json: { consent: true, adult: true },
          headers: { origin: "https://localhost:5173", host: "localhost:5173" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(port, "GET", `/api/orders/${id}`, {
          headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` },
        })
      ).status,
    ).toBe(200);
    expect((await call(port, "GET", `/api/orders/${id}`, { headers: { host: "[::1]:5173" } })).status).toBe(200);
  });

  it("a replaced or removed photo leaves no stale check and no unedited description", async () => {
    let view = (await call(port, "GET", `/api/orders/${id}`)).json;
    expect(view.checks.kid.map((c: { n: number }) => c.n).sort()).toEqual([1, 2]);
    expect(view.descriptions.kid.edited).toBe(false);
    const replaced = await call(port, "PUT", `/api/orders/${id}/photos/kid/1`, { raw: JPG, type: "image/jpeg" });
    expect(replaced.status).toBe(200);
    view = replaced.json;
    expect(view.checks.kid.map((c: { n: number }) => c.n)).toEqual([2]); // slot 1 must be checked again
    expect(view.descriptions.kid).toBeUndefined(); // an unedited description is written again
    expect(view.descriptions.abba.edited).toBe(true); // an edited one stays
    expect(existsSync(join(root, "family-test", id, "photos", "kid", "1.png"))).toBe(false);
    expect(existsSync(join(root, "family-test", id, "photos", "kid", "1.jpg"))).toBe(true);
    const removed = await call(port, "DELETE", `/api/orders/${id}/photos/kid/2`);
    expect(removed.status).toBe(200);
    expect(removed.json.photos.kid.map((p: { n: number }) => p.n)).toEqual([1]);
    expect(removed.json.checks.kid).toEqual([]);
    // put it back for the full run
    expect((await call(port, "PUT", `/api/orders/${id}/photos/kid/2`, { raw: PNG, type: "image/png" })).status).toBe(
      200,
    );
  });

  it("runs the whole book: pages, reader url, pdf, files; a page redo is limited to 2", async () => {
    expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book" } })).status).toBe(202);
    const view = await waitIdle(port, id);
    expect(view.run.state).toBe("done");
    expect(view.pages.length).toBeGreaterThan(5);
    expect(view.pages[0].imageUrl).toContain(`/api/orders/${id}/files/images/`);
    expect(view.readerUrl).toBe(`/?order=${id}`);
    expect(view.pdfUrl).toBe(`/api/orders/${id}/pdf`);
    expect(view.cost.spentUsd).toBeGreaterThan(0);
    const img = await call(port, "GET", view.pages[0].imageUrl);
    expect(img.status).toBe(200);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    const name = (view.pages[0].imageUrl as string).split("/").pop()!.split("?")[0];
    expect((await call(port, "GET", `/api/orders/${other}/files/images/${name}`)).status).toBe(404);
    const pdf = await call(port, "GET", view.pdfUrl);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toBe(`attachment; filename="hanukkah-book-${id}.pdf"`);
    // Another base book names the download after itself; the marker is put back for the rest of the test.
    const markerFile = join(root, "family-test", id, ".wizard.json");
    const marker = readFileSync(markerFile, "utf8");
    writeFileSync(markerFile, JSON.stringify({ ...JSON.parse(marker), baseBook: "purim" }));
    const named = await call(port, "GET", view.pdfUrl);
    writeFileSync(markerFile, marker);
    expect(named.headers["content-disposition"]).toBe(`attachment; filename="purim-book-${id}.pdf"`);
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
    const book = JSON.parse(readFileSync(join(root, "public", "orders", id, "book.json"), "utf8"));
    expect(book.personalization.orderId).toBe(id);

    const n = view.pages[0].number as number;
    const before = readFileSync(join(root, "public", "orders", id, "images", `page-${String(n).padStart(2, "0")}.jpg`));
    const otherPage = view.pages[1].number as number;
    const otherBefore = readFileSync(
      join(root, "orders-work", id, "images", `page-${String(otherPage).padStart(2, "0")}.jpg`),
    );
    for (let i = 1; i <= 2; i++) {
      expect(
        (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [n] } } })).status,
      ).toBe(202);
      expect((await waitIdle(port, id)).pages[0].redos).toBe(i);
    }
    const after = readFileSync(join(root, "public", "orders", id, "images", `page-${String(n).padStart(2, "0")}.jpg`));
    expect(after.equals(before)).toBe(false);
    expect(
      readFileSync(join(root, "orders-work", id, "images", `page-${String(otherPage).padStart(2, "0")}.jpg`)).equals(
        otherBefore,
      ),
    ).toBe(true);
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [n] } } })).status,
    ).toBe(422);
    expect(
      (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [9999] } } })).status,
    ).toBe(400);
  });

  it("never touches an order folder made by the CLI (no marker): 404 on GET, PUT and run, 403 on delete", async () => {
    const dir = join(root, "family-test", "my-family");
    mkdirSync(join(dir, "photos"), { recursive: true });
    writeFileSync(join(dir, "family.json"), JSON.stringify({ consent: true, people: [] }));
    mkdirSync(join(root, "orders-work", "my-family"), { recursive: true });
    writeFileSync(join(root, "orders-work", "my-family", "state.json"), "{}");
    expect((await call(port, "GET", "/api/orders/my-family")).status).toBe(404);
    expect((await call(port, "PUT", "/api/orders/my-family/family", { json: { people: PEOPLE } })).status).toBe(404);
    expect((await call(port, "POST", "/api/orders/my-family/run", { json: { until: "book" } })).status).toBe(404);
    expect((await call(port, "GET", "/api/orders/my-family/estimate")).status).toBe(404);
    expect((await call(port, "GET", "/api/orders/my-family/files/photos/abba-1.jpg")).status).toBe(404);
    expect((await call(port, "DELETE", "/api/orders/my-family")).status).toBe(403);
    expect((await call(port, "DELETE", "/api/orders/..")).status).toBe(404);
    expect((await call(port, "DELETE", "/api/orders/%2e%2e")).status).toBe(404);
    expect(existsSync(join(dir, "family.json"))).toBe(true);
    expect(existsSync(join(root, "orders-work", "my-family", "state.json"))).toBe(true);
  });

  it("deletes exactly the three folders of the order", async () => {
    const siblingFam = join(root, "family-test", other);
    expect(existsSync(join(root, "public", "orders", id))).toBe(true);
    const r = await call(port, "DELETE", `/api/orders/${id}`);
    expect(r.status).toBe(204);
    for (const dir of [
      join(root, "family-test", id),
      join(root, "orders-work", id),
      join(root, "public", "orders", id),
    ])
      expect(existsSync(dir)).toBe(false);
    expect(existsSync(siblingFam)).toBe(true);
    expect(existsSync(join(root, "family-test", "my-family", "family.json"))).toBe(true);
    expect((await call(port, "GET", `/api/orders/${id}`)).status).toBe(404);
    expect((await call(port, "DELETE", `/api/orders/${other}`)).status).toBe(204);
  });
});

describe("path safety", () => {
  it("keeps every resolved path inside its folder (traversal is refused before any read or write)", () => {
    const base = join(tmpdir(), "create-api-base");
    expect(inside(base, join(base, "a", "b.png"))).toBe(true);
    expect(inside(base, base)).toBe(false);
    expect(inside(base, join(base, "..", "elsewhere", "b.png"))).toBe(false);
    expect(inside(base, `${base}-sibling/b.png`)).toBe(false);
    expect(safeJoin(base, "a", "b.png")).toBe(join(base, "a", "b.png"));
    expect(() => safeJoin(base, "..", "x")).toThrow();
    expect(() => safeJoin(base, "a", "..", "..", "x")).toThrow();
    expect(() => safeJoin(base, "/etc/passwd")).not.toThrow(); // joined under base, never absolute
    expect(safeJoin(base, "/etc/passwd")).toBe(join(base, "etc", "passwd"));
  });
});

describe("estimate and cap", () => {
  const LINE =
    "Estimated cost from scratch: $3.47 (worst case with redraws $8.91); cap $7.5 (FAMILY_ORDER_CAP or --cap).";

  it("parses the dry run's cost line and rejects anything else", () => {
    expect(parseEstimate(`Order x: 2 person(s)\nPlan of calls:\n${LINE}\n`)).toEqual({
      expectedUsd: 3.47,
      worstUsd: 8.91,
      capUsd: 7.5,
    });
    expect(parseEstimate("The family folder has 1 problem(s)")).toBeNull();
    expect(parseEstimate("Estimated cost from scratch: lots")).toBeNull();
    expect(parseEstimate(undefined)).toBeNull();
  });

  it("answers 502 for a garbled estimate, and stores the learned cap for the next runs", async () => {
    const root = makeRoot();
    const calls: { kind: string; id: string; opts: any }[] = [];
    let text = "garbage";
    const runner = {
      isRunning: () => false,
      logTail: () => [],
      estimate: async (id: string, opts: any) => {
        calls.push({ kind: "estimate", id, opts });
        return text;
      },
      start: async (id: string, opts: any) => {
        calls.push({ kind: "start", id, opts });
      },
    };
    const { server, port } = await listen(
      createApiHandler({ repoRoot: root, runner, env: { FAMILY_ORDER_CAP: "99" } }),
    );
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      const bad = await call(port, "GET", `/api/orders/${id}/estimate`);
      expect(bad.status).toBe(502);
      expect(bad.json).toEqual({ error: "could not read the estimate" });
      expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book" } })).status).toBe(502);
      expect(calls.some((c) => c.kind === "start")).toBe(false);
      text = LINE;
      const good = await call(port, "GET", `/api/orders/${id}/estimate`);
      expect(good.json).toEqual({ expectedUsd: 3.47, worstUsd: 8.91, capUsd: 7.5 });
      expect(calls.at(-1)!.opts.capUsd).toBeUndefined(); // the first dry run is asked without a cap
      expect((await call(port, "GET", `/api/orders/${id}`)).json.cost.capUsd).toBe(7.5);
      expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "descriptions" } })).status).toBe(202);
      expect(calls.at(-1)).toMatchObject({ kind: "start", opts: { until: "descriptions", capUsd: 7.5 } });
      expect((await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", capUsd: 30 } })).status).toBe(
        202,
      );
      expect(calls.at(-1)!.opts.capUsd).toBe(30);
      expect((await call(port, "GET", `/api/orders/${id}`)).json.cost.capUsd).toBe(30);
      await call(port, "GET", `/api/orders/${id}/estimate`);
      expect(calls.at(-1)!.opts.capUsd).toBe(30); // later dry runs pass the stored cap
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("re-sends a stored page redo only while the pipeline's state still has it", async () => {
    const root = makeRoot();
    const starts: any[] = [];
    const runner = {
      isRunning: () => false,
      logTail: () => [],
      estimate: async () => LINE,
      start: async (_id: string, o: any) => {
        starts.push(o);
      },
    };
    const { server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} }));
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      const work = join(root, "orders-work", id);
      mkdirSync(work, { recursive: true });
      writeFileSync(
        join(work, "pages.json"),
        JSON.stringify({ version: 1, pages: { 3: { file: "page-03.jpg" }, 4: { file: "page-04.jpg" } } }),
      );
      await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "sheets", redo: { pages: [3, 4] } } });
      expect(starts.at(-1).redo).toEqual({ pages: [3, 4] });
      writeFileSync(
        join(work, "state.json"),
        JSON.stringify({ status: "stopped: spend cap", redo: { key: "pages=3+4" } }),
      );
      await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book" } });
      expect(starts.at(-1).redo).toEqual({ pages: [3, 4] }); // continued
      writeFileSync(join(work, "state.json"), JSON.stringify({ status: "done" }));
      await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book" } });
      expect(starts.at(-1).redo).toBeUndefined(); // the redo was finished: nothing re-sent
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("concurrency and streaming", () => {
  it("serializes runs per order: a losing concurrent run changes nothing; a DELETE during an estimate leaves no marker", async () => {
    const root = makeRoot();
    let started = false;
    let track = true;
    let estimates = 0;
    const runner = {
      isRunning: () => started,
      logTail: () => [],
      estimate: async () => {
        estimates++;
        await new Promise((r) => setTimeout(r, 60));
        return "Estimated cost from scratch: $1.00 (worst case with redraws $2.00); cap $20 (x).";
      },
      start: async () => {
        if (track) started = true;
      },
    };
    const { server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} }));
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      const sheet = join(root, "orders-work", id, "sheets", "abba.png");
      mkdirSync(join(root, "orders-work", id, "sheets"), { recursive: true });
      writeFileSync(sheet, "x");
      const body = { until: "sheets", redo: { sheets: ["abba"] } };
      const both = await Promise.all([1, 2].map(() => call(port, "POST", `/api/orders/${id}/run`, { json: body })));
      expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
      const marker = JSON.parse(readFileSync(join(root, "family-test", id, ".wizard.json"), "utf8"));
      expect(marker.sheetRedos.abba).toBe(1); // raised once, by the winner only
      expect(estimates).toBe(1);

      started = false;
      track = false;
      const id2 = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id2}/family`, { json: { people: PEOPLE } });
      const run = call(port, "POST", `/api/orders/${id2}/run`, { json: { until: "book" } });
      await new Promise((r) => setTimeout(r, 15)); // the estimate is in progress
      started = false;
      const del = call(port, "DELETE", `/api/orders/${id2}`);
      const [r1, r2] = await Promise.all([run, del]);
      expect([r1.status, r2.status]).toEqual([202, 204]);
      expect(existsSync(join(root, "family-test", id2))).toBe(false);
      expect(existsSync(join(root, "family-test", id2, ".wizard.json"))).toBe(false);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a step saved during a run's estimate is kept (and the run's counters too); a step after delete is 404", async () => {
    const root = makeRoot();
    const runner = {
      isRunning: () => false,
      logTail: () => [],
      estimate: async () => {
        await new Promise((r) => setTimeout(r, 60));
        return "Estimated cost from scratch: $1.00 (worst case with redraws $2.00); cap $20 (x).";
      },
      start: async () => {},
    };
    const { server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} }));
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      mkdirSync(join(root, "orders-work", id, "sheets"), { recursive: true });
      writeFileSync(join(root, "orders-work", id, "sheets", "abba.png"), "x");
      const run = call(port, "POST", `/api/orders/${id}/run`, {
        json: { until: "sheets", redo: { sheets: ["abba"] } },
      });
      await new Promise((r) => setTimeout(r, 15)); // the estimate is in progress
      const step = call(port, "PUT", `/api/orders/${id}/step`, { json: { step: "summary" } });
      const [r1, r2] = await Promise.all([run, step]);
      expect([r1.status, r2.status]).toEqual([202, 204]);
      const marker = JSON.parse(readFileSync(join(root, "family-test", id, ".wizard.json"), "utf8"));
      expect(marker.step).toBe("summary");
      expect(marker.sheetRedos.abba).toBe(1);

      expect((await call(port, "DELETE", `/api/orders/${id}`)).status).toBe(204);
      expect((await call(port, "PUT", `/api/orders/${id}/step`, { json: { step: "photos" } })).status).toBe(404);
      expect(existsSync(join(root, "family-test", id))).toBe(false);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a DELETE with 409 while a run is really active, and the order survives", async () => {
    const root = makeRoot();
    const { server, port } = await listen(
      createApiHandler({ repoRoot: root, runner: createFakeRunner({ repoRoot: root, delayMs: 60 }), env: {} }),
    );
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      for (const pid of ["abba", "kid"])
        await call(port, "PUT", `/api/orders/${id}/photos/${pid}/1`, { raw: PNG, type: "image/png" });
      expect(
        (await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "descriptions", capUsd: 5 } })).status,
      ).toBe(202);
      expect((await call(port, "DELETE", `/api/orders/${id}`)).status).toBe(409);
      expect(existsSync(join(root, "family-test", id, ".wizard.json"))).toBe(true);
      expect((await waitIdle(port, id)).run.state).toBe("stopped");
      expect((await call(port, "DELETE", `/api/orders/${id}`)).status).toBe(204);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers 413 at once to a chunked photo upload past 5 MB and destroys the request stream", async () => {
    const root = makeRoot();
    const seen: { req: http.IncomingMessage; status?: number }[] = [];
    const api = createApiHandler({ repoRoot: root, runner: createFakeRunner({ repoRoot: root, delayMs: 1 }), env: {} });
    const { server, port } = await listen((req, res, next) => {
      const rec: { req: http.IncomingMessage; status?: number } = { req };
      seen.push(rec);
      res.on("finish", () => {
        rec.status = res.statusCode;
      });
      api(req, res, next);
    });
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      const sent = 40 * 1024 * 1024;
      await new Promise<void>((resolve) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "PUT",
            path: `/api/orders/${id}/photos/abba/1`,
            agent: false,
            headers: { "content-type": "image/png", "transfer-encoding": "chunked", connection: "close" },
          },
          (res) => {
            res.resume();
            resolve();
          },
        );
        req.on("error", () => resolve()); // the stream is destroyed after the answer: the client may see a reset
        req.on("close", () => resolve());
        req.write(PNG);
        const chunk = Buffer.alloc(1024 * 1024);
        let i = 0;
        const push = () => {
          if (i++ < 40 && !req.destroyed) req.write(chunk, push);
        };
        push();
      });
      const upload = seen.at(-1)!;
      for (let i = 0; i < 100 && !upload.req.destroyed; i++) await new Promise((r) => setTimeout(r, 10));
      expect(upload.status).toBe(413);
      expect(upload.req.destroyed).toBe(true); // not drained to the end
      expect(upload.req.socket.bytesRead).toBeLessThan(sent);
      expect(upload.req.headers["content-length"]).toBeUndefined();
      expect(existsSync(join(root, "family-test", id, "photos", "abba", "1.png"))).toBe(false);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("process runner", () => {
  function stubSpawn() {
    const calls: { cmd: string; args: string[]; opts: any }[] = [];
    const spawn = (cmd: string, args: string[], opts: any) => {
      calls.push({ cmd, args, opts });
      const child = new EventEmitter() as any;
      child.pid = process.pid; // alive, but not a book.mjs process
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.unref = () => {};
      if (args.includes("--dry-run"))
        setTimeout(() => {
          child.stdout.emit(
            "data",
            "Estimated cost from scratch: $1.00 (worst case with redraws $2.00); cap $20 (x).\n",
          );
          child.emit("close", 0);
        }, 0);
      return child;
    };
    return { spawn, calls };
  }
  const F = "scripts/family/book.mjs";

  it("builds the exact argument arrays, runs no shell, and asks the first estimate without --cap", async () => {
    const root = makeRoot();
    const { spawn, calls } = stubSpawn();
    const runner = createProcessRunner({ repoRoot: root, nodePath: "/usr/bin/node", spawn, env: { PATH: "x" } });
    const id = "fam-0123abcd";
    const est = await runner.estimate(id, {});
    expect(est).toContain("Estimated cost from scratch");
    expect(calls[0]!.args).toEqual([F, `family-test/${id}`, "--order-id", id, "--dry-run"]);
    await runner.estimate(id, { capUsd: 12 });
    expect(calls[1]!.args).toEqual([F, `family-test/${id}`, "--order-id", id, "--cap", "12", "--dry-run"]);
    expect(runner.isRunning(id)).toBe(false); // a dry run is never "a run"

    const base = [F, `family-test/${id}`, "--order-id", id, "--cap", "20"];
    const cases: [any, string[]][] = [
      [{ until: "descriptions", capUsd: 20 }, [...base, "--stop-after", "descriptions"]],
      [{ until: "sheets", capUsd: 20 }, [...base, "--stop-after", "sheets"]],
      [{ until: "book", capUsd: 20 }, base],
      [{ until: "book", capUsd: 20, redo: { pages: [4, 14] } }, [...base, "--redo", "pages=4,14"]],
      [{ until: "sheets", capUsd: 20, redo: { pages: [3] } }, [...base, "--stop-after", "sheets", "--redo", "pages=3"]],
    ];
    for (const [opts, args] of cases) {
      calls.length = 0;
      rmSync(join(root, "orders-work", id, "ux-run.lock"), { force: true });
      await runner.start(id, opts);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.cmd).toBe("/usr/bin/node");
      expect(calls[0]!.args).toEqual(args);
      expect(calls[0]!.opts).toMatchObject({ cwd: root, shell: false });
      expect(calls[0]!.args.join(" ")).not.toContain("--redo sheets");
    }
    // sheets are redrawn by the API deleting the file, so the runner is given no sheet redo even if one is passed
    calls.length = 0;
    rmSync(join(root, "orders-work", id, "ux-run.lock"), { force: true });
    await runner.start(id, { until: "book", capUsd: 20, redo: { sheets: ["abba"] } });
    expect(calls[0]!.args).toEqual(base);
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps one run per order through a lock whose process is a live book.mjs, and drops a stale lock", async () => {
    const root = makeRoot();
    const id = "fam-aaaa0000";
    const work = join(root, "orders-work", id);
    mkdirSync(work, { recursive: true });
    const runner = createProcessRunner({ repoRoot: root, spawn: stubSpawn().spawn, env: {} });
    expect(runner.isRunning(id)).toBe(false);
    writeFileSync(join(work, "ux-run.lock"), "999999999");
    expect(runner.isRunning(id)).toBe(false);
    expect(existsSync(join(work, "ux-run.lock"))).toBe(false);
    const live: ChildProcess = realSpawn(process.execPath, ["-e", "setTimeout(()=>{},30000)", "book.mjs"], {
      stdio: "ignore",
    });
    try {
      writeFileSync(join(work, "ux-run.lock"), String(live.pid));
      if (existsSync(`/proc/${live.pid}/cmdline`)) {
        expect(runner.isRunning(id)).toBe(true);
        await expect(runner.start(id, { until: "book", capUsd: 5 })).rejects.toMatchObject({ code: "RUNNING" });
      }
    } finally {
      live.kill();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns the log tail with the handler's keys redacted", () => {
    const root = makeRoot();
    const id = "fam-bbbb1111";
    const work = join(root, "orders-work", id);
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "ux-run.log"), ["one", "key is sk-secret-value-1234", "three"].join("\n") + "\n");
    const runner = createProcessRunner({
      repoRoot: root,
      spawn: stubSpawn().spawn,
      env: { AZURE_IMAGE_API_KEY: "sk-secret-value-1234" },
    });
    const tail = runner.logTail(id, 2);
    expect(tail).toEqual(["key is [redacted]", "three"]);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("pictures and live progress (wizard fixes)", () => {
  it("a page's imageUrl names the reader copy (a .png master's copy is .jpg) and serves those bytes, not the master", async () => {
    const root = makeRoot();
    const runner = { isRunning: () => false, logTail: () => [], estimate: async () => "", start: async () => {} };
    const { server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} }));
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      const work = join(root, "orders-work", id);
      mkdirSync(join(work, "images"), { recursive: true });
      mkdirSync(join(root, "public", "orders", id, "images"), { recursive: true });
      writeFileSync(
        join(work, "pages.json"),
        JSON.stringify({
          version: 1,
          pages: { 3: { file: "page-03.png", format: "png" }, 4: { file: "page-04.png", format: "png" } },
        }),
      );
      writeFileSync(join(work, "images", "page-03.png"), PNG); // the full-size master
      writeFileSync(join(root, "public", "orders", id, "images", "page-03.jpg"), JPG); // its reader copy
      writeFileSync(join(work, "images", "page-04.png"), PNG); // a master with no copy yet
      const view = (await call(port, "GET", `/api/orders/${id}`)).json;
      const [p3, p4] = view.pages;
      expect(p3.number).toBe(3);
      expect(p3.imageUrl).toMatch(new RegExp(`^/api/orders/${id}/files/images/page-03\\.jpg\\?v=\\d+$`));
      const img = await call(port, "GET", p3.imageUrl);
      expect(img.status).toBe(200);
      expect(img.headers["content-type"]).toBe("image/jpeg");
      expect(img.body.equals(JPG)).toBe(true);
      // before the reader copy exists, the master is shown
      expect(p4.imageUrl).toMatch(/\/files\/images\/page-04\.png\?v=\d+$/);
      expect((await call(port, "GET", p4.imageUrl)).body.equals(PNG)).toBe(true);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a master newer than its reader copy (a page just drawn again) is shown from the masters folder", async () => {
    const root = makeRoot();
    const runner = { isRunning: () => false, logTail: () => [], estimate: async () => "", start: async () => {} };
    const { server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} }));
    try {
      const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
        .orderId as string;
      const work = join(root, "orders-work", id);
      const pub = join(root, "public", "orders", id, "images");
      mkdirSync(join(work, "images"), { recursive: true });
      mkdirSync(pub, { recursive: true });
      writeFileSync(
        join(work, "pages.json"),
        JSON.stringify({
          version: 1,
          pages: { 3: { file: "page-03.jpg" }, 4: { file: "page-04.png" }, 5: { file: "page-05.jpg" } },
        }),
      );
      const NEW = Buffer.concat([JPG, Buffer.from("new")]);
      const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s));
      // page 3: same name; the old copy at 10:00:00, the redrawn master at 10:00:30
      writeFileSync(join(pub, "page-03.jpg"), JPG);
      utimesSync(join(pub, "page-03.jpg"), at(0), at(0));
      writeFileSync(join(work, "images", "page-03.jpg"), NEW);
      utimesSync(join(work, "images", "page-03.jpg"), at(30), at(30));
      // page 4: a .png master with a .jpg copy, the master newer
      writeFileSync(join(pub, "page-04.jpg"), JPG);
      utimesSync(join(pub, "page-04.jpg"), at(0), at(0));
      writeFileSync(join(work, "images", "page-04.png"), PNG);
      utimesSync(join(work, "images", "page-04.png"), at(30), at(30));
      // page 5: the copy is as new as the master (boundary): the copy wins
      writeFileSync(join(pub, "page-05.jpg"), JPG);
      utimesSync(join(pub, "page-05.jpg"), at(30), at(30));
      writeFileSync(join(work, "images", "page-05.jpg"), NEW);
      utimesSync(join(work, "images", "page-05.jpg"), at(30), at(30));
      const [p3, p4, p5] = (await call(port, "GET", `/api/orders/${id}`)).json.pages;
      expect(p3.imageUrl).toMatch(new RegExp(`^/api/orders/${id}/files/masters/page-03\\.jpg\\?v=\\d+$`));
      expect(p3.drawnAt).toBe(at(30).toISOString());
      expect((await call(port, "GET", p3.imageUrl)).body.equals(NEW)).toBe(true);
      expect(p4.imageUrl).toMatch(/\/files\/masters\/page-04\.png\?v=\d+$/);
      const r4 = await call(port, "GET", p4.imageUrl);
      expect(r4.headers["content-type"]).toBe("image/png");
      expect(r4.body.equals(PNG)).toBe(true);
      expect(p5.imageUrl).toMatch(/\/files\/images\/page-05\.jpg\?v=\d+$/);
      expect((await call(port, "GET", p5.imageUrl)).body.equals(JPG)).toBe(true);
      expect((await call(port, "GET", `/api/orders/${id}/files/masters/..%2Fpage-03.jpg`)).status).toBe(404);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("tells pagesTotal (from the book), run.startedAt (from the last run), and the fake runner draws pages one by one", async () => {
    const root = makeRoot();
    const { server, port } = await listen(
      createApiHandler({ repoRoot: root, runner: createFakeRunner({ repoRoot: root, delayMs: 1 }), env: {} }),
    );
    try {
      const book = JSON.parse(readFileSync(join(root, "public", "book", "book.json"), "utf8"));
      const expected = book.pages.filter((p: any) =>
        (p.image?.cast ?? []).some((c: string) => c === "family" || c === "modern"),
      ).length;
      expect(expected).toBeGreaterThan(1);
      const created = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json;
      expect(created.pagesTotal).toBe(expected);
      expect(created.run.startedAt).toBeNull();
      const id = created.orderId as string;
      await call(port, "PUT", `/api/orders/${id}/family`, { json: { people: PEOPLE } });
      for (const pid of ["abba", "kid"])
        await call(port, "PUT", `/api/orders/${id}/photos/${pid}/1`, { raw: PNG, type: "image/png" });
      const hold = join(root, "orders-work", id, "fake-hold-pages");
      mkdirSync(join(root, "orders-work", id), { recursive: true });
      writeFileSync(hold, "");
      const before = Date.now();
      const started = await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", capUsd: 5 } });
      expect(started.status).toBe(202);
      expect(Date.parse(started.json.startedAt)).toBeGreaterThanOrEqual(before - 1000);
      // held after its first page: one page drawn, the run still going
      let view: any;
      for (let i = 0; i < 400; i++) {
        view = (await call(port, "GET", `/api/orders/${id}`)).json;
        if ((view.pages ?? []).some((p: any) => p.imageUrl)) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      await new Promise((r) => setTimeout(r, 150));
      view = (await call(port, "GET", `/api/orders/${id}`)).json;
      expect(view.run.state).toBe("running");
      expect(view.run.startedAt).toBe(started.json.startedAt);
      expect(view.pages.filter((p: any) => p.imageUrl)).toHaveLength(1);
      rmSync(hold);
      const done = await waitIdle(port, id);
      expect(done.run.state).toBe("done");
      expect(done.pages.filter((p: any) => p.imageUrl)).toHaveLength(expected);
      expect(done.run.redoPages).toBeNull();
      for (const p of done.pages)
        expect(Date.parse(p.drawnAt)).toBeGreaterThanOrEqual(Date.parse(started.json.startedAt));
      // a page redo: the run tells which pages it draws again, and the redrawn page's drawnAt is after its start
      const n = done.pages[0].number as number;
      const redo = await call(port, "POST", `/api/orders/${id}/run`, { json: { until: "book", redo: { pages: [n] } } });
      expect(redo.status).toBe(202);
      expect(redo.json.redoPages).toEqual([n]);
      const after = await waitIdle(port, id);
      expect(Date.parse(after.pages[0].drawnAt)).toBeGreaterThanOrEqual(Date.parse(redo.json.startedAt));
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("share links (local API)", () => {
  const BOOK = '{"title":"The Test Family Hanukkah"}';
  let root: string;
  let port: number;
  let server: http.Server;
  const state = { running: false };

  beforeAll(async () => {
    root = makeRoot();
    const runner = {
      isRunning: () => state.running,
      logTail: () => [],
      estimate: async () => "",
      start: async () => {},
    };
    ({ server, port } = await listen(createApiHandler({ repoRoot: root, runner, env: {} })));
  });
  afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  const newOrder = async (withBook = true) => {
    const id = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
      .orderId as string;
    if (withBook) {
      const pub = join(root, "public", "orders", id);
      mkdirSync(join(pub, "images"), { recursive: true });
      mkdirSync(join(pub, "coloring"), { recursive: true });
      writeFileSync(join(pub, "book.json"), BOOK);
      writeFileSync(join(pub, "images", "p01.png"), PNG);
      writeFileSync(join(pub, "images", "p02.jpg"), JPG);
      writeFileSync(join(pub, "book.pdf"), "%PDF-1.4 fake");
    }
    return id;
  };
  const make = async (id: string) => call(port, "POST", `/api/orders/${id}/share`);
  const tokenOf = (r: Res) => (r.json.url as string).slice("/?share=".length);
  const at = (token: string, p: string) => `/api/share/${token}/book/${p}`;

  it("creates a base64url link of 32 characters; the order view shows it and the marker stores it", async () => {
    const id = await newOrder();
    expect((await call(port, "GET", `/api/orders/${id}`)).json.share).toBeNull();
    const r = await make(id);
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(["createdAt", "url"]);
    expect(r.json.url).toMatch(/^\/\?share=[A-Za-z0-9_-]{32}$/);
    expect(Number.isNaN(Date.parse(r.json.createdAt))).toBe(false);
    expect((await call(port, "GET", `/api/orders/${id}`)).json.share).toEqual(r.json);
    expect(JSON.parse(readFileSync(join(root, "family-test", id, ".wizard.json"), "utf8")).share.token).toBe(
      tokenOf(r),
    );
  });

  it("is 409 with no finished book and while a run is going; 404 for an order the wizard did not make", async () => {
    const empty = await newOrder(false);
    expect((await make(empty)).status).toBe(409);
    const id = await newOrder();
    state.running = true;
    try {
      expect((await make(id)).status).toBe(409);
    } finally {
      state.running = false;
    }
    expect((await make(id)).status).toBe(200);
    expect((await make("fam-0000aaaa")).status).toBe(404);
    expect((await call(port, "DELETE", "/api/orders/fam-0000aaaa/share")).status).toBe(404);
  });

  it("serves book.json and pictures without any sign-in, with the privacy headers and the stored bytes", async () => {
    const id = await newOrder();
    const t = tokenOf(await make(id));
    const b = await call(port, "GET", at(t, "book.json"));
    expect(b.status).toBe(200);
    expect(b.headers["content-type"]).toBe("application/json");
    expect(b.headers["cache-control"]).toBe("private, no-cache");
    expect(b.headers["x-robots-tag"]).toBe("noindex");
    expect(b.headers["referrer-policy"]).toBe("no-referrer");
    expect(b.body.toString()).toBe(BOOK);
    const png = await call(port, "GET", at(t, "images/p01.png"));
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.body.equals(PNG)).toBe(true);
    expect((await call(port, "GET", at(t, "images/p02.jpg"))).headers["content-type"]).toBe("image/jpeg");
  });

  it("a new link replaces the old; revoking is 204 (twice too) and stops the link; the view shows none", async () => {
    const id = await newOrder();
    const t1 = tokenOf(await make(id));
    const t2 = tokenOf(await make(id));
    expect(t2).not.toBe(t1);
    expect((await call(port, "GET", at(t1, "book.json"))).status).toBe(404);
    expect((await call(port, "GET", at(t2, "book.json"))).status).toBe(200);
    expect((await call(port, "DELETE", `/api/orders/${id}/share`)).status).toBe(204);
    expect((await call(port, "GET", at(t2, "book.json"))).status).toBe(404);
    expect((await call(port, "GET", `/api/orders/${id}`)).json.share).toBeNull();
    expect((await call(port, "DELETE", `/api/orders/${id}/share`)).status).toBe(204);
  });

  it("a malformed, unknown or revoked token is one and the same 404 body", async () => {
    const id = await newOrder();
    const t = tokenOf(await make(id));
    await call(port, "DELETE", `/api/orders/${id}/share`);
    const bodies = new Set<string>();
    for (const p of [
      "/api/share/abc/book/book.json",
      `/api/share/${"A".repeat(32)}/book/book.json`,
      `/api/share/${"A".repeat(65)}/book/book.json`,
      at(t, "book.json"),
      `/api/share/%ZZ/book/book.json`,
    ]) {
      const r = await call(port, "GET", p);
      expect(r.status, p).toBe(404);
      bodies.add(r.body.toString());
    }
    expect([...bodies]).toHaveLength(1);
  });

  it("a bad path after a valid token is 400, a missing file or unsupported type 404, and photos, work files and the PDF are never served", async () => {
    const id = await newOrder();
    const t = tokenOf(await make(id));
    for (const p of ["..%2F..%2Fx.json", "a%20b.json", "a/b/c/d/e.png", "x%00.json"]) {
      expect((await call(port, "GET", at(t, p))).status, p).toBe(400);
    }
    // dot segments are folded away by the URL parser before routing: never a file outside the order's public folder
    for (const p of ["%2e%2e/%2e%2e/book.json", "a/../../../family-test/x/.wizard.json", "./book.json"]) {
      const r = await call(port, "GET", at(t, p));
      expect(r.body.toString(), p).not.toContain("consent");
      expect([200, 400, 404], p).toContain(r.status);
    }
    for (const p of ["nope.json", "book.pdf", "noext", "a.constructor", "a.__proto__", ".wizard.json"]) {
      const r = await call(port, "GET", at(t, p));
      expect(r.status, p).toBe(404);
      expect(r.body.toString()).not.toContain("%PDF");
      expect(r.body.toString()).not.toContain("consent");
    }
  });

  it("only GET works on a share URL", async () => {
    const id = await newOrder();
    const t = tokenOf(await make(id));
    for (const m of ["POST", "PUT", "DELETE"])
      expect((await call(port, m, at(t, "book.json"), m === "DELETE" ? {} : { json: {} })).status, m).not.toBe(200);
  });

  it("deleting the order invalidates the link", async () => {
    const id = await newOrder();
    const t = tokenOf(await make(id));
    expect((await call(port, "GET", at(t, "book.json"))).status).toBe(200);
    expect((await call(port, "DELETE", `/api/orders/${id}`)).status).toBe(204);
    expect((await call(port, "GET", at(t, "book.json"))).status).toBe(404);
  });

  it("a token opens only its own order", async () => {
    const a = await newOrder();
    const b = await newOrder();
    writeFileSync(join(root, "public", "orders", b, "book.json"), '{"title":"B"}');
    const ta = tokenOf(await make(a));
    const tb = tokenOf(await make(b));
    expect((await call(port, "GET", at(ta, "book.json"))).body.toString()).toBe(BOOK);
    expect((await call(port, "GET", at(tb, "book.json"))).body.toString()).toBe('{"title":"B"}');
  });
});

describe("support messages (local API)", () => {
  const SUBJECT_MAX = 120;
  const BODY_MAX = 4000;
  const JSON_MAX = 16 * 1024;
  const HOUR = 60 * 60 * 1000;
  const MISSING = "0".repeat(30);
  let root: string;
  let port: number;
  let server: http.Server;
  let clock = Date.parse("2026-12-01T12:00:00Z");
  let fakePort: number;
  let fakeServer: http.Server;

  beforeAll(async () => {
    root = makeRoot();
    const runner = { isRunning: () => false, logTail: () => [], estimate: async () => "", start: async () => {} };
    ({ server, port } = await listen(
      createApiHandler({ repoRoot: root, runner, env: { FAMILY_UX_FAKE: "1" }, now: () => clock }),
    ));
    ({ server: fakeServer, port: fakePort } = await listen(
      createApiHandler({ repoRoot: root, runner, env: {}, now: () => clock }),
    ));
  });
  afterAll(() => {
    server.close();
    fakeServer.close();
    rmSync(root, { recursive: true, force: true });
  });

  const dir = () => join(root, "family-test", ".support");
  /** Starts every test from an empty support folder at a known time. */
  const reset = () => {
    rmSync(dir(), { recursive: true, force: true });
    clock = Date.parse("2026-12-01T12:00:00Z");
  };
  const T = "/api/support/threads";
  const open = (subject = "My book", body = "Hello there", extra: object = {}, p = port) =>
    call(p, "POST", T, { json: { subject, body, ...extra } });
  const post = (tid: string, body: unknown, p = port) => call(p, "POST", `${T}/${tid}/messages`, { json: body });
  const idOf = async () => (await open()).json.id as string;
  const rawFile = (tid: string) => join(dir(), `${tid}.json`);
  /** Writes a thread file straight into the folder (states that are slow to reach through the routes). */
  function seed(id: string, over: Record<string, unknown> = {}) {
    mkdirSync(dir(), { recursive: true });
    const at = new Date(clock).toISOString();
    const t = {
      id,
      subject: "Seeded",
      orderId: null,
      status: "open",
      createdAt: at,
      updatedAt: at,
      unread: false,
      messages: [{ id: "m1", at, from: "customer", body: "x" }],
      ...over,
    };
    writeFileSync(rawFile(id), JSON.stringify(t));
    return t;
  }
  const KEYS = ["createdAt", "id", "messages", "orderId", "status", "subject", "unread", "updatedAt"];

  it("POST creates a thread (201): the six view keys, the first message from the customer, no order, read", async () => {
    reset();
    const r = await open("  My book  ", "\n Hello there \r\n second line ");
    expect(r.status).toBe(201);
    expect(Object.keys(r.json).sort()).toEqual(KEYS);
    expect(r.json.id).toMatch(/^[a-z0-9]{20,40}$/);
    expect(r.json).toMatchObject({
      subject: "My book",
      orderId: null,
      status: "open",
      unread: false,
      createdAt: new Date(clock).toISOString(),
    });
    expect(r.json.messages).toHaveLength(1);
    expect(Object.keys(r.json.messages[0]).sort()).toEqual(["at", "body", "from", "id"]);
    expect(r.json.messages[0]).toMatchObject({ from: "customer", body: "Hello there \n second line" });
    expect(JSON.parse(readFileSync(rawFile(r.json.id), "utf8")).subject).toBe("My book");
  });

  it("limits: subject and body at the maximum are fine, one more is 400; blank, missing and non-text values are 400; control characters are 400; tab and newline pass", async () => {
    reset();
    expect((await open("s".repeat(SUBJECT_MAX), "b".repeat(BODY_MAX))).status).toBe(201);
    expect((await open("s".repeat(SUBJECT_MAX + 1), "ok")).status).toBe(400);
    expect((await open("ok", "b".repeat(BODY_MAX + 1))).status).toBe(400);
    expect((await open(` ${"s".repeat(SUBJECT_MAX)} `, ` ${"b".repeat(BODY_MAX)} `)).status).toBe(201);
    expect((await open("  ", "ok")).status).toBe(400);
    expect((await open("ok", "\n\t")).status).toBe(400);
    expect((await call(port, "POST", T, { json: { body: "x" } })).status).toBe(400);
    expect((await call(port, "POST", T, { json: { subject: 4, body: "x" } })).status).toBe(400);
    expect((await call(port, "POST", T, { json: ["x"] })).status).toBe(400);
    for (const c of ["\u0000", "\u0007", "\u000b", "\u000c", "\u000d", "\u001b", "\u007f"]) {
      expect((await open(`a${c}b`, "ok")).status, `subject U+${c.charCodeAt(0).toString(16)}`).toBe(400);
      expect((await open("ok", `a${c}b`)).status, `body U+${c.charCodeAt(0).toString(16)}`).toBe(400);
    }
    expect((await open("tab\tsubject", "line\nbreak\tand tab")).status).toBe(201);
    expect(readdirSync(dir())).toHaveLength(3);
  });

  it("answers 415 for a body that is not JSON, 400 for broken JSON, and 413 past 16 KB (taking exactly 16 KB)", async () => {
    reset();
    expect(
      (await call(port, "POST", T, { raw: Buffer.from('{"subject":"a","body":"b"}'), type: "text/plain" })).status,
    ).toBe(415);
    expect((await call(port, "POST", T, { raw: Buffer.from("{ nope"), type: "application/json" })).status).toBe(400);
    const make = (n: number) => {
      const base = JSON.stringify({ subject: "s", body: "b", pad: "" });
      return Buffer.from(JSON.stringify({ subject: "s", body: "b", pad: "x".repeat(n - base.length) }));
    };
    expect((await call(port, "POST", T, { raw: make(JSON_MAX), type: "application/json" })).status).toBe(201);
    const over = await call(port, "POST", T, { raw: make(JSON_MAX + 1), type: "application/json" });
    expect(over.status).toBe(413);
    expect(over.json).toEqual({ error: "the body is too big" });
    expect(readdirSync(dir())).toHaveLength(1);
  });

  it("orderId: this wizard's own order links; a malformed or unknown id is 404; a value that is not text is 400; null is no order", async () => {
    reset();
    const order = (await call(port, "POST", "/api/orders", { json: { consent: true, adult: true } })).json
      .orderId as string;
    const ok = await open("A", "B", { orderId: order });
    expect(ok.status).toBe(201);
    expect(ok.json.orderId).toBe(order);
    expect((await open("A", "B", { orderId: null })).json.orderId).toBeNull();
    for (const orderId of ["fam-00000000", "../etc", "UPPER", "x".repeat(60), ""]) {
      const r = await open("A", "B", { orderId });
      expect(r.status, orderId).toBe(404);
      expect(r.json).toEqual({ error: "unknown order" });
    }
    for (const orderId of [7, true, ["x"], {}])
      expect((await open("A", "B", { orderId })).status, JSON.stringify(orderId)).toBe(400);
    expect(readdirSync(dir())).toHaveLength(2);
  });

  it("GET lists summaries (no messages), newest updatedAt first with ties by id descending; an empty folder is []", async () => {
    reset();
    expect((await call(port, "GET", T)).json).toEqual([]);
    const at = (n: number) => new Date(clock - n * 1000).toISOString();
    seed("a".repeat(30), { updatedAt: at(3) });
    seed("b".repeat(30), { updatedAt: at(1) });
    seed("c".repeat(30), { updatedAt: at(1) });
    seed("d".repeat(30), { updatedAt: at(2) });
    writeFileSync(join(dir(), "notes.json"), "{}");
    writeFileSync(join(dir(), `${"e".repeat(30)}.json`), "{ broken");
    const r = await call(port, "GET", T);
    expect(r.status).toBe(200);
    expect(r.json.map((t: any) => t.id)).toEqual(["c", "b", "d", "a"].map((c) => c.repeat(30)));
    for (const t of r.json) expect(Object.keys(t).sort()).toEqual(KEYS.filter((k) => k !== "messages"));
  });

  it("GET a thread answers the state after marking it read: a simulated reply is unread:true in the list and unread:false from the thread", async () => {
    reset();
    const tid = await idOf();
    clock += 1000;
    const fake = await call(port, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "We are on it." } });
    expect(fake.status).toBe(201);
    expect((await call(port, "GET", T)).json[0].unread).toBe(true);
    const view = await call(port, "GET", `${T}/${tid}`);
    expect(view.status).toBe(200);
    expect(view.json.unread).toBe(false);
    expect(view.json.messages.map((m: any) => [m.from, m.body])).toEqual([
      ["customer", "Hello there"],
      ["support", "We are on it."],
    ]);
    expect(JSON.parse(readFileSync(rawFile(tid), "utf8")).unread).toBe(false);
    expect((await call(port, "GET", T)).json[0].unread).toBe(false);
  });

  it("GET of an unknown, malformed or corrupt thread is 404", async () => {
    reset();
    for (const id of [MISSING, "short", "A".repeat(30), "a".repeat(41), "..%2f..%2fx"])
      expect((await call(port, "GET", `${T}/${id}`)).status, id).toBe(404);
    mkdirSync(dir(), { recursive: true });
    writeFileSync(rawFile("f".repeat(30)), "{ broken");
    writeFileSync(rawFile("e".repeat(30)), '{"id":"e"}');
    expect((await call(port, "GET", `${T}/${"f".repeat(30)}`)).status).toBe(404);
    expect((await call(port, "GET", `${T}/${"e".repeat(30)}`)).status).toBe(404);
  });

  it("POST messages appends a customer message (201), moves updatedAt and reopens a closed thread", async () => {
    reset();
    const tid = await idOf();
    clock += 5000;
    const closed = await call(port, "POST", `${T}/${tid}/close`);
    expect(closed.status).toBe(200);
    expect(closed.json.status).toBe("closed");
    clock += 5000;
    const r = await post(tid, { body: "  Still odd.  " });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("open");
    expect(r.json.updatedAt).toBe(new Date(clock).toISOString());
    expect(r.json.messages.map((m: any) => [m.from, m.body])).toEqual([
      ["customer", "Hello there"],
      ["customer", "Still odd."],
    ]);
  });

  it("close and reopen answer 200, move updatedAt only on a real change, and take no body", async () => {
    reset();
    const tid = await idOf();
    clock += 1000;
    const c1 = await call(port, "POST", `${T}/${tid}/close`, { raw: Buffer.from("{ not json"), type: "text/plain" });
    expect(c1.status).toBe(200);
    expect(c1.json).toMatchObject({ status: "closed", updatedAt: new Date(clock).toISOString() });
    clock += 1000;
    expect((await call(port, "POST", `${T}/${tid}/close`)).json.updatedAt).toBe(c1.json.updatedAt);
    const r = await call(port, "POST", `${T}/${tid}/reopen`);
    expect(r.json).toMatchObject({ status: "open", updatedAt: new Date(clock).toISOString() });
    expect((await call(port, "POST", `${T}/${MISSING}/close`)).status).toBe(404);
    expect((await call(port, "POST", `${T}/${MISSING}/reopen`)).status).toBe(404);
  });

  it("error order on messages is thread (404), body (415/413/400), full (409), rate (429)", async () => {
    reset();
    const old = new Date(clock - 2 * HOUR).toISOString();
    const full = "f".repeat(30);
    seed(full, {
      messages: Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, at: old, from: "customer", body: "x" })),
    });
    const url = (id: string) => `${T}/${id}/messages`;
    // thread first: an unknown thread is 404 whatever the body is
    expect((await post(MISSING, { body: "" })).status).toBe(404);
    expect((await post(MISSING, { body: "ok" })).status).toBe(404);
    // body next
    expect((await call(port, "POST", url(full), { raw: Buffer.from("{}"), type: "text/plain" })).status).toBe(415);
    expect(
      (await call(port, "POST", url(full), { raw: Buffer.alloc(JSON_MAX + 5, 0x20), type: "application/json" })).status,
    ).toBe(413);
    expect((await post(full, { body: "" })).status).toBe(400);
    // then full, before the rate limit
    for (let i = 0; i < 10; i++)
      seed(`${i}`.repeat(30), {
        messages: [{ id: "r", at: new Date(clock).toISOString(), from: "customer", body: "x" }],
      });
    const f = await post(full, { body: "x" });
    expect(f.status).toBe(409);
    expect(f.json).toEqual({ error: "this conversation is full; start a new one" });
    // and the rate limit on a thread with room
    const roomy = "9".repeat(29) + "z";
    seed(roomy);
    const rate = await post(roomy, { body: "x" });
    expect(rate.status).toBe(429);
    expect(rate.json).toEqual({ error: "too many messages; try again later" });
  });

  // Order of checks (same as the hosted API): thread 404 -> body 415/413/400 -> full 409 -> rate 429.
  it("an unknown thread with a non-JSON or too-big body is 404 (thread first), as in the hosted API", async () => {
    reset();
    const url = `${T}/${MISSING}/messages`;
    expect((await call(port, "POST", url, { raw: Buffer.from("x"), type: "text/plain" })).status).toBe(404);
    expect(
      (await call(port, "POST", url, { raw: Buffer.alloc(JSON_MAX + 5, 0x20), type: "application/json" })).status,
    ).toBe(404);
  });

  it("takes the 200th message and answers 409 for the 201st", async () => {
    reset();
    const old = new Date(clock - 2 * HOUR).toISOString();
    const tid = "c".repeat(30);
    seed(tid, {
      messages: Array.from({ length: 199 }, (_, i) => ({ id: `m${i}`, at: old, from: "customer", body: "x" })),
    });
    expect((await post(tid, { body: "200th" })).status).toBe(201);
    expect((await post(tid, { body: "201st" })).status).toBe(409);
    expect(JSON.parse(readFileSync(rawFile(tid), "utf8")).messages).toHaveLength(200);
  });

  it("allows 10 customer messages an hour (new threads included), answers 429 for the 11th, and forgets them an hour later", async () => {
    reset();
    const tid = await idOf();
    for (let i = 2; i <= 10; i++) expect((await post(tid, { body: `m${i}` })).status, `message ${i}`).toBe(201);
    const eleventh = await post(tid, { body: "m11" });
    expect(eleventh.status).toBe(429);
    expect(eleventh.json).toEqual({ error: "too many messages; try again later" });
    expect((await open("Another", "thread")).status).toBe(429);
    // support replies do not count
    expect((await call(port, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "reply" } })).status).toBe(201);
    clock += HOUR - 1;
    expect((await post(tid, { body: "almost" })).status).toBe(429);
    clock += 1;
    expect((await post(tid, { body: "now" })).status).toBe(201);
    expect(
      JSON.parse(readFileSync(rawFile(tid), "utf8")).messages.filter((m: any) => m.from === "customer"),
    ).toHaveLength(11);
  });

  it("__fake-reply exists only under FAMILY_UX_FAKE=1: it adds a support message, marks it unread, keeps a closed thread closed", async () => {
    reset();
    const tid = await idOf();
    const off = await call(fakePort, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "nope" } });
    expect(off.status).toBe(404);
    expect(JSON.parse(readFileSync(rawFile(tid), "utf8")).messages).toHaveLength(1);
    await call(port, "POST", `${T}/${tid}/close`);
    clock += 1000;
    const r = await call(port, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "  We fixed it.  " } });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("closed");
    expect(r.json.updatedAt).toBe(new Date(clock).toISOString());
    expect(r.json.messages.at(-1)).toMatchObject({ from: "support", body: "We fixed it." });
    // the view of the unread flag comes from the file: the fake reply set it
    expect(r.json.unread).toBe(true);
    expect((await call(port, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "" } })).status).toBe(400);
    expect((await call(port, "POST", `${T}/${MISSING}/__fake-reply`, { json: { body: "x" } })).status).toBe(404);
  });

  it("routes that do not exist are 404, and the list only takes GET and POST", async () => {
    reset();
    const tid = await idOf();
    expect((await call(port, "DELETE", T)).status).toBe(404);
    expect((await call(port, "POST", `${T}/${tid}/delete`)).status).toBe(404);
    expect((await call(port, "DELETE", `${T}/${tid}`)).status).toBe(404);
    expect((await call(port, "GET", "/api/support/other")).status).toBe(404);
  });

  it("logs one notice line per message with the thread id and never the text, the subject or an address", async () => {
    reset();
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const r = await open("SUBJECT-SECRET", "BODY-SECRET");
      const tid = r.json.id as string;
      await post(tid, { body: "SECOND-SECRET" });
      await call(port, "POST", `${T}/${tid}/__fake-reply`, { json: { body: "REPLY-SECRET" } });
      const lines = spy.mock.calls.map((c) => c.map(String).join(" ")).filter((l) => l.includes("support notice"));
      expect(lines).toEqual([
        `support notice: new message on thread ${tid}`,
        `support notice: new message on thread ${tid}`,
        `support notice: reply on thread ${tid}`,
      ]);
      expect(spy.mock.calls.map((c) => c.join(" ")).join("\n")).not.toMatch(/SECRET|@/);
    } finally {
      spy.mockRestore();
    }
  });
});
