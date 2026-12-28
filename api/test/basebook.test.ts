// An order's base book: POST /api/orders { baseBook }, OrderView.baseBook, and the workspace copy of that book's files.
import { existsSync, promises as fsp, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import { runFamilyBook } from "../src/pipeline.js";
import type { OrderRecord, Stores } from "../src/ports.js";
import { type ActivityDeps, runStage, type StageInput } from "../src/workflow/activities.js";
import { BaseBookError, hydrate, MAX_CACHED_BOOKS } from "../src/workflow/workspace.js";
import { cleanTempRoots, enc, makeHarness, PNG, seedCatalog, seedOrder, tempRoot } from "./helpers.js";

// The print PDF is built for real up to the browser step; rendering is stubbed (no browser in these tests).
vi.mock("../../scripts/pdf/render.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  renderPdf: async ({ pages, outFile }: { pages: unknown[]; outFile: string }) => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(outFile, "%PDF-fake");
    return { file: outFile, bytes: 9, pages: pages.length, coverPictureHeightIn: 4 };
  },
}));

afterEach(cleanTempRoots);

const create = (h: ReturnType<typeof makeHarness>, json: Record<string, unknown> = {}) =>
  h.call("POST", "/api/orders", { json: { consent: true, adult: true, ...json } });

describe("POST /api/orders baseBook", () => {
  it("defaults to hanukkah, with the empty-catalog fallback", async () => {
    const h = makeHarness();
    const r = await create(h);
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("hanukkah");
    expect((await h.stores.orders.get(r.json.orderId))?.baseBook).toBe("hanukkah");
    expect((await create(h, { baseBook: "hanukkah" })).status).toBe(201);
  });

  it("records a published, personalizable catalog book and shows it on every view", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "sample");
    const r = await create(h, { baseBook: "sample" });
    expect(r.status).toBe(201);
    expect(r.json.baseBook).toBe("sample");
    expect((await h.stores.orders.get(r.json.orderId))?.baseBook).toBe("sample");
    const got = await h.call("GET", `/api/orders/${r.json.orderId}`);
    expect(got.json.baseBook).toBe("sample");
  });

  it("answers 400 for an unknown, draft, hidden, not-personalizable or malformed book", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "draft1", { status: "draft" });
    await seedCatalog(h.stores, "hid", { status: "hidden" });
    await seedCatalog(h.stores, "plain", { personalizable: false });
    for (const baseBook of ["nope", "draft1", "hid", "plain", "Bad Id", 7, ""]) {
      const r = await create(h, { baseBook });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe("this book cannot be personalized");
    }
  });

  it("still accepts hanukkah when the store holds only other books (a draft or published one)", async () => {
    const h = makeHarness();
    await seedCatalog(h.stores, "sample", { status: "draft" });
    expect((await create(h, { baseBook: "hanukkah" })).status).toBe(201);
    await seedCatalog(h.stores, "other");
    expect((await create(h)).status).toBe(201);
  });

  it("refuses hanukkah when a stored hanukkah record is hidden or not personalizable", async () => {
    const hidden = makeHarness();
    await seedCatalog(hidden.stores, "hanukkah", { status: "hidden" });
    expect((await create(hidden, { baseBook: "hanukkah" })).status).toBe(400);
    const plain = makeHarness();
    await seedCatalog(plain.stores, "hanukkah", { personalizable: false });
    expect((await create(plain)).status).toBe(400);
  });

  it("keeps owner isolation and admin read access", async () => {
    const h = makeHarness({ env: Object.fromEntries([["OWNER_EMAIL", "owner@example.com"]]) });
    await seedCatalog(h.stores, "sample");
    const id = (await create(h, { baseBook: "sample" })).json.orderId;
    expect((await h.call("GET", `/api/orders/${id}`, { who: "bob" })).status).toBe(404);
    const admin = await h.call("GET", `/api/orders/${id}`, { who: "u-owner", email: "owner@example.com" });
    expect(admin.status).toBe(200);
    expect(admin.json.baseBook).toBe("sample");
  });

  it("reports hanukkah for an old record without baseBook", async () => {
    const h = makeHarness();
    await seedOrder(h.stores, { id: "fam-00000001" });
    const r = await h.call("GET", "/api/orders/fam-00000001");
    expect(r.json.baseBook).toBe("hanukkah");
  });
});

// ------------------------------------------------------------------ the workspace holds the stored base book

/** A 6-page book with its own cast (not Hanukkah): a cover and five pages, each with a picture. */
function sixPageBook(version: string, title = "The Scribe's Lamp") {
  const pages = Array.from({ length: 6 }, (_, n) => ({
    number: n,
    title: n === 0 ? "Cover" : `Page ${n}`,
    text: n === 0 ? [] : [`Words of page ${n}.`],
    image: {
      file: `images/p0${n}-aa11bb2${n}.jpg`,
      alt: `alt ${n}`,
      prompt: `A scribe lights lamp ${n}.`,
      cast: n % 2 ? ["family", "scribe"] : ["scribe"],
    },
    ...(n === 0 ? {} : { coloring: { file: `coloring/p0${n}-aa11bb2${n}.png` } }),
  }));
  return {
    title,
    version,
    language: "en",
    imageStyle: "Simple watercolor.",
    coloringStyle: "Simple outline.",
    cast: { scribe: "A scribe.", family: "The family reading together." },
    family: {
      setting: "a lamplit scriptorium in a made-up hill town",
      clothing: "plain wool robes and cloth caps",
      heroes: ["scribe"],
      notes: [],
      mouse: { name: "ink mouse", look: "a little mouse with an ink-stained cap" },
    },
    glossary: [],
    pages,
  };
}

interface Seeded {
  stores: Stores;
  pictures: string[];
}

/** Stores a book's versions and the pool files its pages name (masters too, with a reader-copies record). */
async function seedBook(
  stores: Stores,
  id: string,
  versions: string[],
  opts: { skip?: string[]; current?: string; dropMasters?: boolean } = {},
): Promise<Seeded> {
  const pictures: string[] = [];
  for (const v of versions) {
    await stores.files.put(
      "books",
      id,
      `v/${v}/book.json`,
      enc(JSON.stringify(sixPageBook(v, `Book ${v}`))),
      "application/json",
    );
  }
  const record: Record<string, unknown> = {};
  for (const page of sixPageBook("1.0.0").pages) {
    for (const part of [page.image, "coloring" in page ? page.coloring : null]) {
      if (!part) continue;
      const rel = part.file;
      const name = rel.slice(rel.indexOf("/") + 1);
      const group = rel.slice(0, rel.indexOf("/"));
      pictures.push(rel);
      if (opts.skip?.includes(rel)) continue;
      await stores.files.put("books", id, `pool/${rel}`, PNG, "image/png");
      const master = name.replace(/\.[^.]+$/, ".png");
      record[rel] = { master };
      if (!opts.dropMasters) await stores.files.put("books", id, `pool/art/${group}/${master}`, PNG, "image/png");
    }
  }
  await stores.files.put(
    "books",
    id,
    "pool/reader-copies.json",
    enc(JSON.stringify({ version: 1, files: record })),
    "application/json",
  );
  const current = opts.current ?? versions[versions.length - 1];
  await stores.catalog.put({
    id,
    title: `Book ${id}`,
    language: "en",
    status: "published",
    sortOrder: 10,
    version: current,
    personalizable: true,
    bundle: { kind: "stored", bookUrl: `/api/books/${id}/book.json` },
    updatedAt: "2026-12-01T12:00:00.000Z",
  });
  return { stores, pictures };
}

const dirs = () => ({ ws: path.join(tempRoot("fbws-"), "ws"), cacheDir: path.join(tempRoot("fbpool-"), "pool") });
const titleIn = (dir: string, rel: string) => JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8")).title;

describe("workspace holds the stored, pinned base book", () => {
  it("writes the pinned book.json, its pool pictures and masters and the record into the bookPaths layout, with no repo", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000002", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    await hydrate(stores, order, ws, { cacheDir });
    const read = (rel: string) => readFileSync(path.join(ws, ...rel.split("/")), "utf8");
    expect(titleIn(ws, "public/books/scribe/book.json")).toBe("Book 1.0.0");
    expect(existsSync(path.join(ws, "public/books/scribe/images/p01-aa11bb21.jpg"))).toBe(true);
    expect(existsSync(path.join(ws, "public/books/scribe/coloring/p05-aa11bb25.png"))).toBe(true);
    expect(existsSync(path.join(ws, "art/books/scribe/images/p01-aa11bb21.png"))).toBe(true);
    expect(existsSync(path.join(ws, "art/books/scribe/coloring/p05-aa11bb25.png"))).toBe(true);
    expect(JSON.parse(read("art/books/scribe/reader-copies.json")).files["images/p01-aa11bb21.jpg"].master).toBe(
      "p01-aa11bb21.png",
    );
    expect(existsSync(path.join(ws, "public/book/book.json"))).toBe(false);
    expect(JSON.parse(read("family-test/fam-00000002/family.json")).baseBook).toBe("scribe");
  });

  it("puts Hanukkah in its own layout and tells nothing about a repo", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "hanukkah", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000003", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    await hydrate(stores, order, ws, { cacheDir });
    expect(titleIn(ws, "public/book/book.json")).toBe("Book 1.0.0");
    expect(existsSync(path.join(ws, "public/images/p01-aa11bb21.jpg"))).toBe(true);
    expect(existsSync(path.join(ws, "art/images/p01-aa11bb21.png"))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(ws, "family-test/fam-00000003/family.json"), "utf8")).baseBook).toBe(
      "hanukkah",
    );
  });

  it("downloads each pool file once per machine: a second run on the same cache reads none", async () => {
    const base = createFsStores(tempRoot());
    await seedBook(base, "scribe", ["1.0.0"]);
    const poolReads: string[] = [];
    const stores: Stores = {
      ...base,
      files: {
        ...base.files,
        get: async (area, id, p) => {
          if (p.startsWith("pool/") && p !== "pool/reader-copies.json") poolReads.push(p);
          return base.files.get(area, id, p);
        },
      },
    };
    const order = await seedOrder(stores, { id: "fam-00000004", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    await hydrate(stores, order, ws, { cacheDir });
    expect(poolReads.length).toBe(22); // 11 reader copies and 11 masters
    poolReads.length = 0;
    await hydrate(stores, order, ws, { cacheDir });
    expect(poolReads).toEqual([]);
    expect(existsSync(path.join(ws, "public/books/scribe/images/p02-aa11bb22.jpg"))).toBe(true);
  });

  it("keeps the pinned version after a new one is published", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000005", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const first = dirs();
    await hydrate(stores, order, first.ws, { cacheDir: first.cacheDir });
    expect(titleIn(first.ws, "public/books/scribe/book.json")).toBe("Book 1.0.0");
    // a publish after the order started: a new version, and the catalog entry points at it
    await seedBook(stores, "scribe", ["1.0.0", "1.1.0"]);
    const second = dirs();
    await hydrate(stores, order, second.ws, { cacheDir: second.cacheDir });
    expect(titleIn(second.ws, "public/books/scribe/book.json")).toBe("Book 1.0.0");
  });

  it("an order made before pinning uses its foundationVersion when stored, else the current version, with a log line", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "hanukkah", ["1.4.0", "1.5.1"]);
    const old = await seedOrder(stores, { id: "fam-00000006" });
    await stores.files.put(
      "orders",
      old.id,
      "book.json",
      enc(JSON.stringify({ personalization: { foundationVersion: "1.4.0" } })),
      "application/json",
    );
    const lines: string[] = [];
    const a = dirs();
    await hydrate(stores, old, a.ws, { cacheDir: a.cacheDir, log: (m) => lines.push(m) });
    expect(titleIn(a.ws, "public/book/book.json")).toBe("Book 1.4.0");
    expect(lines.join("\n")).toContain("no pinned base book version");
    // only 1.5.1 stored: the foundationVersion 1.4.0 is gone, the current version is used
    const only = createFsStores(tempRoot());
    await seedBook(only, "hanukkah", ["1.5.1"]);
    const old2 = await seedOrder(only, { id: "fam-00000007" });
    await only.files.put(
      "orders",
      old2.id,
      "book.json",
      enc(JSON.stringify({ personalization: { foundationVersion: "1.4.0" } })),
      "application/json",
    );
    const b = dirs();
    const lines2: string[] = [];
    await hydrate(only, old2, b.ws, { cacheDir: b.cacheDir, log: (m) => lines2.push(m) });
    expect(titleIn(b.ws, "public/book/book.json")).toBe("Book 1.5.1");
    expect(lines2.join("\n")).toContain("1.5.1");
  });

  it("stops with a plain message when the pinned version is not stored", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000008", baseBook: "scribe", baseBookVersion: "2.0.0" });
    const { ws, cacheDir } = dirs();
    const err = await hydrate(stores, order, ws, { cacheDir }).catch((e) => e);
    expect(err).toBeInstanceOf(BaseBookError);
    expect(err.message).toBe('The book "scribe" version 2.0.0 is no longer stored, so this order cannot be worked on.');
  });

  it("stops with a plain message naming a missing picture, before anything is downloaded", async () => {
    const base = createFsStores(tempRoot());
    const { pictures } = await seedBook(base, "scribe", ["1.0.0"], { skip: ["images/p03-aa11bb23.jpg"] });
    expect(pictures).toContain("images/p03-aa11bb23.jpg");
    let pictureReads = 0;
    const stores: Stores = {
      ...base,
      files: {
        ...base.files,
        get: async (area, id, p) => {
          if (/^pool\/(images|coloring)\//.test(p)) pictureReads++;
          return base.files.get(area, id, p);
        },
      },
    };
    const order = await seedOrder(stores, { id: "fam-00000009", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    const err = await hydrate(stores, order, ws, { cacheDir }).catch((e) => e);
    expect(err).toBeInstanceOf(BaseBookError);
    expect(err.message).toContain("is missing 1 picture(s) in storage (images/p03-aa11bb23.jpg)");
    expect(pictureReads).toBe(0);
    expect(existsSync(path.join(cacheDir, "scribe"))).toBe(false);
  });
});

describe("the pool cache and the run log", () => {
  it("removes the temporary file when a cache write fails", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-0000000e", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    // a non-empty folder where a picture file belongs: the final rename fails
    const blocked = path.join(cacheDir, "scribe", "pool", "images", "p01-aa11bb21.jpg");
    mkdirSync(path.join(blocked, "x"), { recursive: true });
    await expect(hydrate(stores, order, ws, { cacheDir })).rejects.toThrow();
    const left = readdirSync(path.join(cacheDir, "scribe", "pool", "images")).filter((f) => f.endsWith(".tmp"));
    expect(left).toEqual([]);
  });

  it("keeps at most MAX_CACHED_BOOKS book folders, least recently used first", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-0000000f", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    for (let i = 0; i < MAX_CACHED_BOOKS + 2; i++) {
      const d = path.join(cacheDir, `old-${i}`);
      mkdirSync(d, { recursive: true });
      utimesSync(d, new Date(2020, 0, 1 + i), new Date(2020, 0, 1 + i));
    }
    await hydrate(stores, order, ws, { cacheDir });
    const left = readdirSync(cacheDir).sort();
    expect(left.length).toBe(MAX_CACHED_BOOKS);
    expect(left).toContain("scribe");
    expect(left).not.toContain("old-0");
    expect(left).not.toContain("old-1");
    expect(left).not.toContain("old-2");
    expect(left).toContain("old-9");
  });

  it("never removes the folder of a run that is still reading it", async () => {
    const base = createFsStores(tempRoot());
    await seedBook(base, "scribe", ["1.0.0"]);
    await seedBook(base, "other", ["1.0.0"]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let started: () => void = () => undefined;
    const reading = new Promise<void>((r) => {
      started = r;
    });
    const stores: Stores = {
      ...base,
      files: {
        ...base.files,
        get: async (area, id, p) => {
          if (id === "scribe" && p.startsWith("pool/") && p !== "pool/reader-copies.json") {
            started();
            await gate;
          }
          return base.files.get(area, id, p);
        },
      },
    };
    const a = await seedOrder(stores, { id: "fam-00000010", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const b = await seedOrder(stores, { id: "fam-00000011", baseBook: "other", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    const first = hydrate(stores, a, ws, { cacheDir });
    await reading;
    mkdirSync(path.join(cacheDir, "scribe"), { recursive: true });
    utimesSync(path.join(cacheDir, "scribe"), new Date(2000, 0, 1), new Date(2000, 0, 1));
    for (let i = 0; i < MAX_CACHED_BOOKS + 1; i++) mkdirSync(path.join(cacheDir, `old-${i}`), { recursive: true });
    await hydrate(stores, b, dirs().ws, { cacheDir });
    expect(existsSync(path.join(cacheDir, "scribe"))).toBe(true);
    release();
    await first;
  });

  it("a prune that is still removing a folder cannot delete files a starting hydrate has just cached", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    await seedBook(stores, "other", ["1.0.0"]);
    const a = await seedOrder(stores, { id: "fam-00000014", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const b = await seedOrder(stores, { id: "fam-00000015", baseBook: "other", baseBookVersion: "1.0.0" });
    const { cacheDir } = dirs();
    await hydrate(stores, a, dirs().ws, { cacheDir });
    utimesSync(path.join(cacheDir, "scribe"), new Date(2000, 0, 1), new Date(2000, 0, 1));
    for (let i = 0; i < MAX_CACHED_BOOKS; i++) mkdirSync(path.join(cacheDir, `old-${i}`), { recursive: true });
    const realRm = fsp.rm;
    let gated = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let removing: () => void = () => undefined;
    const sawRm = new Promise<void>((r) => {
      removing = r;
    });
    const spy = vi.spyOn(fsp, "rm").mockImplementation(async (target, opts) => {
      if (!gated && String(target).includes("scribe")) {
        gated = true;
        removing();
        await gate;
      }
      return realRm(target, opts);
    });
    try {
      const pruning = hydrate(stores, b, dirs().ws, { cacheDir });
      await sawRm; // the prune is now waiting inside its removal of the scribe folder
      const ws = dirs().ws;
      await hydrate(stores, a, ws, { cacheDir });
      release();
      await pruning;
      expect(existsSync(path.join(ws, "public/books/scribe/images/p01-aa11bb21.jpg"))).toBe(true);
      expect(existsSync(path.join(cacheDir, "scribe", "pool", "images", "p01-aa11bb21.jpg"))).toBe(true);
      expect(readdirSync(cacheDir).filter((n) => n.startsWith(".trash-"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("a leftover trash folder is not a book and is removed by the next prune", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000016", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    for (let i = 0; i < MAX_CACHED_BOOKS + 1; i++)
      mkdirSync(path.join(cacheDir, `.trash-x${i}-scribe`), { recursive: true });
    await hydrate(stores, order, ws, { cacheDir });
    expect(readdirSync(cacheDir)).toEqual(["scribe"]);
  });

  it("downloads a cached file again once when it vanishes during the hydrate", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000017", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    await hydrate(stores, order, dirs().ws, { cacheDir }); // fills the cache
    const realCopy = fsp.copyFile;
    let vanished = 0;
    const spy = vi.spyOn(fsp, "copyFile").mockImplementation(async (src, dst, mode) => {
      if (vanished++ === 0) rmSync(String(src)); // another process removes the file just before the copy
      return realCopy(src, dst, mode);
    });
    try {
      await hydrate(stores, order, ws, { cacheDir });
    } finally {
      spy.mockRestore();
    }
    expect(vanished).toBeGreaterThan(1);
    expect(existsSync(path.join(ws, "public/books/scribe/images/p01-aa11bb21.jpg"))).toBe(true);
  });

  it("writes one line, with no path, when a recorded master is not stored", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"], { dropMasters: true });
    const order = await seedOrder(stores, { id: "fam-00000012", baseBook: "scribe", baseBookVersion: "1.0.0" });
    const { ws, cacheDir } = dirs();
    const lines: string[] = [];
    await hydrate(stores, order, ws, { cacheDir, log: (m) => lines.push(m) });
    expect(lines).toEqual(["A full-size picture of the base book is not stored; the print uses its reader copy."]);
  });
});

// ------------------------------------------------------------------ runStage on a stored base

async function must(stores: Stores, id: string): Promise<OrderRecord> {
  const o = await stores.orders.get(id);
  if (!o) throw new Error(`order ${id} not found`);
  return o;
}

async function stageOn(stores: Stores, order: OrderRecord, run: NonNullable<ActivityDeps["run"]>) {
  const root = tempRoot("fbstage-");
  const deps: ActivityDeps = {
    stores,
    run,
    env: Object.fromEntries([
      ["REQUESTS_PER_MINUTE", "6000"],
      ["FAMILY_ORDER_CAP", "20"],
    ]),
    workspaceRoot: path.join(root, "ws"),
    poolCacheDir: path.join(root, "pool"),
    persistEveryMs: 60_000,
    now: () => new Date("2026-12-01T13:00:00Z"),
  };
  const running = { ...order.run, state: "running" as const, until: "book", instanceId: "inst-1", capUsd: 5 };
  await stores.orders.put({ ...(await must(stores, order.id)), run: running });
  return {
    deps,
    result: () => runStage({ orderId: order.id, req: { until: "book", capUsd: 5 }, instanceId: "inst-1" }, deps),
  };
}

describe("runStage on a stored base", () => {
  it("a missing base picture ends the run with no pipeline call and a plain message on the record", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"], { skip: ["coloring/p02-aa11bb22.png"] });
    const order = await seedOrder(stores, { id: "fam-0000000a", baseBook: "scribe", baseBookVersion: "1.0.0" });
    let calls = 0;
    const { result } = await stageOn(stores, order, (async () => {
      calls++;
      return { exitCode: 0, summary: "" };
    }) as unknown as NonNullable<ActivityDeps["run"]>);
    const r = await result();
    expect(calls).toBe(0);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("is missing 1 picture(s) in storage (coloring/p02-aa11bb22.png)");
    const o = await must(stores, order.id);
    expect(o.run).toMatchObject({ state: "failed", error: r.error });
    expect(await stores.costs.listByOrder(order.id)).toEqual([]);
  });

  it("an unpinned old order keeps the version its first run resolved, even after a newer publish and a retry", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "hanukkah", ["1.0.0"]);
    const order = await seedOrder(stores, { id: "fam-00000013" });
    const titles: string[] = [];
    let attempt = 0;
    const { deps } = await stageOn(stores, order, (async (_o: unknown, d: { repoRoot: string }) => {
      titles.push(JSON.parse(readFileSync(path.join(d.repoRoot, "public", "book", "book.json"), "utf8")).title);
      if (++attempt === 1) throw new Error("transient");
      return { exitCode: 0, summary: "ok" };
    }) as unknown as NonNullable<ActivityDeps["run"]>);
    const req: StageInput = { orderId: order.id, req: { until: "book", capUsd: 5 }, instanceId: "inst-1" };
    await expect(runStage(req, deps)).rejects.toThrow();
    expect((await must(stores, order.id)).baseBookVersion).toBe("1.0.0");
    await seedBook(stores, "hanukkah", ["1.0.0", "1.1.0"]); // a publish between the two attempts
    await runStage(req, deps);
    expect(titles).toEqual(["Book 1.0.0", "Book 1.0.0"]);
  });

  it("an old order (foundationVersion 1.4.0, only 1.5.1 stored) resumes and redoes a page on 1.5.1", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "hanukkah", ["1.5.1"]);
    const order = await seedOrder(stores, { id: "fam-0000000b" });
    await stores.files.put(
      "orders",
      order.id,
      "book.json",
      enc(JSON.stringify({ personalization: { foundationVersion: "1.4.0" } })),
      "application/json",
    );
    await stores.files.put("work", order.id, "state.json", enc('{"status":"done"}'), "application/json");
    const seen: Array<{ opts: Record<string, unknown>; base: string; resumed: boolean }> = [];
    const { deps } = await stageOn(stores, order, (async (opts: Record<string, unknown>, d: { repoRoot: string }) => {
      const book = JSON.parse(readFileSync(path.join(d.repoRoot, "public", "book", "book.json"), "utf8"));
      seen.push({
        opts,
        base: book.title,
        resumed: existsSync(path.join(d.repoRoot, "orders-work", order.id, "state.json")),
      });
      return { exitCode: 0, summary: "ok" };
    }) as unknown as NonNullable<ActivityDeps["run"]>);
    const r = await runStage(
      { orderId: order.id, req: { until: "book", capUsd: 5, redo: { pages: [3] } }, instanceId: "inst-1" },
      deps,
    );
    expect(r.error).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0].base).toBe("Book 1.5.1");
    expect(seen[0].opts).toMatchObject({ redo: "pages=3" });
    expect(seen[0].resumed).toBe(true); // the saved state came back: the run resumes
  });
});

// ------------------------------------------------------------------ a whole order on a stored non-Hanukkah base

const res = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });

describe("a whole order on a stored 6-page base with its own cast", () => {
  it("personalizes it through book.json and a PDF with no book in any repo, and the fakes see no lampstand work", async () => {
    const stores = createFsStores(tempRoot());
    await seedBook(stores, "scribe", ["1.0.0"]);
    const order = await seedOrder(stores, {
      id: "fam-0000000d",
      baseBook: "scribe",
      baseBookVersion: "1.0.0",
      family: {
        people: [
          { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
          { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9" },
        ],
      },
    });
    await stores.files.put("photos", order.id, "ima/one.png", PNG, "image/png");
    await stores.files.put("photos", order.id, "ava/one.png", PNG, "image/png");
    const claude: string[] = [];
    const client = {
      apiKey: "claude-key-123456",
      messages: {
        create: async (req: { system: unknown; messages: Array<{ content: unknown }> }) => {
          const sys = String(req.system);
          claude.push(sys.slice(0, 60));
          let payload: unknown;
          if (/check one picture that a family/i.test(sys))
            payload = { usable: true, problems: [], ageGroupGuess: "adult" };
          else if (/how one person looks/i.test(sys))
            payload = {
              description: "A warm person with dark hair and brown eyes.",
              hair: "dark",
              eyes: "brown",
              skinTone: "olive",
              glasses: false,
              facialHair: "none",
              expression: "smile",
              apparentAgeGroup: "adult",
            };
          else if (/plan which members/i.test(sys))
            payload = { pages: [1, 3, 5].map((number) => ({ number, members: ["ima", "ava"] })) };
          else if (/adapt one page/i.test(sys)) {
            const head = JSON.parse(String(req.messages[0].content).split("\n\nProblems")[0]);
            payload = {
              members: head.membersToShow,
              prompt: `${head.membersToShow.join(" and ")} share the moment. Zebra${head.page.number}.`,
              alt: `alt ${head.page.number}`,
            };
          } else if (/count the branches of the Temple lampstand/i.test(sys)) payload = { present: true, branches: 7 };
          else {
            const head = JSON.parse((req.messages[0].content as Array<{ text: string }>)[0].text);
            payload = {
              pass: true,
              peopleCount: 2,
              likeness: Object.fromEntries(head.members.map((m: { id: string }) => [m.id, 4])),
              problems: [],
              mouseSpot: null,
              lampstand: { present: false, branches: null },
            };
          }
          return {
            ...Object.fromEntries([["stop_reason", "end_turn"]]),
            content: [{ type: "text", text: JSON.stringify(payload) }],
            usage: Object.fromEntries([
              ["input_tokens", 100],
              ["output_tokens", 50],
            ]),
          };
        },
      },
    };
    let images = 0;
    const fetchImpl = async () => {
      const png = Buffer.concat([Buffer.from(PNG), Buffer.from(`IMG-${++images}`)]);
      return res(200, { data: [Object.fromEntries([["b64_json", png.toString("base64")]])] });
    };
    const logs: string[] = [];
    const run = (async (opts: Parameters<typeof runFamilyBook>[0], d: Parameters<typeof runFamilyBook>[1]) =>
      runFamilyBook(opts, {
        ...d,
        client,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        pacer: { wait: async () => undefined },
        sleep: async () => undefined,
        log: (m: string) => logs.push(m),
      })) as unknown as NonNullable<ActivityDeps["run"]>;
    const { deps } = await stageOn(stores, order, run);
    deps.env = Object.fromEntries([
      ["ANTHROPIC_FOUNDRY_BASE_URL", "http://127.0.0.1:1"],
      ["ANTHROPIC_FOUNDRY_API_KEY", "claude-key-123456"],
      ["AZURE_IMAGE_ENDPOINT", "http://127.0.0.1:1"],
      ["AZURE_IMAGE_API_KEY", "image-key-123456"],
      ["AZURE_AUTH", "api-key"],
      ["REQUESTS_PER_MINUTE", "6000"],
      ["FAMILY_ORDER_CAP", "20"],
    ]);
    const r = await runStage({ orderId: order.id, req: { until: "book", capUsd: 20 }, instanceId: "inst-1" }, deps);
    expect(logs.filter((l) => /PROBLEM|FAILED/.test(l))).toEqual([]);
    expect(r).toMatchObject({ ok: true, status: "done" });
    const stored = await stores.files.get("orders", order.id, "book.json");
    const book = JSON.parse(new TextDecoder().decode(stored?.bytes));
    expect(book.title).toBe("Book 1.0.0");
    expect(book.personalization).toMatchObject({ baseBook: "scribe", foundationVersion: "1.0.0" });
    expect(book.personalization.pages.map((p: { number: number }) => p.number)).toEqual([1, 3, 5]);
    expect(book.pages[1].image.file).toContain(`orders/${order.id}/images/`);
    expect(book.pages[2].image.file).toBe("images/p02-aa11bb22.jpg"); // not a family page: the base picture stays
    expect(await stores.files.get("pdf", order.id, "book.pdf")).not.toBeNull();
    expect(claude.some((c) => /lampstand/i.test(c))).toBe(false);
  }, 60_000);
});
