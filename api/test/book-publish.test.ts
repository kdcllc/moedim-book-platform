// Publish, check, restore and from-published of a book project, called straight on the filesystem stores.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createFsStores } from "../src/adapters/fs.js";
import type { AdminContext } from "../src/core/admin.js";
import { handleBookPublish } from "../src/core/book-publish.js";
import { serveBook } from "../src/core/book-serve.js";
import { textHash } from "../src/pipeline.js";
import type { AuditEntry, BookPageDraft, BookProjectRecord, CoreRequest, Stores } from "../src/ports.js";
import { ConflictError } from "../src/ports.js";
import { bookRecord, catalogEntry, cleanTempRoots, dec, enc, JPG, PNG, REPO, tempRoot } from "./helpers.js";

afterAll(cleanTempRoots);

const ID = "purim";

function setup(wrap?: (s: Stores) => Stores) {
  const audits: AuditEntry[] = [];
  const base = createFsStores(tempRoot());
  const raw: Stores = {
    ...base,
    audit: {
      add: async (e) => {
        audits.push(e);
      },
    },
  };
  const stores = wrap ? wrap(raw) : raw;
  const ctx = {
    stores,
    env: {},
    iso: () => "2026-12-02T10:00:00.000Z",
    userHash: (u: string) => u,
    jsonBody: (r: CoreRequest) => JSON.parse(dec(r.body as Uint8Array)),
    settingsNow: async () => ({ orderCapUsd: 20 }),
    actorHash: "actor-1",
  } as unknown as AdminContext;
  return { stores, raw, ctx, audits };
}

const req = (method: string, body?: unknown): CoreRequest => ({
  method,
  path: "/x",
  query: {},
  headers: {},
  body: body === undefined ? null : enc(JSON.stringify(body)),
  remoteHost: "",
});
const run = (
  ctx: AdminContext,
  action: "from-published" | "check" | "publish" | "restore",
  body?: unknown,
  id = ID,
  method?: string,
) => handleBookPublish(ctx, req(method ?? (action === "check" ? "GET" : "POST"), body), id, action);
const json = (r: { body: unknown }) => JSON.parse(r.body instanceof Uint8Array ? dec(r.body) : String(r.body));

/** One page that is ready: approved, with a current accepted picture and (unless the cover) a coloring page. */
function page(n: number, over: Partial<BookPageDraft> = {}): BookPageDraft {
  const text = [`Words of page ${n}`];
  const hash = textHash({ text });
  return {
    number: n,
    title: `Page ${n}`,
    text,
    references: [],
    source: "admin",
    approved: true,
    approvedHash: hash,
    scene: { prompt: `Scene ${n}`, alt: `Alt ${n}`, cast: [], forText: hash },
    image: { file: `p0${n}-aaaa${n}.jpg`, accepted: true, previous: null, forText: hash },
    coloring: n === 0 ? null : { file: `p0${n}-aaaa${n}.png`, previous: null, forImage: `p0${n}-aaaa${n}.jpg` },
    ...over,
  };
}

async function putDraftFiles(stores: Stores, pages: BookPageDraft[]) {
  for (const p of pages) {
    if (p.image) {
      await stores.files.put("books", ID, `draft/images/${p.image.file}`, JPG, "image/jpeg");
      await stores.files.put("books", ID, `draft/art/images/${p.image.file.replace(".jpg", ".png")}`, PNG, "image/png");
    }
    if (p.coloring) await stores.files.put("books", ID, `draft/coloring/${p.coloring.file}`, PNG, "image/png");
  }
}

async function readyProject(stores: Stores, over: Partial<BookProjectRecord> = {}) {
  const pages = [page(0), page(1), page(2)];
  await putDraftFiles(stores, pages);
  return stores.books.create(
    bookRecord(ID, {
      step: "pictures",
      subtitle: "A story",
      pages,
      style: { imageStyle: "watercolor", coloringStyle: "line art", promptRules: ["no names"] },
      cast: [
        { id: "esther", description: "a queen", main: false, sheet: null, sheetApproved: false, previousSheet: null },
      ],
      ...over,
    }),
  );
}

/** Changes the words of page n and brings its approval, picture and coloring page up to date (new file names). */
async function reword(stores: Stores, n: number, words: string, tag: string) {
  const cur = (await stores.books.get(ID)) as BookProjectRecord;
  const text = [words];
  const hash = textHash({ text });
  const img = `p0${n}-${tag}.jpg`;
  const col = `p0${n}-${tag}.png`;
  const next = cur.pages.map((p) =>
    p.number === n
      ? {
          ...p,
          text,
          approvedHash: hash,
          scene: { ...(p.scene as NonNullable<typeof p.scene>), forText: hash },
          image: { file: img, accepted: true, previous: null, forText: hash },
          coloring: { file: col, previous: null, forImage: img },
        }
      : p,
  );
  await stores.files.put("books", ID, `draft/images/${img}`, JPG, "image/jpeg");
  await stores.files.put("books", ID, `draft/coloring/${col}`, PNG, "image/png");
  await stores.books.put({ ...cur, pages: next });
}

const publicBook = async (stores: Stores) =>
  serveBook(stores, {
    method: "GET",
    path: `/api/books/${ID}/book.json`,
    query: {},
    headers: {},
    body: null,
    remoteHost: "",
  });
const livePointer = async (stores: Stores) => json(await publicBook(stores)).version;

describe("check", () => {
  it("is ok for a ready project and lists every problem of one that is not", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    const ok = json(await run(ctx, "check"));
    expect(ok).toEqual({ ok: true, problems: [] });

    const cur = (await stores.books.get(ID)) as BookProjectRecord;
    const [p0, p1, p2] = cur.pages;
    await stores.books.put({
      ...cur,
      pages: [
        { ...p0, scene: null },
        { ...p1, approved: false },
        {
          ...p2,
          image: { ...(p2.image as NonNullable<typeof p2.image>), accepted: false, forText: "old" },
          coloring: null,
        },
      ],
    });
    const bad = json(await run(ctx, "check"));
    expect(bad.ok).toBe(false);
    expect(bad.problems.join("\n")).toMatch(/page 0: no picture scene/);
    expect(bad.problems.join("\n")).toMatch(/page 1: the words are not approved/);
    expect(bad.problems.join("\n")).toMatch(/page 2: the picture is not accepted/);
    expect(bad.problems.join("\n")).toMatch(/page 2: the picture was made for older words/);
    expect(bad.problems.join("\n")).toMatch(/page 2: no coloring page/);
  });

  it("reports a missing picture file and a stale coloring page", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    await stores.files.delete("books", ID, "draft/images/p01-aaaa1.jpg");
    const cur = (await stores.books.get(ID)) as BookProjectRecord;
    const p2 = cur.pages[2];
    await stores.books.put({
      ...cur,
      pages: [
        cur.pages[0],
        cur.pages[1],
        { ...p2, coloring: { ...(p2.coloring as NonNullable<typeof p2.coloring>), forImage: "other.jpg" } },
      ],
    });
    const out = json(await run(ctx, "check")).problems.join("\n");
    expect(out).toMatch(/page 1: the picture file is missing/);
    expect(out).toMatch(/page 2: the coloring page is for an older picture/);
  });

  it("answers 404 for an unknown project, a bad id and a wrong method", async () => {
    const { ctx } = setup();
    expect((await run(ctx, "check")).status).toBe(404);
    expect((await run(ctx, "check", undefined, "Bad_Id")).status).toBe(404);
    expect((await run(ctx, "check", undefined, ID, "POST")).status).toBe(404);
  });
});

describe("publish", () => {
  it("writes the pool, v/1.0.0, then the catalog entry, and records the version and an audit without text", async () => {
    const { stores, ctx, audits } = setup();
    await readyProject(stores);
    const r = await run(ctx, "publish");
    expect(r.status).toBe(200);
    expect(json(r)).toEqual({ version: "1.0.0" });
    for (const f of [
      "pool/images/p01-aaaa1.jpg",
      "pool/coloring/p02-aaaa2.png",
      "pool/art/images/p01-aaaa1.png",
      "v/1.0.0/book.json",
    ])
      expect(await stores.files.get("books", ID, f)).not.toBeNull();
    expect(await stores.files.get("books", ID, "pool/coloring/p00-aaaa0.png")).toBeNull(); // the cover has none
    const book = JSON.parse(dec((await stores.files.get("books", ID, "v/1.0.0/book.json"))?.bytes ?? null));
    expect(book.version).toBe("1.0.0");
    expect(book.pages[1].image.file).toBe("images/p01-aaaa1.jpg");
    expect(book.pages[1].coloring.file).toBe("coloring/p01-aaaa1.png");
    expect(book.cast).toEqual({ esther: "a queen" });
    expect(book.publisher.name).toBe("moedim.dev");
    const entry = await stores.catalog.get(ID);
    expect(entry).toMatchObject({
      version: "1.0.0",
      status: "published",
      bundle: { kind: "stored", bookUrl: `/api/books/${ID}/book.json` },
      coverImage: `/api/books/${ID}/images/p00-aaaa0.jpg`,
    });
    const proj = (await stores.books.get(ID)) as BookProjectRecord;
    expect(proj.published?.version).toBe("1.0.0");
    expect(proj.versions).toHaveLength(1);
    expect(audits).toEqual([
      { at: "2026-12-02T10:00:00.000Z", action: "book.publish", orderId: null, userHash: "actor-1", bookId: ID },
    ]);
    expect(JSON.stringify(audits)).not.toContain("Words of page");
    expect(await livePointer(stores)).toBe("1.0.0");
  });

  it("writes the family profile to book.json only when the project has one, and keeps it in later versions", async () => {
    const profile = {
      setting: "the royal city of Shushan in ancient Persia, about 475 BC",
      clothing: "Long woven robes tied with a cloth belt.",
      heroes: ["esther"],
      notes: ["Soldiers wear leather."],
      mouse: { name: "Persian mouse", look: "A small grey mouse." },
    };
    const bare = setup();
    await readyProject(bare.stores);
    expect((await run(bare.ctx, "publish")).status).toBe(200);
    const plain = JSON.parse(dec((await bare.stores.files.get("books", ID, "v/1.0.0/book.json"))?.bytes ?? null));
    expect("family" in plain).toBe(false);

    const { stores, ctx } = setup();
    await readyProject(stores, { family: profile });
    expect((await run(ctx, "publish")).status).toBe(200);
    const book = JSON.parse(dec((await stores.files.get("books", ID, "v/1.0.0/book.json"))?.bytes ?? null));
    expect(book.family).toEqual(profile);
    // cleared on the project: the next version has none, and the earlier one still has it
    const cur = (await stores.books.get(ID)) as BookProjectRecord;
    await stores.books.put({ ...cur, family: null });
    expect((await run(ctx, "publish")).status).toBe(200);
    const next = JSON.parse(dec((await stores.files.get("books", ID, "v/1.0.1/book.json"))?.bytes ?? null));
    expect("family" in next).toBe(false);
    expect(JSON.parse(dec((await stores.files.get("books", ID, "v/1.0.0/book.json"))?.bytes ?? null)).family).toEqual(
      profile,
    );
  });

  it("writes the family profile for hanukkah like for any book", async () => {
    const { stores, ctx } = setup();
    const pages = [page(0), page(1)];
    for (const p of pages) {
      await stores.files.put("books", "hanukkah", `draft/images/${p.image?.file}`, JPG, "image/jpeg");
      if (p.coloring)
        await stores.files.put("books", "hanukkah", `draft/coloring/${p.coloring.file}`, PNG, "image/png");
    }
    const family = {
      setting: "x",
      clothing: "y",
      heroes: [],
      notes: [],
      mouse: { name: "m", look: "l" },
    };
    await stores.books.create(bookRecord("hanukkah", { step: "pictures", pages, family }));
    expect((await run(ctx, "publish", undefined, "hanukkah")).status).toBe(200);
    const book = JSON.parse(dec((await stores.files.get("books", "hanukkah", "v/1.0.0/book.json"))?.bytes ?? null));
    expect(book.family).toEqual(family);
  });

  it("writes checks only while lampstand is on, and unticking drops it from the next version", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores, { checks: { lampstand: true } });
    const stored = async (v: string) =>
      JSON.parse(dec((await stores.files.get("books", ID, `v/${v}/book.json`))?.bytes ?? null));
    expect((await run(ctx, "publish")).status).toBe(200);
    expect((await stored("1.0.0")).checks).toEqual({ lampstand: true });
    const cur = (await stores.books.get(ID)) as BookProjectRecord;
    await stores.books.put({ ...cur, checks: { lampstand: false } });
    expect((await run(ctx, "publish")).status).toBe(200);
    expect("checks" in (await stored("1.0.1"))).toBe(false);
  });

  it("is 400 for a bad bump, 404 for an unknown project and 409 for a stale expectedUpdatedAt, a run and problems", async () => {
    const { stores, ctx, audits } = setup();
    expect((await run(ctx, "publish")).status).toBe(404);
    await readyProject(stores);
    expect((await run(ctx, "publish", { bump: "major" })).status).toBe(400);
    expect((await run(ctx, "publish", { expectedUpdatedAt: "2020-01-01T00:00:00.000Z" })).status).toBe(409);
    const cur = (await stores.books.get(ID)) as BookProjectRecord;
    await stores.books.put({ ...cur, run: { ...cur.run, state: "running" } });
    expect((await run(ctx, "publish")).status).toBe(409);
    const again = (await stores.books.get(ID)) as BookProjectRecord;
    await stores.books.put({
      ...again,
      run: { ...again.run, state: "idle" },
      pages: [{ ...again.pages[0], approved: false }, ...again.pages.slice(1)],
    });
    const blocked = await run(ctx, "publish");
    expect(blocked.status).toBe(409);
    expect(json(blocked).problems.join("\n")).toMatch(/page 0: the words are not approved/);
    expect(await stores.catalog.get(ID)).toBeNull();
    expect(audits).toEqual([]);
  });

  it("two publishes at once give one 200 and one 409", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    const [a, b] = await Promise.all([run(ctx, "publish"), run(ctx, "publish")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await livePointer(stores)).toBe("1.0.0");
  });

  it("raises the patch, or the minor when asked", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    await run(ctx, "publish");
    await reword(stores, 1, "New words one", "bbbb1");
    expect(json(await run(ctx, "publish")).version).toBe("1.0.1");
    await reword(stores, 1, "Newer words one", "cccc1");
    expect(json(await run(ctx, "publish", { bump: "minor" })).version).toBe("1.1.0");
    expect(await livePointer(stores)).toBe("1.1.0");
  });

  it("keeps the extra fields of the previous version (publisher, links)", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    await run(ctx, "publish");
    const first = (await stores.files.get("books", ID, "v/1.0.0/book.json")) as { bytes: Uint8Array };
    const old = JSON.parse(dec(first.bytes));
    old.links = { bible: { id: 1, abbr: "X" } };
    old.publisher = { name: "Other", url: "https://example.org" };
    await stores.files.put("books", ID, "v/1.0.0/book.json", enc(JSON.stringify(old)), "application/json");
    await reword(stores, 2, "Second page, new", "dddd2");
    await run(ctx, "publish");
    const next = JSON.parse(dec((await stores.files.get("books", ID, "v/1.0.1/book.json"))?.bytes ?? null));
    expect(next.links).toEqual(old.links);
    expect(next.publisher.name).toBe("Other");
  });
});

describe("publish failing at each step", () => {
  type Step = "pool" | "version" | "pointer" | "project";
  const fail =
    (step: Step, state: { on: boolean }) =>
    (s: Stores): Stores => {
      const boom = () => Promise.reject(new Error("storage down"));
      return {
        ...s,
        files: {
          ...s.files,
          put: (a, id, p, b, t) =>
            state.on && ((step === "pool" && p.startsWith("pool/")) || (step === "version" && p.startsWith("v/")))
              ? boom()
              : s.files.put(a, id, p, b, t),
        },
        catalog: {
          ...s.catalog,
          put: (r, m) => (state.on && step === "pointer" ? boom() : s.catalog.put(r, m)),
          create: (r) => (state.on && step === "pointer" ? boom() : s.catalog.create(r)),
        },
        books: {
          ...s.books,
          put: (b) => (state.on && step === "project" && b.step === "publish" ? boom() : s.books.put(b)),
        },
      };
    };

  for (const step of ["pool", "version", "pointer"] as const) {
    it(`a failure at the ${step} step leaves readers on the old version and a repeat succeeds`, async () => {
      const state = { on: false };
      const { stores, ctx } = setup(fail(step, state));
      await readyProject(stores);
      expect((await run(ctx, "publish")).status).toBe(200);
      const v1 = (await stores.files.get("books", ID, "v/1.0.0/book.json")) as { bytes: Uint8Array };
      await reword(stores, 1, "Changed words", "eeee1");
      state.on = true;
      await expect(run(ctx, "publish")).rejects.toThrow("storage down");
      expect(await livePointer(stores)).toBe("1.0.0");
      expect(dec(json(await publicBook(stores)).pages[1].text[0])).toBe("Words of page 1");
      state.on = false;
      const ok = await run(ctx, "publish");
      expect(json(ok).version).toBe("1.0.1");
      expect(await livePointer(stores)).toBe("1.0.1");
      expect(dec(((await stores.files.get("books", ID, "v/1.0.0/book.json")) as { bytes: Uint8Array }).bytes)).toBe(
        dec(v1.bytes),
      );
    });
  }

  it("a failure of the last step leaves the new version live and a repeat is safe", async () => {
    const state = { on: false };
    const { stores, ctx } = setup(fail("project", state));
    await readyProject(stores);
    state.on = true;
    await expect(run(ctx, "publish")).rejects.toThrow("storage down");
    expect(await livePointer(stores)).toBe("1.0.0");
    state.on = false;
    const again = await run(ctx, "publish");
    expect(json(again).version).toBe("1.0.0");
    expect(((await stores.books.get(ID)) as BookProjectRecord).published?.version).toBe("1.0.0");
  });

  it("after a failed attempt and a change of the words, the next version is used and the written file is untouched", async () => {
    const state = { on: false };
    const { stores, ctx } = setup(fail("pointer", state));
    await readyProject(stores);
    await run(ctx, "publish");
    await reword(stores, 1, "Attempt two", "ffff1");
    state.on = true;
    await expect(run(ctx, "publish")).rejects.toThrow();
    state.on = false;
    const stranded = (await stores.files.get("books", ID, "v/1.0.1/book.json")) as { bytes: Uint8Array };
    expect(JSON.parse(dec(stranded.bytes)).pages[1].text[0]).toBe("Attempt two");
    await reword(stores, 1, "Attempt three", "gggg1");
    expect(json(await run(ctx, "publish")).version).toBe("1.0.2");
    const after = (await stores.files.get("books", ID, "v/1.0.1/book.json")) as { bytes: Uint8Array };
    expect(dec(after.bytes)).toBe(dec(stranded.bytes));
  });

  it("never overwrites a different file already in the pool", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    await stores.files.put("books", ID, "pool/images/p01-aaaa1.jpg", PNG, "image/jpeg");
    const r = await run(ctx, "publish");
    expect(r.status).toBe(409);
    const kept = (await stores.files.get("books", ID, "pool/images/p01-aaaa1.jpg")) as { bytes: Uint8Array };
    expect(Array.from(kept.bytes)).toEqual(Array.from(PNG));
    expect(await stores.catalog.get(ID)).toBeNull();
  });
});

describe("restore", () => {
  it("points the entry at an existing version, writes no book file and audits with the book id", async () => {
    const { stores, ctx, audits } = setup();
    await readyProject(stores);
    await run(ctx, "publish");
    await reword(stores, 1, "Second edition", "hhhh1");
    await run(ctx, "publish");
    audits.length = 0;
    const puts: string[] = [];
    const orig = stores.files.put;
    stores.files.put = (a, id, p, b, t) => {
      puts.push(p);
      return orig(a, id, p, b, t);
    };
    const r = await run(ctx, "restore", { version: "1.0.0" });
    stores.files.put = orig;
    expect(r.status).toBe(200);
    expect(json(r)).toEqual({ version: "1.0.0" });
    expect(puts).toEqual([]);
    expect(await livePointer(stores)).toBe("1.0.0");
    expect(((await stores.books.get(ID)) as BookProjectRecord).published?.version).toBe("1.0.0");
    expect(audits).toEqual([
      { at: "2026-12-02T10:00:00.000Z", action: "book.restore", orderId: null, userHash: "actor-1", bookId: ID },
    ]);
    // The next publish does not reuse a taken number.
    await reword(stores, 1, "Third edition", "iiii1");
    expect(json(await run(ctx, "publish")).version).toBe("1.0.2");
  });

  it("retries the project write on the newest record after a conflict, so the record matches the catalog", async () => {
    let conflicts = 1;
    const { stores, ctx } = setup((s) => ({
      ...s,
      books: {
        ...s.books,
        put: async (b) => {
          if (b.published?.version === "1.0.0" && b.versions.length === 2 && conflicts-- > 0) {
            // a racing writer changes the record first
            const cur = (await s.books.get(ID)) as BookProjectRecord;
            await s.books.put({ ...cur, title: "Raced" });
            throw new ConflictError();
          }
          return s.books.put(b);
        },
      },
    }));
    await readyProject(stores);
    await run(ctx, "publish");
    await reword(stores, 1, "Second edition", "jjjj1");
    await run(ctx, "publish");
    expect((await run(ctx, "restore", { version: "1.0.0" })).status).toBe(200);
    const proj = (await stores.books.get(ID)) as BookProjectRecord;
    expect(proj.published?.version).toBe("1.0.0");
    expect(proj.title).toBe("Raced");
    expect(await livePointer(stores)).toBe("1.0.0");
  });

  it("is 400 for a bad version, 404 for an unknown version or book", async () => {
    const { stores, ctx } = setup();
    await readyProject(stores);
    await run(ctx, "publish");
    expect((await run(ctx, "restore", { version: "one" })).status).toBe(400);
    expect((await run(ctx, "restore", { version: "9.9.9" })).status).toBe(404);
    expect((await run(ctx, "restore", { version: "1.0.0" }, "esther")).status).toBe(404);
  });
});

describe("from-published", () => {
  const hanukkah = readFileSync(path.join(REPO, "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8");

  async function seedHanukkah(stores: Stores) {
    const book = JSON.parse(hanukkah);
    await stores.files.put("books", "hanukkah", `v/${book.version}/book.json`, enc(hanukkah), "application/json");
    for (const p of book.pages) {
      await stores.files.put("books", "hanukkah", `pool/${p.image.file}`, JPG, "image/jpeg");
      if (p.coloring) await stores.files.put("books", "hanukkah", `pool/${p.coloring.file}`, PNG, "image/png");
    }
    await stores.catalog.put(
      catalogEntry("hanukkah", {
        version: book.version,
        title: book.title,
        bundle: { kind: "stored", bookUrl: "/api/books/hanukkah/book.json" },
      }),
    );
    return book;
  }

  it("makes a project from the published Hanukkah book with nothing stale and no publish problem", async () => {
    const { stores, ctx, audits } = setup();
    const book = await seedHanukkah(stores);
    const r = await run(ctx, "from-published", undefined, "hanukkah");
    expect(r.status).toBe(201);
    expect(json(r)).toMatchObject({
      id: "hanukkah",
      step: "publish",
      pages: book.pages.length,
      publishedVersion: book.version,
    });
    const proj = (await stores.books.get("hanukkah")) as BookProjectRecord;
    for (const p of proj.pages) {
      const h = textHash(p);
      expect(p.approved && p.approvedHash === h).toBe(true);
      expect(p.image?.accepted).toBe(true);
      expect(p.image?.forText).toBe(h);
      expect(p.scene?.forText).toBe(h);
      expect(p.source).toBe("import");
      if (p.coloring) expect(p.coloring.forImage).toBe(p.image?.file);
    }
    expect(proj.cast.every((c) => !c.main && c.sheet === null)).toBe(true);
    expect(proj.capUsd).toBe(20);
    expect(json(await run(ctx, "check", undefined, "hanukkah"))).toEqual({ ok: true, problems: [] });
    expect(audits).toEqual([
      {
        at: "2026-12-02T10:00:00.000Z",
        action: "book.from-published",
        orderId: null,
        userHash: "actor-1",
        bookId: "hanukkah",
      },
    ]);
    // A second call, and an unknown book, are refused.
    expect((await run(ctx, "from-published", undefined, "hanukkah")).status).toBe(409);
    expect((await run(ctx, "from-published", undefined, "nobook")).status).toBe(404);
  });

  it("keeps the family profile of the current version in the project, and sets none when the version has none", async () => {
    const { stores, ctx } = setup();
    const book = await seedHanukkah(stores);
    expect(book.family).toBeUndefined();
    await run(ctx, "from-published", undefined, "hanukkah");
    expect(((await stores.books.get("hanukkah")) as BookProjectRecord).family ?? null).toBeNull();
    // a stored book that has a profile hands it to its project
    const profile = {
      setting: "a dusty valley",
      clothing: "Long robes.",
      heroes: [],
      notes: [],
      mouse: { name: "valley mouse", look: "A tiny brown mouse." },
    };
    const withFamily = { ...JSON.parse(hanukkah), family: profile, version: "9.9.9" };
    await stores.files.put("books", "other", "v/9.9.9/book.json", enc(JSON.stringify(withFamily)), "application/json");
    for (const p of withFamily.pages) {
      await stores.files.put("books", "other", `pool/${p.image.file}`, JPG, "image/jpeg");
      if (p.coloring) await stores.files.put("books", "other", `pool/${p.coloring.file}`, PNG, "image/png");
    }
    await stores.catalog.put(
      catalogEntry("other", {
        version: "9.9.9",
        bundle: { kind: "stored", bookUrl: "/api/books/other/book.json" },
      }),
    );
    expect((await run(ctx, "from-published", undefined, "other")).status).toBe(201);
    expect(((await stores.books.get("other")) as BookProjectRecord).family).toEqual(profile);
  });

  it("starts the project's checks from the published version, off when it has none", async () => {
    const { stores, ctx } = setup();
    const book = await seedHanukkah(stores);
    await run(ctx, "from-published", undefined, "hanukkah");
    expect((await stores.books.get("hanukkah"))?.checks).toEqual({ lampstand: false });
    const ticked = { ...book, checks: { lampstand: true }, version: "9.9.9" };
    await stores.files.put("books", "other", "v/9.9.9/book.json", enc(JSON.stringify(ticked)), "application/json");
    for (const p of ticked.pages) {
      await stores.files.put("books", "other", `pool/${p.image.file}`, JPG, "image/jpeg");
      if (p.coloring) await stores.files.put("books", "other", `pool/${p.coloring.file}`, PNG, "image/png");
    }
    const bundle = { kind: "stored" as const, bookUrl: "/api/books/other/book.json" };
    await stores.catalog.put(catalogEntry("other", { version: "9.9.9", bundle }));
    expect((await run(ctx, "from-published", undefined, "other")).status).toBe(201);
    expect((await stores.books.get("other"))?.checks).toEqual({ lampstand: true });
  });

  it("after one wording change a publish needs only that page's picture and coloring page", async () => {
    const { stores, ctx } = setup();
    const book = await seedHanukkah(stores);
    await run(ctx, "from-published", undefined, "hanukkah");
    const cur = (await stores.books.get("hanukkah")) as BookProjectRecord;
    const target = cur.pages.find((p) => p.number === 3) as BookPageDraft;
    const words = [`${target.text[0]} (reworded)`];
    await stores.books.put({
      ...cur,
      pages: cur.pages.map((p) => (p.number === 3 ? { ...p, text: words } : p)),
    });
    const broken = json(await run(ctx, "check", undefined, "hanukkah")).problems as string[];
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.every((m) => m.startsWith("page 3:"))).toBe(true);

    // Approve the new words, then bring in the new picture and coloring page for that page only.
    const hash = textHash({ text: words, questions: target.questions });
    const fresh = (await stores.books.get("hanukkah")) as BookProjectRecord;
    await stores.books.put({
      ...fresh,
      pages: fresh.pages.map((p) =>
        p.number === 3
          ? {
              ...p,
              approvedHash: hash,
              scene: { ...(p.scene as NonNullable<typeof p.scene>), forText: hash },
              image: { file: "p03-newnew.jpg", accepted: true, previous: p.image?.file ?? null, forText: hash },
              coloring: { file: "p03-newnew.png", previous: null, forImage: "p03-newnew.jpg" },
            }
          : p,
      ),
    });
    await stores.files.put("books", "hanukkah", "draft/images/p03-newnew.jpg", JPG, "image/jpeg");
    await stores.files.put("books", "hanukkah", "draft/coloring/p03-newnew.png", PNG, "image/png");
    const before = (await stores.files.list("books", "hanukkah", "pool/")).length;
    const r = await run(ctx, "publish", undefined, "hanukkah");
    expect(r.status).toBe(200);
    const [a, b, c] = book.version.split(".").map(Number);
    expect(json(r).version).toBe(`${a}.${b}.${c + 1}`);
    expect((await stores.files.list("books", "hanukkah", "pool/")).length).toBe(before + 2);
    const published = JSON.parse(
      dec((await stores.files.get("books", "hanukkah", `v/${json(r).version}/book.json`))?.bytes ?? null),
    );
    expect(published.pages.find((p: { number: number }) => p.number === 3).image.file).toBe("images/p03-newnew.jpg");
    expect(published.links).toEqual(book.links);
    expect(published.sources).toEqual(book.sources);
  });
  it("a static record whose file is another version: from-published, check and publish use the version really served", async () => {
    const { stores, ctx } = setup();
    const book = { ...JSON.parse(hanukkah), version: "1.5.1" };
    const bytes = enc(JSON.stringify(book));
    await stores.files.put("books", "hanukkah", "v/1.5.1/book.json", bytes, "application/json");
    for (const p of book.pages) {
      await stores.files.put("books", "hanukkah", `pool/${p.image.file}`, JPG, "image/jpeg");
      if (p.coloring) await stores.files.put("books", "hanukkah", `pool/${p.coloring.file}`, PNG, "image/png");
    }
    await stores.catalog.put(catalogEntry("hanukkah", { version: "1.4.0", title: book.title }));
    const r = await run(ctx, "from-published", undefined, "hanukkah");
    expect(r.status).toBe(201);
    expect(json(r).publishedVersion).toBe("1.5.1");
    expect(((await stores.books.get("hanukkah")) as BookProjectRecord).published?.version).toBe("1.5.1");
    expect(json(await run(ctx, "check", undefined, "hanukkah"))).toEqual({ ok: true, problems: [] });

    const cur = (await stores.books.get("hanukkah")) as BookProjectRecord;
    const target = cur.pages.find((p) => p.number === 3) as BookPageDraft;
    const words = [`${target.text[0]} (fixed)`];
    const hash = textHash({ text: words, questions: target.questions });
    await stores.books.put({
      ...cur,
      pages: cur.pages.map((p) =>
        p.number === 3
          ? {
              ...p,
              text: words,
              approvedHash: hash,
              scene: { ...(p.scene as NonNullable<typeof p.scene>), forText: hash },
              image: { file: "p03-fixfix.jpg", accepted: true, previous: null, forText: hash },
              coloring: { file: "p03-fixfix.png", previous: null, forImage: "p03-fixfix.jpg" },
            }
          : p,
      ),
    });
    await stores.files.put("books", "hanukkah", "draft/images/p03-fixfix.jpg", JPG, "image/jpeg");
    await stores.files.put("books", "hanukkah", "draft/coloring/p03-fixfix.png", PNG, "image/png");
    const pub = await run(ctx, "publish", undefined, "hanukkah");
    expect(json(pub)).toEqual({ version: "1.5.2" });
    expect(await stores.catalog.get("hanukkah")).toMatchObject({
      version: "1.5.2",
      bundle: { kind: "stored", bookUrl: "/api/books/hanukkah/book.json" },
    });
  });
});
