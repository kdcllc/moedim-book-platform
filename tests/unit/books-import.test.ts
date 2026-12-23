import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no type declarations
import { run as importRun } from "../../scripts/books/import.mjs";
// @ts-expect-error plain .mjs script, no type declarations
import { run as pullRun } from "../../scripts/books/pull.mjs";

// book:import and book:pull against the filesystem store in temporary folders; no Azure, no network.

let repo: string;
let root: string;
let target: string;
let lines: string[];

const log = (m: string) => {
  lines.push(m);
};
const env = () =>
  Object.fromEntries([
    ["STORE", "fs"],
    ["STORE_FS_ROOT", root],
  ]);
const imp = (...args: string[]) => importRun(["--book", "demo", "--from", repo, ...args], env(), log);
const pull = (...args: string[]) => pullRun(["demo", "--to", target, ...args], env(), log);
const rejects = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: Error) => e,
  );
const bookDir = (...p: string[]) => join(repo, "public", "books", "demo", ...p);
const stored = (...p: string[]) => join(root, "files", "books", "demo", ...p);
const catalogFile = () => join(root, "catalog", "demo.json");
const catalog = () => JSON.parse(readFileSync(catalogFile(), "utf8"));
const put = (file: string, data: string | Buffer) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, data);
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "imp-repo-"));
  root = mkdtempSync(join(tmpdir(), "imp-store-"));
  target = mkdtempSync(join(tmpdir(), "imp-target-"));
  lines = [];
  put(
    bookDir("book.json"),
    JSON.stringify({
      title: "Demo",
      version: "1.2.3",
      pages: [
        { number: 0, image: { file: "images/p00.jpg" } },
        { number: 1, image: { file: "images/p01-aa11.jpg" }, coloring: { file: "coloring/p01.png" } },
      ],
    }),
  );
  put(bookDir("images", "p00.jpg"), "zero");
  put(bookDir("images", "p01-aa11.jpg"), "one");
  put(bookDir("images", "old-pic.jpg"), "older, not in the book");
  put(bookDir("images", ".gitkeep"), "");
  put(bookDir("images", "notes.txt"), "skipped");
  put(bookDir("coloring", "p01.png"), "color");
  put(join(repo, "art", "books", "demo", "images", "p00.jpg"), "zero master");
  put(join(repo, "art", "books", "demo", "reader-copies.json"), '{"files":{}}');
});
afterEach(() => {
  for (const d of [repo, root, target]) rmSync(d, { recursive: true, force: true });
});

describe("book:import", () => {
  it("stores pictures (used or not), masters, the record, the version file and the catalog entry", async () => {
    expect(await imp()).toBe(0);
    expect(
      readdirSync(stored("pool", "images"))
        .filter((n) => !n.startsWith("~"))
        .sort(),
    ).toEqual(["old-pic.jpg", "p00.jpg", "p01-aa11.jpg"]);
    expect(readFileSync(stored("pool", "coloring", "p01.png"), "utf8")).toBe("color");
    expect(readFileSync(stored("pool", "art", "images", "p00.jpg"), "utf8")).toBe("zero master");
    expect(existsSync(stored("pool", "reader-copies.json"))).toBe(true);
    expect(existsSync(stored("pool", "images", ".gitkeep"))).toBe(false);
    expect(readFileSync(stored("v", "1.2.3", "book.json"))).toEqual(readFileSync(bookDir("book.json")));
    const rec = catalog();
    expect(rec).toMatchObject({
      id: "demo",
      title: "Demo",
      version: "1.2.3",
      bundle: { kind: "stored", bookUrl: "/api/books/demo/book.json" },
      coverImage: "/api/books/demo/images/p00.jpg",
    });
  });

  it("a dry run lists the pictures and writes nothing", async () => {
    expect(await imp("--dry-run")).toBe(0);
    expect(lines[0]).toContain("3 pictures (2 in use), 1 coloring pages (1 in use), 1 masters");
    expect(existsSync(join(root, "files"))).toBe(false);
    expect(existsSync(catalogFile())).toBe(false);
  });

  it("a repeat import writes nothing and keeps the catalog record's own fields", async () => {
    await imp();
    const rec = catalog();
    writeFileSync(
      catalogFile(),
      JSON.stringify({ ...rec, title: "Edited", status: "published", sortOrder: 7, personalizable: true }),
    );
    const before = readdirSync(stored("pool", "images")).length;
    lines = [];
    await imp();
    expect(lines.join("\n")).toContain("Uploading 0 of");
    expect(readdirSync(stored("pool", "images")).length).toBe(before);
    expect(catalog()).toMatchObject({ title: "Edited", status: "published", sortOrder: 7, personalizable: true });
  });

  it("stops before any write when a stored file differs, and changes nothing further", async () => {
    put(stored("pool", "images", "p01-aa11.jpg"), "someone else's bytes");
    const e = await rejects(imp());
    expect(e?.message).toMatch(/differ/);
    expect(existsSync(stored("v"))).toBe(false);
    expect(existsSync(stored("pool", "coloring"))).toBe(false);
    expect(existsSync(catalogFile())).toBe(false);
  });

  it("--verify passes when all is the same, and a changed stored file stops a repeat import", async () => {
    expect(await imp("--verify")).toBe(0);
    expect(lines.join("\n")).toMatch(/Verified 7 of 7 files/);
    put(stored("pool", "images", "p00.jpg"), "zerO");
    const e = await rejects(imp("--verify"));
    expect(e?.message).toMatch(/differ/);
  });

  it("--no-catalog leaves the catalog record alone", async () => {
    expect(await imp("--no-catalog")).toBe(0);
    expect(existsSync(stored("v", "1.2.3", "book.json"))).toBe(true);
    expect(existsSync(catalogFile())).toBe(false);
    put(
      catalogFile(),
      JSON.stringify({ id: "demo", title: "Old", version: "0.9.0", bundle: { kind: "static", bookUrl: "/x" } }),
    );
    const before = readFileSync(catalogFile(), "utf8");
    await imp("--no-catalog");
    expect(readFileSync(catalogFile(), "utf8")).toBe(before);
  });

  it("--catalog-only verifies, saves the old record and switches; --restore-catalog puts it back", async () => {
    await imp("--no-catalog");
    const old = {
      id: "demo",
      title: "Old",
      version: "0.9.0",
      status: "published",
      bundle: { kind: "static", bookUrl: "/book/book.json" },
    };
    put(catalogFile(), JSON.stringify(old));
    const backup = join(target, "backup.json");
    expect(await imp("--catalog-only", "--backup", backup)).toBe(0);
    expect(JSON.parse(readFileSync(backup, "utf8"))).toEqual(old);
    expect(catalog()).toMatchObject({
      title: "Old",
      status: "published",
      version: "1.2.3",
      bundle: { kind: "stored" },
    });
    expect(await imp("--restore-catalog", backup)).toBe(0);
    expect(catalog()).toMatchObject({ title: "Old", version: "0.9.0", bundle: { kind: "static" } });
  });

  it("--catalog-only refuses when the stored version is not the folder's", async () => {
    await imp("--no-catalog");
    put(catalogFile(), JSON.stringify({ id: "demo", title: "Old", bundle: { kind: "static", bookUrl: "/x" } }));
    put(stored("pool", "coloring", "p01.png"), "changed");
    const e = await rejects(imp("--catalog-only", "--backup", join(target, "b.json")));
    expect(e?.message).toMatch(/differs/);
    expect(catalog().bundle.kind).toBe("static");
  });

  it("rejects the options that exclude each other and prints no host name", async () => {
    expect((await rejects(imp("--no-catalog", "--catalog-only")))?.message).toMatch(/only one/);
    await imp();
    expect(lines.join("\n")).not.toMatch(/https?:\/\//);
  });
});

describe("book:import --publish", () => {
  it("a new record is published; without the flag it is a draft", async () => {
    await imp();
    expect(catalog().status).toBe("draft");
    rmSync(catalogFile());
    expect(await imp("--publish")).toBe(0);
    expect(catalog()).toMatchObject({ status: "published", bundle: { kind: "stored" } });
  });

  it("an existing draft becomes published; an existing published record stays, and no flag keeps the status", async () => {
    await imp();
    expect(await imp()).toBe(0);
    expect(catalog().status).toBe("draft");
    expect(await imp("--publish")).toBe(0);
    expect(catalog().status).toBe("published");
    expect(await imp()).toBe(0);
    expect(catalog().status).toBe("published");
    put(catalogFile(), JSON.stringify({ ...catalog(), status: "hidden" }));
    expect(await imp()).toBe(0);
    expect(catalog().status).toBe("hidden");
  });

  it("a hidden entry stays hidden with --publish, on a plain import and with --catalog-only", async () => {
    await imp();
    put(catalogFile(), JSON.stringify({ ...catalog(), status: "hidden" }));
    lines.length = 0;
    expect(await imp("--dry-run", "--publish")).toBe(0);
    expect(lines.join("\n")).toMatch(/would write the catalog entry of demo as hidden/);
    lines.length = 0;
    expect(await imp("--publish")).toBe(0);
    expect(catalog().status).toBe("hidden");
    expect(lines.join("\n")).toMatch(/\(stored, hidden\)/);
    expect(lines.join("\n")).not.toMatch(/published/);
    put(
      catalogFile(),
      JSON.stringify({ ...catalog(), status: "hidden", bundle: { kind: "static", bookUrl: "/book/book.json" } }),
    );
    expect(await imp("--catalog-only", "--publish", "--backup", join(target, "h.json"))).toBe(0);
    expect(catalog()).toMatchObject({ status: "hidden", bundle: { kind: "stored" } });
  });

  it("--dry-run says what it would do and writes nothing; --catalog-only publishes a stored draft", async () => {
    expect(await imp("--dry-run", "--publish")).toBe(0);
    expect(lines.join("\n")).toMatch(/would write the catalog entry of demo as published/);
    expect(existsSync(catalogFile())).toBe(false);
    await imp();
    expect(await imp("--catalog-only", "--publish", "--backup", join(target, "b.json"))).toBe(0);
    expect(catalog().status).toBe("published");
  });

  it("refuses --no-catalog and --restore-catalog with it", async () => {
    expect((await rejects(imp("--publish", "--no-catalog")))?.message).toMatch(/--publish/);
    expect((await rejects(imp("--publish", "--restore-catalog", join(target, "x.json"))))?.message).toMatch(
      /--publish/,
    );
  });
});

describe("book:import --verify read-back", () => {
  // A store whose reads can be tampered with after the upload, to reach the read-back itself.
  type Files = { put: (...a: unknown[]) => Promise<void>; get: (id: string, p: string) => Promise<Buffer | null> };
  const wrap = (tweak: (path: string, bytes: Buffer | null) => Buffer | null) => {
    const real = new Map<string, Buffer>();
    const files: Files = {
      put: async (_id, p, bytes) => {
        real.set(p as string, Buffer.from(bytes as Uint8Array));
      },
      get: async (_id, p) => (real.has(p) ? tweak(p, real.get(p) ?? null) : null),
    };
    return files;
  };
  const mem = () => {
    const rec: { current: unknown } = { current: null };
    return {
      rec,
      catalog: {
        get: async () => rec.current,
        put: async (r: unknown) => {
          rec.current = r;
        },
      },
    };
  };
  // Nothing is stored at the preflight, so every read that reaches the tweak is the read-back.
  const afterUpload = (change: (p: string, b: Buffer | null) => Buffer | null) => ({ files: wrap(change) });

  it("fails with its own message when a stored byte changes after the upload, and does not switch the record", async () => {
    const { rec, catalog } = mem();
    const { files } = afterUpload((_p, b) => (b ? Buffer.concat([b.subarray(0, -1), Buffer.from("X")]) : b));
    const e = await rejects(importRun(["--book", "demo", "--from", repo, "--verify"], env(), log, { files, catalog }));
    expect(e?.message).toMatch(/verify failed: \d+ of 7 files differ/);
    expect(rec.current).toBeNull();
  });

  it("fails when a stored file is missing on read-back", async () => {
    const { rec, catalog } = mem();
    const { files } = afterUpload(() => null);
    const e = await rejects(importRun(["--book", "demo", "--from", repo, "--verify"], env(), log, { files, catalog }));
    expect(e?.message).toMatch(/verify failed: 7 of 7/);
    expect(lines.join("\n")).toContain("missing: v/1.2.3/book.json");
    expect(rec.current).toBeNull();
  });

  it("fails on a count difference (one file differs among the seven)", async () => {
    const { rec, catalog } = mem();
    const { files } = afterUpload((p, b) => (p === "pool/coloring/p01.png" ? Buffer.from("other") : b));
    const e = await rejects(importRun(["--book", "demo", "--from", repo, "--verify"], env(), log, { files, catalog }));
    expect(e?.message).toMatch(/verify failed: 1 of 7 files differ/);
    expect(lines.join("\n")).toContain("differs: pool/coloring/p01.png");
    expect(rec.current).toBeNull();
  });
});

describe("book:import catalog switch backup", () => {
  it("a plain import that switches a static record saves the old record first", async () => {
    const old = { id: "demo", title: "Old", version: "0.9.0", bundle: { kind: "static", bookUrl: "/book/book.json" } };
    put(catalogFile(), JSON.stringify(old));
    const backup = join(target, "plain-backup.json");
    expect(await imp("--backup", backup)).toBe(0);
    expect(JSON.parse(readFileSync(backup, "utf8")).bundle.kind).toBe("static");
    expect(catalog().bundle.kind).toBe("stored");
    // An already stored record needs no backup.
    const again = join(target, "again.json");
    await imp("--backup", again);
    expect(existsSync(again)).toBe(false);
  });
});

describe("book:pull", () => {
  it("fills the book's folders from storage (current version by default)", async () => {
    await imp();
    expect(await pull()).toBe(0);
    const p = (...x: string[]) => join(target, "public", "books", "demo", ...x);
    expect(readFileSync(p("book.json"))).toEqual(readFileSync(bookDir("book.json")));
    expect(readFileSync(p("images", "old-pic.jpg"), "utf8")).toBe("older, not in the book");
    expect(readFileSync(p("coloring", "p01.png"), "utf8")).toBe("color");
    expect(readFileSync(join(target, "art", "books", "demo", "images", "p00.jpg"), "utf8")).toBe("zero master");
    expect(existsSync(join(target, "art", "books", "demo", "reader-copies.json"))).toBe(true);
    expect(await pull("--version", "1.2.3")).toBe(0);
  });

  it("refuses to overwrite a changed local file without --force, and writes nothing", async () => {
    await imp();
    const local = join(target, "public", "books", "demo", "images", "p00.jpg");
    put(local, "my edit");
    const e = await rejects(pull());
    expect(e?.message).toMatch(/--force/);
    expect(readFileSync(local, "utf8")).toBe("my edit");
    expect(existsSync(join(target, "public", "books", "demo", "book.json"))).toBe(false);
    expect(await pull("--force")).toBe(0);
    expect(readFileSync(local, "utf8")).toBe("zero");
  });

  it("fails clearly for a book or version that is not stored", async () => {
    expect((await rejects(pull()))?.message).toMatch(/no stored version/);
    await imp();
    expect((await rejects(pull("--version", "9.9.9")))?.message).toMatch(/not stored/);
  });
});
