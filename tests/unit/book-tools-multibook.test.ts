import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// build-book, write-prompts and sync-book-version pick a book by id (or by the old .json path) in a temp repo.

// The Foundry client is replaced (as in write-prompts.test.ts): no network, no keys; the replies are queued here.
let replies: Record<string, unknown>[] = [];
vi.mock("@anthropic-ai/foundry-sdk", () => {
  class ApiError extends Error {
    status = 0;
  }
  class AnthropicFoundry {
    messages = {
      create: async () => {
        const next = replies.shift();
        if (!next) throw new Error("no reply queued");
        return next;
      },
    };
  }
  // The SDK's error classes hang off the client class as statics.
  const errors = ["APIError", "RateLimitError", "AuthenticationError", "PermissionDeniedError", "NotFoundError"];
  Object.assign(
    AnthropicFoundry,
    Object.fromEntries([
      ...errors.map((n) => [n, class extends ApiError {}]),
      ["APIConnectionError", class extends Error {}],
    ]),
  );
  return { default: AnthropicFoundry };
});
// loadDotEnv would read the developer's real .env; only it is replaced.
vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));
// @ts-expect-error plain .mjs script, no type declarations
const { writePrompts } = await import("../../scripts/write-prompts.mjs");
const BUILD = resolve("scripts/build-book.mjs");
const PROMPTS = resolve("scripts/write-prompts.mjs");
const SYNC = resolve("scripts/sync-book-version.mjs");
const FIXTURE = resolve("tests/fixtures/books/sample");

let repo: string;
const node = (script: string, ...args: string[]) => {
  const r = spawnSync("node", [script, ...args], {
    cwd: repo,
    encoding: "utf8",
    // No keys, no endpoint: a dry run must not need the network.
    env: Object.fromEntries([
      ["PATH", process.env.PATH ?? ""],
      ["HOME", repo],
    ]),
  });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
};
const read = (...p: string[]) => readFileSync(join(repo, ...p), "utf8");
const sampleBook = () => join("public", "books", "sample", "book.json");

/** A stored (uncompressed) zip with one file: enough for the .odt reader in build-book. */
function odt(paragraphs: string[]) {
  const content = Buffer.from(
    `<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>` +
      paragraphs.map((p) => `<text:p>${p}</text:p>`).join("") +
      `</office:text></office:body></office:document-content>`,
  );
  const name = Buffer.from("content.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  const localPart = Buffer.concat([local, name, content]);
  const centralPart = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "tools-"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", version: "2.0.0" }));
  mkdirSync(join(repo, "public", "book"), { recursive: true });
  cpSync("public/book/book.json", join(repo, "public", "book", "book.json"));
  cpSync(FIXTURE, join(repo, "public", "books", "sample"), { recursive: true });
  mkdirSync(join(repo, "story", "books", "sample"), { recursive: true });
  writeFileSync(join(repo, "story", "books", "sample", "story.odt"), odt(["Pip found a lantern and carried it home."]));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("build-book --book", () => {
  it("--book sample reads the sample story folder and book and writes nothing in a dry run", () => {
    const before = read(sampleBook());
    const r = node(BUILD, "--book", "sample", "--dry-run", "--no-prompts");
    expect(r.code).toBe(0);
    expect(r.out).toContain("story.odt");
    expect(r.out).toContain("unchanged");
    expect(read(sampleBook())).toBe(before);
    expect(existsSync(join(repo, "story", "story.odt"))).toBe(false);
  });

  it("names the sample story folder when it has no document", () => {
    rmSync(join(repo, "story", "books", "sample", "story.odt"));
    const r = node(BUILD, "--book", "sample", "--dry-run", "--no-prompts");
    expect(r.code).toBe(1);
    expect(r.out).toContain(join("story", "books", "sample"));
  });

  it("an id that is not valid is refused", () => {
    const r = node(BUILD, "--book", "Bad Id", "--dry-run", "--no-prompts");
    expect(r.code).toBe(1);
    expect(r.out).toContain("bad book id");
  });

  it("the .json path form still works", () => {
    const doc = join(repo, "story", "books", "sample", "story.odt");
    const r = node(BUILD, doc, "--book", sampleBook(), "--dry-run", "--no-prompts");
    expect(r.code).toBe(0);
    expect(r.out).toContain("story.odt");
  });

  it("a real run on the sample names new pictures relative to the book's folder", () => {
    writeFileSync(
      join(repo, "story", "books", "sample", "story.odt"),
      odt(["Pip found a lantern and carried it home.", "---", "A second page about a new idea."]),
    );
    const r = node(BUILD, "--book", "sample", "--no-prompts");
    expect(r.code).toBe(0);
    const book = JSON.parse(read(sampleBook()));
    expect(book.pages[2].image.file).toMatch(/^images\/p02-[0-9a-f]{6}\.jpg$/);
    expect(book.pages[2].coloring.file).toMatch(/^coloring\/p02-[0-9a-f]{6}\.png$/);
  });
});

describe("write-prompts --book", () => {
  it("--book sample --dry-run resolves the sample book and writes nothing", () => {
    // A placeholder title makes page 1 "new": only the sample book (not Hanukkah's) reports that.
    const placeholder = read(sampleBook()).replace("The Small Light", "Long, long ago…");
    writeFileSync(join(repo, sampleBook()), placeholder);
    const r = node(PROMPTS, "--book", "sample", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Picture scenes to write or check: 1 (new page)");
    expect(r.out).toContain("Dry run: no model called.");
    expect(read(sampleBook())).toBe(placeholder);
  });

  it("names the new pictures of a sample page relative to the book's folder", async () => {
    const file = join(repo, sampleBook());
    const book = JSON.parse(readFileSync(file, "utf8"));
    book.pages[1] = {
      number: 1,
      title: "Long ago…",
      text: ["Pip found a lantern."],
      image: { alt: "", cast: [], prompt: "" },
    };
    writeFileSync(file, JSON.stringify(book));
    const scene =
      "Pip stands on a quiet hill at dusk and lifts a small glowing lantern high above the winding path home, while the last light turns the grass gold and a few small stars begin to show over the distant roofs.";
    replies = [
      {
        ...JSON.parse('{"stop_reason":"end_turn"}'),
        content: [
          {
            type: "text",
            text: JSON.stringify({
              fits: false,
              title: "The Lantern",
              alt: "Pip lifts a lantern.",
              cast: ["pip"],
              prompt: scene,
              reason: "new",
            }),
          },
        ],
      },
    ];
    const keys = ["ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_FOUNDRY_RESOURCE"] as const;
    const cwd = process.cwd();
    const saved = keys.map((k) => process.env[k]);
    for (const k of keys) process.env[k] = "test";
    process.chdir(repo);
    try {
      const r = await writePrompts({ book: "sample", log: () => {} });
      expect(r.failed).toBe(0);
    } finally {
      process.chdir(cwd);
      keys.forEach((k, i) => {
        const old = saved[i];
        if (old === undefined) delete process.env[k];
        else process.env[k] = old;
      });
    }
    const page = JSON.parse(readFileSync(file, "utf8")).pages[1];
    expect(page.image.file).toMatch(/^images\/p01-[0-9a-f]{6}\.jpg$/);
    expect(page.coloring.file).toMatch(/^coloring\/p01-[0-9a-f]{6}\.png$/);
  });

  it("an unknown sample path fails instead of falling back to Hanukkah", () => {
    rmSync(join(repo, "public", "books", "sample", "book.json"));
    const r = node(PROMPTS, "--book", "sample", "--dry-run");
    expect(r.code).toBe(1);
    expect(r.out).toContain(join("books", "sample", "book.json"));
  });

  it("the .json path form still works", () => {
    const r = node(PROMPTS, "--book", sampleBook(), "--dry-run");
    expect(r.code).toBe(0);
  });

  it("no --book reads Hanukkah's file", () => {
    rmSync(join(repo, "public", "book", "book.json"));
    const r = node(PROMPTS, "--dry-run");
    expect(r.code).toBe(1);
    expect(r.out).toContain(join("public", "book", "book.json"));
  });
});

describe("sync-book-version", () => {
  it("with no arguments updates every book and prints a line for each", () => {
    const r = node(SYNC);
    expect(r.code).toBe(0);
    expect(JSON.parse(read("public", "book", "book.json")).version).toBe("2.0.0");
    expect(JSON.parse(read(sampleBook())).version).toBe("2.0.0");
    expect(r.out).toContain("book.json version set to 2.0.0");
    expect(r.out).toContain("sample book.json version set to 2.0.0");
  });

  it("--book sample updates only the sample", () => {
    const hanukkah = read("public", "book", "book.json");
    const r = node(SYNC, "--book", "sample");
    expect(r.code).toBe(0);
    expect(JSON.parse(read(sampleBook())).version).toBe("2.0.0");
    expect(read("public", "book", "book.json")).toBe(hanukkah);
  });

  it("an unknown --book fails", () => {
    expect(node(SYNC, "--book", "nope").code).toBe(1);
  });

  it("explicit file arguments behave as before", () => {
    const sample = read(sampleBook());
    const r = node(SYNC, "package.json", join("public", "book", "book.json"));
    expect(r.code).toBe(0);
    expect(JSON.parse(read("public", "book", "book.json")).version).toBe("2.0.0");
    expect(read(sampleBook())).toBe(sample);
  });
});
