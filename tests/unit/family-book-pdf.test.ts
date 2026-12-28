// The whole order path with the AI mocked: pictures -> masters -> reader copies -> order book (real validator) -> real PDF (real Chromium).
// Everything happens in a temporary repo root; synthetic people only.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;

const REPO = process.cwd();
const HANUKKAH = join(REPO, "tests", "fixtures", "books", "hanukkah");

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/family/book.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const layout = (await import("../../scripts/pdf/layout.mjs")) as Record<string, any>;
const { runFamilyBook } = mod;
const { fallbackPlan, pageBudgets, personalizedPages } = order;
const { planPages } = layout;

const ID = "levi-pdf";
const T = 420_000;
const LIMIT = 409_600;
const TITLE_LINE = "The Levi Family Hanukkah";
const DEDICATION = "For Ava and Noah, who light every candle with love.";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FAMILY = {
  consent: true,
  titleLine: TITLE_LINE,
  dedication: DEDICATION,
  people: [
    { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
    { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9" },
  ],
};

let chromiumOk = false;
let skipReason = "";
const popplerOk =
  spawnSync("pdfinfo", ["-v"]).error === undefined && spawnSync("pdftotext", ["-v"]).error === undefined;
const tmp: string[] = [];

let root = "";
let folder = "";
let foundation: any;
let orderBook: any;
let claudeCalls = 0;
let fetchCalls = 0;
const returned = new Map<string, number>(); // sha256 of every picture the image mock returned -> times returned
let imageN = 0;
let noise: Buffer;
let firstRun: any;
let secondRun: any;
let secondCalls = { claude: -1, fetch: -1 };
let mastersBefore: Record<string, string> = {};
let mastersAfter: Record<string, string> = {};

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const work = () => join(root, "orders-work", ID);
const orderDir = () => join(root, "public", "orders", ID);
const list = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => !f.startsWith("."))
        .sort()
    : [];
const hashes = (dir: string) => Object.fromEntries(list(dir).map((f) => [f, sha(readFileSync(join(dir, f)))]));
const pdfFile = () => join(work(), "book.pdf");

/** A picture larger than 400 KB (noise does not compress), different for every call. */
async function bigPicture(): Promise<Buffer> {
  const n = ++imageN;
  const raw = Buffer.from(noise);
  raw.writeUInt32LE(n, 0);
  const buf = await sharp(raw, { raw: { width: 900, height: 900, channels: 3 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
  returned.set(sha(buf), (returned.get(sha(buf)) ?? 0) + 1);
  return buf;
}

const res = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });

function makeFetch() {
  return async () => {
    fetchCalls++;
    const png = await bigPicture();
    return res(200, { data: [{ b64_json: png.toString("base64") }] });
  };
}

function makeClient() {
  const plan = fallbackPlan(
    FAMILY.people,
    personalizedPages(foundation).map((p: any) => p.number),
    pageBudgets(foundation, [], HANUKKAH_PROFILE),
  );
  return {
    apiKey: "claude-key-123456",
    messages: {
      create: async (req: any) => {
        claudeCalls++;
        const sys = String(req.system);
        let payload: any;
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
          payload = { pages: Object.entries(plan).map(([number, members]) => ({ number: Number(number), members })) };
        else if (/adapt one page/i.test(sys)) {
          const head = JSON.parse(String(req.messages[0].content).split("\n\nProblems")[0]!);
          payload = {
            members: head.membersToShow,
            prompt: `${head.membersToShow.join(" and ")} share the moment by lamplight.`,
            alt: `alt ${head.page.number}`,
          };
        } else if (/count the branches of the Temple lampstand/i.test(sys)) {
          payload = { present: true, branches: 7 };
        } else {
          const head = JSON.parse(req.messages[0].content[0].text);
          const n = head.page.number;
          payload = {
            pass: true,
            peopleCount: 2,
            likeness: Object.fromEntries(head.members.map((m: any) => [m.id, 4])),
            problems: [],
            mouseSpot: null,
            lampstand: [0, 9, 16, 17, 20].includes(n)
              ? { present: true, branches: 7 }
              : { present: false, branches: null },
          };
        }
        return {
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify(payload) }],
          usage: { input_tokens: 100, output_tokens: 50 },
        };
      },
    },
  };
}

function deps() {
  return {
    // buildPdf and readerCopies are the real modules (the defaults)
    repoRoot: root,
    client: makeClient(),
    fetchImpl: makeFetch(),
    env: {},
    config: {
      claude: { apiKey: "claude-key-123456", resource: "r", deployment: "claude-test" },
      image: {
        apiKey: "image-key-123456",
        endpoint: "https://img.example.test",
        deployment: "img-dep",
        apiVersion: "2024-02-01",
        auth: "bearer",
      },
      spendCapUsd: 100,
      outDir: root,
      rpm: 600,
    },
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: () => {},
    err: () => {},
    now: () => Date.UTC(2026, 10, 29, 12),
  };
}

beforeAll(async () => {
  try {
    const b = await chromium.launch();
    await b.close();
    chromiumOk = true;
  } catch (e: any) {
    skipReason = `Chromium cannot launch: ${e.message}`;
  }
  if (!chromiumOk) return;

  root = mkdtempSync(join(tmpdir(), "family-book-pdf-"));
  tmp.push(root);
  mkdirSync(join(root, "public", "book"), { recursive: true });
  cpSync(join(REPO, "tests", "fixtures", "books", "hanukkah", "book.json"), join(root, "public", "book", "book.json"));
  // the foundation pictures the order book still points to: linked, never copied or changed
  symlinkSync(join(HANUKKAH, "images"), join(root, "public", "images"));
  symlinkSync(join(HANUKKAH, "coloring"), join(root, "public", "coloring"));
  foundation = JSON.parse(readFileSync(join(HANUKKAH, "book.json"), "utf8"));

  noise = randomBytes(900 * 900 * 3);

  folder = join(root, "family-folder");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "family.json"), JSON.stringify(FAMILY));
  for (const p of FAMILY.people) {
    mkdirSync(join(folder, "photos", p.id), { recursive: true });
    writeFileSync(
      join(folder, "photos", p.id, "one.png"),
      Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`PHOTO-${p.id}`)]),
    );
  }

  firstRun = await runFamilyBook({ folder, orderId: ID }, deps());
  if (existsSync(join(orderDir(), "book.json")))
    orderBook = JSON.parse(readFileSync(join(orderDir(), "book.json"), "utf8"));
  mastersBefore = {
    ...Object.fromEntries(Object.entries(hashes(join(work(), "images"))).map(([k, v]) => [`images/${k}`, v])),
    ...Object.fromEntries(Object.entries(hashes(join(work(), "coloring"))).map(([k, v]) => [`coloring/${k}`, v])),
  };

  claudeCalls = 0;
  fetchCalls = 0;
  secondRun = await runFamilyBook({ folder, orderId: ID }, deps());
  secondCalls = { claude: claudeCalls, fetch: fetchCalls };
  mastersAfter = {
    ...Object.fromEntries(Object.entries(hashes(join(work(), "images"))).map(([k, v]) => [`images/${k}`, v])),
    ...Object.fromEntries(Object.entries(hashes(join(work(), "coloring"))).map(([k, v]) => [`coloring/${k}`, v])),
  };
}, T);

afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

const guard = (ctx: any, needPoppler = false) => {
  if (!chromiumOk) return ctx.skip(skipReason);
  if (needPoppler && !popplerOk) return ctx.skip("poppler (pdfinfo, pdftotext) is not installed");
};

describe("family-book through the PDF (mocked AI, real reader copies, validator and Chromium)", () => {
  it(
    "finishes the run with a valid book",
    (ctx) => {
      guard(ctx);
      expect(firstRun.exitCode, firstRun.summary).toBe(0);
      expect(firstRun.summary).toContain("Validation: OK");
      expect(firstRun.summary).toMatch(/PDF: orders-work\/levi-pdf\/book\.pdf \(\d+ pages/);
      expect(orderBook.personalization.titleLine).toBe(TITLE_LINE);
      expect(orderBook.personalization.dedication).toBe(DEDICATION);
    },
    T,
  );

  it("R1(a): every order picture and coloring page the book references exists and fits 400 KB", (ctx) => {
    guard(ctx);
    const mine = orderBook.pages.filter((p: any) => String(p.image.file).startsWith(`orders/${ID}/`));
    expect(mine.length).toBeGreaterThan(0);
    const files: string[] = [];
    for (const p of mine) {
      files.push(p.image.file);
      if (p.coloring?.file && String(p.coloring.file).startsWith(`orders/${ID}/`)) files.push(p.coloring.file);
    }
    expect(files.some((f) => f.includes("/coloring/"))).toBe(true);
    for (const f of files) {
      const file = join(root, "public", f);
      expect(existsSync(file), f).toBe(true);
      expect(statSync(file).size, f).toBeLessThanOrEqual(LIMIT);
    }
    // the precondition: the mocked pictures really were bigger than the budget, so the copies were made, not just kept
    const master = join(work(), "images", list(join(work(), "images"))[0]!);
    expect(statSync(master).size).toBeGreaterThan(LIMIT);
  });

  it("R1(b): masters are in orders-work/<id>/images|coloring and are the files the image mock returned", (ctx) => {
    guard(ctx);
    const keys = Object.keys(mastersBefore);
    expect(keys.filter((k) => k.startsWith("images/")).length).toBeGreaterThanOrEqual(11);
    expect(keys.filter((k) => k.startsWith("coloring/")).length).toBeGreaterThan(0);
    for (const k of keys) {
      const dir = k.startsWith("images/") ? "images" : "coloring";
      const file = join(work(), dir, k.slice(dir.length + 1));
      expect(returned.has(mastersBefore[k]!), `${k} is not a picture the mock returned`).toBe(true);
      expect(statSync(file).size, k).toBeGreaterThan(LIMIT);
    }
    // the public folders hold reader copies, not the masters
    for (const f of list(join(orderDir(), "images")))
      expect(returned.has(sha(readFileSync(join(orderDir(), "images", f))))).toBe(false);
  });

  it("R1(c): book.pdf exists and has one PDF page per planned page (no poppler needed)", (ctx) => {
    guard(ctx);
    expect(existsSync(pdfFile())).toBe(true);
    // count page objects without poppler: "/Type /Page" not followed by "s" (that would be /Pages)
    const raw = readFileSync(pdfFile()).toString("latin1");
    const pageObjects = (raw.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
    expect(pageObjects).toBe(planPages(orderBook).length);
    expect(firstRun.summary).toContain(`(${pageObjects} pages`);
  });

  it("R1(c): book.pdf passes check-pdf", (ctx) => {
    guard(ctx, true);
    expect(existsSync(pdfFile())).toBe(true);
    const info = spawnSync("pdfinfo", [pdfFile()], { encoding: "utf8" });
    expect(info.status).toBe(0);
    expect(Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1])).toBe(planPages(orderBook).length);
    const check = spawnSync(process.execPath, [join(REPO, "scripts/pdf/check-pdf.mjs"), pdfFile()], {
      encoding: "utf8",
    });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  });

  it("R1(d): the PDF text carries the family's title line and dedication", (ctx) => {
    guard(ctx, true);
    const r = spawnSync("pdftotext", ["-layout", pdfFile(), "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(r.status).toBe(0);
    const text = r.stdout.replace(/\s+/g, " ");
    expect(text).toContain(TITLE_LINE);
    expect(text).toContain(DEDICATION);
  });

  it("R1(e): a second run makes no AI call and leaves the masters byte-identical", (ctx) => {
    guard(ctx);
    expect(Object.keys(mastersBefore).length).toBeGreaterThan(0);
    expect(secondRun.exitCode, secondRun.summary).toBe(0);
    expect(secondCalls).toEqual({ claude: 0, fetch: 0 });
    expect(mastersAfter).toEqual(mastersBefore);
  });

  it("never writes a PDF or print folder under public/orders", (ctx) => {
    guard(ctx);
    expect(list(orderDir())).toEqual(["book.json", "coloring", "images"]);
    expect(existsSync(join(root, "pdf"))).toBe(false);
  });
});
