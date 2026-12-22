import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const ac = (await import("../../scripts/art-copies.mjs")) as Record<string, any>;
const { artPaths, runArtCopies } = ac;
const READER_MAX_BYTES = 409600;

const REPO = resolve(__dirname, "..", "..");
const ART_COPIES = join(REPO, "scripts", "art-copies.mjs");
const GENERATE = join(REPO, "scripts", "generate-images.sh");
const BUILD_BOOK = join(REPO, "scripts", "build-book.mjs");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const quiet = () => {};

let root: string;

async function noise(w: number, h: number, seed = 1) {
  const data = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    data[i] = s >>> 24;
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
}
const put = (file: string, data: Buffer | string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, data);
};

type PageDef = { number: number; picture?: string; coloring?: string; scene?: string; text?: string };
function writeBook(dir: string, pages: PageDef[]) {
  const book = {
    title: "T",
    imageStyle: "watercolor",
    coloringStyle: "line art",
    cast: {},
    pages: pages.map((p) => ({
      number: p.number,
      title: `P${p.number}`,
      text: [p.text ?? `Page ${p.number} text`],
      references: [],
      image: { ...(p.picture ? { file: p.picture } : {}), alt: "", cast: [], prompt: p.scene ?? "a scene" },
      ...(p.coloring ? { coloring: { file: p.coloring } } : {}),
    })),
  };
  put(join(dir, "public", "book", "book.json"), JSON.stringify(book, null, 2));
}

/** Every file under dir with its sha256, for "nothing changed" checks. */
function snapshot(dir: string, base = dir, out: Record<string, string> = {}) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) snapshot(p, base, out);
    else out[p.slice(base.length)] = sha(readFileSync(p));
  }
  return out;
}
const lines = () => {
  const l: string[] = [];
  return {
    l,
    log: (m: string) => {
      l.push(m);
    },
  };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "art-copies-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function foundation() {
  writeBook(root, [
    { number: 1, picture: "images/a.jpg", coloring: "coloring/a.png" },
    { number: 2, picture: "images/b.jpg", coloring: "coloring/b.png" },
  ]);
  const orig: Record<string, Buffer> = {};
  let seed = 1;
  for (const f of [
    "images/a.jpg",
    "images/b.jpg",
    "coloring/a.png",
    "coloring/b.png",
    "images/unused.jpg",
    "coloring/unused.png",
  ]) {
    orig[f] = await noise(600, 900, seed++);
    put(join(root, "public", f), orig[f]);
  }
  return orig;
}

describe("artPaths", () => {
  it("names the public copies, the art masters and the record", () => {
    expect(artPaths("/r")).toEqual({
      imagesDir: "/r/public/images",
      coloringDir: "/r/public/coloring",
      masterImagesDir: "/r/art/images",
      masterColoringDir: "/r/art/coloring",
      readerCopiesFile: "/r/art/reader-copies.json",
      workDir: "/r/art",
    });
  });
});

describe("runArtCopies", () => {
  it("moves only the pictures a page uses and makes copies within the budget", async () => {
    const orig = await foundation();
    const unusedBefore = {
      i: readFileSync(join(root, "public/images/unused.jpg")),
      c: readFileSync(join(root, "public/coloring/unused.png")),
    };
    const r = await runArtCopies({ repoRoot: root, log: quiet });
    expect(r.errors).toEqual([]);
    expect(r.moved.sort()).toEqual(["coloring/a.png", "coloring/b.png", "images/a.jpg", "images/b.jpg"]);
    for (const f of ["images/a.jpg", "images/b.jpg", "coloring/a.png", "coloring/b.png"]) {
      expect(readFileSync(join(root, "art", f)).equals(orig[f]!)).toBe(true);
      const copy = join(root, "public", f);
      expect(statSync(copy).size).toBeLessThanOrEqual(READER_MAX_BYTES);
      expect(readFileSync(copy).equals(orig[f]!)).toBe(false);
    }
    expect(readFileSync(join(root, "public/images/unused.jpg")).equals(unusedBefore.i)).toBe(true);
    expect(readFileSync(join(root, "public/coloring/unused.png")).equals(unusedBefore.c)).toBe(true);
    expect(existsSync(join(root, "art/images/unused.jpg"))).toBe(false);
    expect(existsSync(join(root, "art/coloring/unused.png"))).toBe(false);
    const rec = JSON.parse(readFileSync(join(root, "art", "reader-copies.json"), "utf8"));
    expect(Object.keys(rec.files).sort()).toEqual(["coloring/a.png", "coloring/b.png", "images/a.jpg", "images/b.jpg"]);
  }, 90000);

  it("writes nothing on a dry run", async () => {
    await foundation();
    const before = snapshot(root);
    const { l, log } = lines();
    const r = await runArtCopies({ repoRoot: root, dryRun: true, log });
    expect(snapshot(root)).toEqual(before);
    expect(r.moved.length).toBe(4);
    expect(l.join("\n")).toContain("would move images/a.jpg");
    expect(existsSync(join(root, "art"))).toBe(false);
  }, 90000);

  it("does nothing on a second run", async () => {
    await foundation();
    await runArtCopies({ repoRoot: root, log: quiet });
    const before = snapshot(root);
    const { l, log } = lines();
    const r = await runArtCopies({ repoRoot: root, log });
    expect(l).toEqual([]);
    expect(r.moved).toEqual([]);
    expect(r.replaced).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  }, 90000);

  it("lists a picture that is not made yet, skips it and still makes the other copies", async () => {
    await foundation();
    rmSync(join(root, "public/images/b.jpg"));
    const { l, log } = lines();
    const r = await runArtCopies({ repoRoot: root, log });
    expect(r.errors).toEqual([]);
    expect(r.notMade).toEqual(["images/b.jpg"]);
    expect(l).toContain("not made yet: images/b.jpg");
    expect(existsSync(join(root, "art/images/a.jpg"))).toBe(true);
    expect(statSync(join(root, "public/images/a.jpg")).size).toBeLessThanOrEqual(READER_MAX_BYTES);
    expect(existsSync(join(root, "art/images/b.jpg"))).toBe(false);
    const cli = spawnSync("node", [ART_COPIES, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain("not made yet: images/b.jpg");
  }, 90000);

  it("makes a changed public file the new master and remakes its copy", async () => {
    await foundation();
    await runArtCopies({ repoRoot: root, log: quiet });
    const oldCopy = readFileSync(join(root, "public/images/a.jpg"));
    const fresh = await noise(700, 1000, 99);
    put(join(root, "public/images/a.jpg"), fresh);
    const r = await runArtCopies({ repoRoot: root, log: quiet });
    expect(r.errors).toEqual([]);
    expect(r.replaced).toEqual(["images/a.jpg"]);
    expect(readFileSync(join(root, "art/images/a.jpg")).equals(fresh)).toBe(true);
    const copy = readFileSync(join(root, "public/images/a.jpg"));
    expect(copy.equals(fresh)).toBe(false);
    expect(copy.equals(oldCopy)).toBe(false);
    expect(copy.length).toBeLessThanOrEqual(READER_MAX_BYTES);
    const rec = JSON.parse(readFileSync(join(root, "art", "reader-copies.json"), "utf8"));
    expect(rec.files["images/a.jpg"].readerSha).toBe(sha(copy));
    expect(rec.files["images/a.jpg"].masterSha).toBe(sha(fresh));
    // and a second run leaves it alone
    const again = await runArtCopies({ repoRoot: root, log: quiet });
    expect(again.replaced).toEqual([]);
    expect(readFileSync(join(root, "public/images/a.jpg")).equals(copy)).toBe(true);
  }, 90000);

  it("treats a changed public file as new when the record is missing, and an old copy as old", async () => {
    const orig = await foundation();
    await runArtCopies({ repoRoot: root, log: quiet });
    const copy = readFileSync(join(root, "public/images/a.jpg"));
    rmSync(join(root, "art", "reader-copies.json"));
    // the unchanged copy is not mistaken for a new picture
    let r = await runArtCopies({ repoRoot: root, log: quiet });
    expect(r.replaced).toEqual([]);
    expect(readFileSync(join(root, "art/images/a.jpg")).equals(orig["images/a.jpg"]!)).toBe(true);
    expect(readFileSync(join(root, "public/images/a.jpg")).equals(copy)).toBe(true);
    // a different file is
    rmSync(join(root, "art", "reader-copies.json"));
    const fresh = await noise(640, 960, 7);
    put(join(root, "public/images/a.jpg"), fresh);
    r = await runArtCopies({ repoRoot: root, log: quiet });
    expect(r.replaced).toEqual(["images/a.jpg"]);
    expect(readFileSync(join(root, "art/images/a.jpg")).equals(fresh)).toBe(true);
  }, 120000);

  it("starts every picture error with its folder and file name", async () => {
    await foundation();
    put(join(root, "public/images/a.jpg"), "this is not a picture");
    const r = await runArtCopies({ repoRoot: root, log: quiet });
    expect(r.errors.length).toBe(1);
    expect(r.errors[0].startsWith("images/a.jpg")).toBe(true);
    expect(existsSync(join(root, "art/images/b.jpg"))).toBe(true);
    const cli = spawnSync("node", [ART_COPIES, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("FAILED images/a.jpg");
  }, 90000);
});

describe("art-copies command line", () => {
  it("exits 2 on usage errors and 0 on --help", () => {
    const run = (...a: string[]) => spawnSync("node", [ART_COPIES, ...a], { encoding: "utf8" });
    expect(run("--bogus").status).toBe(2);
    expect(run("--root").status).toBe(2);
    expect(run("--root", join(root, "nothing-here")).status).toBe(2);
    const h = run("--help");
    expect(h.status).toBe(0);
    expect(h.stdout).toContain("--dry-run");
  });
});

// ---------------------------------------------------------------- generate-images.sh
describe("generate-images.sh", () => {
  let bin: string;
  let stub: string;
  const git = () =>
    execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: REPO, encoding: "utf8" });

  async function setup(scenes: Record<string, string>) {
    stub = join(root, "stub");
    bin = join(stub, "bin");
    mkdirSync(bin, { recursive: true });
    const image = await noise(600, 900, 5);
    writeFileSync(join(stub, "image.b64"), image.toString("base64"));
    const script = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    script("sleep", "exit 0");
    script(
      "curl",
      `out=""; body=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -d) body="$2"; shift 2;; *) shift;; esac; done
echo call >> "${stub}/curl.log"
if printf '%s' "$body" | grep -q FAILME; then printf '{"error":{"message":"blocked"}}' > "$out"; printf 400; exit 0; fi
printf '{"data":[{"b64_json":"%s"}]}' "$(cat "${stub}/image.b64")" > "$out"; printf 200`,
    );
    const repo = join(root, "repo");
    writeBook(
      repo,
      Object.entries(scenes).map(([f, scene], i) => ({ number: i + 1, picture: `images/${f}`, scene })),
    );
    return { repo, image };
  }
  /** A fake node that records its calls; the n-th call (STUB_NODE_FAIL_ON) fails. */
  function nodeStub() {
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash
echo "$*" >> "${stub}/node.log"
n=$(wc -l < "${stub}/node.log")
if [ "$n" = "\${STUB_NODE_FAIL_ON:-0}" ]; then echo "stub boom" >&2; exit 1; fi
echo "stub art-copies ok"`,
    );
    chmodSync(join(bin, "node"), 0o755);
  }
  const runWith = (repo: string, over: Record<string, string | undefined>, ...args: string[]) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === "string" && !k.startsWith("AZURE_")) env[k] = v;
    const full: Record<string, string | undefined> = {
      ...env,
      PATH: `${bin}:${process.env.PATH}`,
      AZURE_IMAGE_API_KEY: "dummy",
      AZURE_IMAGE_ENDPOINT: "http://127.0.0.1:9",
      REQUESTS_PER_MINUTE: "6000",
      BOOK: join(repo, "public", "book", "book.json"),
      STUB_NODE_FAIL_ON: env.STUB_NODE_FAIL_ON ?? "0",
      ...over,
    };
    for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
    return spawnSync("bash", [GENERATE, "--only", "pictures", ...args], {
      cwd: repo,
      encoding: "utf8",
      timeout: 120000,
      env: full as Record<string, string>,
    });
  };
  const run = (repo: string, ...args: string[]) => runWith(repo, {}, ...args);
  const calls = (f: string) =>
    existsSync(join(stub, f)) ? readFileSync(join(stub, f), "utf8").trim().split("\n").length : 0;

  it("writes the full-size picture to art/ and lets art-copies make the public copy (a failed picture is not made yet)", async () => {
    const { repo, image } = await setup({ "a.jpg": "a fine scene", "b.jpg": "FAILME" });
    const before = git();
    const r = run(repo);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("saved images/a.jpg");
    expect(readFileSync(join(repo, "art/images/a.jpg")).equals(image)).toBe(true);
    const copy = join(repo, "public/images/a.jpg");
    expect(existsSync(copy)).toBe(true);
    expect(statSync(copy).size).toBeLessThanOrEqual(READER_MAX_BYTES);
    expect(r.stdout).not.toContain("moved images/a.jpg"); // written to art/ directly, not moved from public/
    expect(r.stdout).toContain("not made yet: images/b.jpg");
    expect(existsSync(join(repo, "art/images/b.jpg"))).toBe(false);
    expect(git()).toBe(before);
  }, 120000);

  it("stops with exit 2 naming AZURE_IMAGE_ENDPOINT, before any request, when the endpoint is missing or still the placeholder", async () => {
    const { repo } = await setup({ "a.jpg": "ok" });
    for (const endpoint of [undefined, "https://<your-resource>.cognitiveservices.azure.com"]) {
      const r = runWith(repo, { AZURE_IMAGE_ENDPOINT: endpoint });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("AZURE_IMAGE_ENDPOINT");
      expect(calls("curl.log")).toBe(0);
    }
    const dry = runWith(repo, { AZURE_IMAGE_ENDPOINT: undefined }, "--dry-run");
    expect(dry.status).toBe(0);
  }, 60000);

  it("runs art-copies once before generating and once after a batch that wrote a picture, even when another failed", async () => {
    const { repo } = await setup({ "a.jpg": "ok", "b.jpg": "FAILME" });
    nodeStub();
    const r = run(repo);
    expect(r.status).not.toBe(0);
    expect(calls("node.log")).toBe(2);
    const log = readFileSync(join(stub, "node.log"), "utf8").trim().split("\n");
    for (const l of log) {
      expect(l).toContain("art-copies.mjs");
      expect(l).toContain(`--root ${repo}`);
    }
    expect(existsSync(join(repo, "art/images/a.jpg"))).toBe(true);
    expect(existsSync(join(repo, "public/images/a.jpg"))).toBe(false); // the stub moved nothing
  }, 60000);

  it("does not run art-copies after the batch when no picture was written", async () => {
    const { repo } = await setup({ "a.jpg": "FAILME", "b.jpg": "FAILME" });
    nodeStub();
    const r = run(repo);
    expect(r.status).not.toBe(0);
    expect(calls("node.log")).toBe(1);
    // a picture that is already in art/ is skipped: nothing written, no second run
    rmSync(join(stub, "node.log"));
    put(join(repo, "art/images/a.jpg"), "x");
    put(join(repo, "art/images/b.jpg"), "x");
    const again = run(repo);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("skip");
    expect(calls("node.log")).toBe(1);
  }, 60000);

  it("stops with art-copies' message when the run before generating fails, and when the run after fails", async () => {
    const { repo } = await setup({ "a.jpg": "ok" });
    nodeStub();
    const pre = run(repo);
    expect(pre.status).toBe(0); // control: stub succeeds
    rmSync(join(stub, "node.log"));
    rmSync(join(stub, "curl.log"));
    rmSync(join(repo, "art"), { recursive: true });
    process.env.STUB_NODE_FAIL_ON = "1";
    try {
      const r1 = run(repo);
      expect(r1.status).not.toBe(0);
      expect(r1.stderr).toContain("stub boom");
      expect(existsSync(join(stub, "curl.log"))).toBe(false); // nothing was generated
      rmSync(join(stub, "node.log"));
      process.env.STUB_NODE_FAIL_ON = "2";
      const r2 = run(repo);
      expect(r2.status).not.toBe(0);
      expect(r2.stderr).toContain("stub boom");
      expect(existsSync(join(repo, "art/images/a.jpg"))).toBe(true);
    } finally {
      delete process.env.STUB_NODE_FAIL_ON;
    }
  }, 60000);

  it("runs art-copies before the 401/403/404 stop when a picture was already written", async () => {
    const { repo } = await setup({ "a.jpg": "ok", "b.jpg": "FAILME" });
    writeFileSync(
      join(bin, "curl"),
      `#!/usr/bin/env bash
out=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; *) shift;; esac; done
n=$(cat "${stub}/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${stub}/n"
if [ "$n" = 1 ]; then printf '{"data":[{"b64_json":"%s"}]}' "$(cat "${stub}/image.b64")" > "$out"; printf 200; else printf '{"error":{"message":"denied"}}' > "$out"; printf 401; fi`,
    );
    nodeStub();
    const r = run(repo);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Stopping");
    expect(calls("node.log")).toBe(2);
  }, 60000);

  it("prints prompts and writes nothing on a dry run", async () => {
    const { repo } = await setup({ "a.jpg": "ok" });
    nodeStub();
    const before = snapshot(repo);
    const r = run(repo, "--dry-run");
    expect(r.status).toBe(0);
    expect(snapshot(repo)).toEqual(before);
    expect(existsSync(join(stub, "node.log"))).toBe(false);
  }, 60000);
});

// ---------------------------------------------------------------- build-book.mjs orphan listing
function storedZip(files: Record<string, string>) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const n = Buffer.from(name);
    const crc = crc32(data);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(data.length, 18);
    l.writeUInt32LE(data.length, 22);
    l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(l, n, data);
    centrals.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(Object.keys(files).length, 8);
  e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12);
  e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

describe("build-book.mjs orphan listing", () => {
  it("lists a picture as unused only when neither public/ nor art/ is used, and names both copies", () => {
    const texts = ["The first page of the little story is here.", "The second page of the little story is here."];
    writeBook(root, [
      { number: 0, picture: "images/cover.jpg", text: "Cover" },
      { number: 1, picture: "images/p1.jpg", coloring: "coloring/p1.png", text: texts[0] },
      { number: 2, picture: "images/p2.jpg", coloring: "coloring/p2.png", text: texts[1] },
    ]);
    const b = JSON.parse(readFileSync(join(root, "public/book/book.json"), "utf8"));
    b.pages[0].coloring = { file: "coloring/cover.png" };
    put(join(root, "public/book/book.json"), JSON.stringify(b));
    for (const f of ["images/cover.jpg", "coloring/cover.png", "images/p1.jpg", "coloring/p1.png", "coloring/p2.png"])
      put(join(root, "public", f), "x");
    put(join(root, "art/images/p2.jpg"), "x"); // used only through art/
    put(join(root, "art/images/p1.jpg"), "x");
    put(join(root, "public/images/old.jpg"), "x"); // unused: both copies
    put(join(root, "art/images/old.jpg"), "x");
    put(join(root, "art/coloring/stale.png"), "x"); // unused: art only
    const doc = join(root, "story.odt");
    writeFileSync(
      doc,
      storedZip({
        "content.xml": `<office:document-content><office:body><office:text>${texts.map((t) => `<text:p>${t}</text:p>`).join("")}</office:text></office:body></office:document-content>`,
      }),
    );
    const r = spawnSync("node", [BUILD_BOOK, doc, "--dry-run", "--no-prompts"], { cwd: root, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const listed =
      r.stdout
        .split("safe to delete):")[1]
        ?.split("\n")
        .map((s) => s.trim())
        .filter((s) => /^(public|art)\//.test(s)) ?? [];
    expect(listed.sort()).toEqual(["art/coloring/stale.png", "art/images/old.jpg", "public/images/old.jpg"]);
  }, 60000);
});
