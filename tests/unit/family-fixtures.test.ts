import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// B12: a test may swap the prompt template for one with two {{look}} placeholders.
const template = vi.hoisted(() => ({ text: null as string | null }));
vi.mock("../../scripts/family/lib.mjs", async (importOriginal) => {
  const real = await importOriginal<Record<string, any>>();
  return {
    ...real,
    loadPrompt: (name: string) =>
      template.text === null ? real.loadPrompt(name) : { version: 1, text: template.text },
  };
});

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const { makeTestFamily, MEMBERS } = (await import("../../scripts/family/make-test-family.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { createLedger } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY = "test-key-123456";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const okImage = () => res(200, { data: [{ b64_json: PNG_B64 }] });
const refusedBody = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';

let dir: string;
let logs: string[];
const config = (extra: Record<string, unknown> = {}) => ({
  claude: { apiKey: KEY },
  image: {
    apiKey: KEY,
    endpoint: "https://img.example.test",
    deployment: "img-dep",
    apiVersion: "2024-02-01",
    auth: "bearer",
  },
  spendCapUsd: 100,
  outDir: dir,
  rpm: 600,
  ...extra,
});
const deps = (fetchImpl: unknown, extra: Record<string, unknown> = {}) => ({
  config: config(),
  ledger: createLedger({ dir, capUsd: 100 }),
  pacer: { wait: async () => {} },
  fetchImpl,
  log: (m: string) => logs.push(m),
  sleep: async () => {},
  ...extra,
});
const listing = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String).sort() : []);

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network is not allowed in unit tests");
  });
  dir = mkdtempSync(join(tmpdir(), "family-fixtures-"));
  logs = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  template.text = null;
});

describe("makeTestFamily", () => {
  it("B12: every {{look}} in the template is replaced, not only the first", async () => {
    template.text = "Portrait of {{look}}. Keep {{look}} the same. Plain background.";
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_u: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return okImage();
    });
    await makeTestFamily({ deps: deps(fetchImpl) });
    expect(bodies).toHaveLength(4);
    bodies.forEach((b, i) => {
      expect(b.prompt).not.toContain("{{look}}");
      expect(b.prompt.split(MEMBERS[i].look)).toHaveLength(3);
    });
  });

  it("B10: the CLI error path prints no key (child process, temp cwd, fake keys, dead endpoints)", () => {
    const KEY = "fake-fixture-key-987654321";
    const tmp = mkdtempSync(join(tmpdir(), `${KEY}-`)); // the key is in the path, so an I/O error quotes it
    mkdirSync(join(tmp, "x"));
    writeFileSync(join(tmp, "fixtures"), "a file where the folder should be");
    const env = {
      PATH: process.env.PATH ?? "",
      FAMILY_TEST_DIR: tmp,
      AZURE_IMAGE_API_KEY: KEY,
      ANTHROPIC_FOUNDRY_API_KEY: KEY,
      AZURE_IMAGE_ENDPOINT: "http://127.0.0.1:9",
      ANTHROPIC_FOUNDRY_BASE_URL: "http://127.0.0.1:9",
    };
    const r = spawnSync(process.execPath, [join(process.cwd(), "scripts", "family", "make-test-family.mjs")], {
      cwd: tmp,
      env,
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("[redacted]");
    expect(r.stdout + r.stderr).not.toContain(KEY);
  });

  it("without an image key and no injected fetch it stops before any call or ledger write", async () => {
    const globalFetch = vi.fn(async () => okImage());
    vi.stubGlobal("fetch", globalFetch);
    const noKey = config({ image: { ...config().image, apiKey: "" } });
    const r = await makeTestFamily({
      deps: { config: noKey, pacer: { wait: async () => {} }, log: (m: string) => logs.push(m), sleep: async () => {} },
    });
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("AZURE_IMAGE_API_KEY is not set");
    expect(globalFetch).toHaveBeenCalledTimes(0);
    expect(existsSync(join(dir, "ledger.json"))).toBe(false);
  });

  it("with a key but no image endpoint and no injected fetch it stops naming AZURE_IMAGE_ENDPOINT before any call", async () => {
    const globalFetch = vi.fn(async () => okImage());
    vi.stubGlobal("fetch", globalFetch);
    const noEp = config({ image: { ...config().image, endpoint: "" } });
    const r = await makeTestFamily({
      deps: { config: noEp, pacer: { wait: async () => {} }, log: (m: string) => logs.push(m), sleep: async () => {} },
    });
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("AZURE_IMAGE_ENDPOINT");
    expect(globalFetch).toHaveBeenCalledTimes(0);
    expect(existsSync(join(dir, "ledger.json"))).toBe(false);
  });

  it("writes 4 PNGs and a family.json of the documented shape", async () => {
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_u: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return okImage();
    });
    const r = await makeTestFamily({ deps: deps(fetchImpl) });
    expect(r).toMatchObject({ exitCode: 0, made: ["ima", "abba", "child1", "child2"], skipped: [], missing: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (const id of ["ima", "abba", "child1", "child2"]) {
      expect(readFileSync(join(dir, "fixtures", `${id}.png`)).equals(Buffer.from(PNG_B64, "base64"))).toBe(true);
    }
    const fam = JSON.parse(readFileSync(join(dir, "fixtures", "family.json"), "utf8"));
    expect(fam.version).toBe(1);
    expect(new Date(fam.createdAt).toISOString()).toBe(fam.createdAt);
    expect(fam.promptVersions).toEqual({ "synthetic-adult": 1, "synthetic-child": 1 });
    expect(fam.members.map((m: any) => m.id)).toEqual(["ima", "abba", "child1", "child2"]);
    expect(fam.members.map((m: any) => m.kind)).toEqual(["photo", "photo", "illustrated", "illustrated"]);
    expect(fam.members[0]).toEqual({
      id: "ima",
      name: "Miriam",
      role: "Ima/Mom",
      ageGroup: "adult",
      kind: "photo",
      look: MEMBERS[0].look,
      photos: ["ima.png"],
    });
    expect(fam.members[2]).toMatchObject({ name: "Ava", role: "child", ageGroup: "6–9", photos: ["child1.png"] });
    expect(fam.members[3]).toMatchObject({ name: "Noah", ageGroup: "2–5" });
    // each prompt carries its member's look, and no template placeholder is left
    bodies.forEach((b, i) => {
      expect(b.prompt).toContain(MEMBERS[i].look);
      expect(b.prompt).not.toContain("{{");
      expect(b.size).toBe("1024x1024");
      expect(b.quality).toBe("medium");
    });
  });

  it("logs every call to calls.jsonl with script make-test-family and step fixture, and never the key", async () => {
    await makeTestFamily({ quality: "low", deps: deps(vi.fn(async () => okImage())) });
    const lines = readFileSync(join(dir, "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(4);
    for (const l of lines)
      expect(l).toMatchObject({
        script: "make-test-family",
        step: "fixture",
        kind: "image-generate",
        quality: "low",
        outcome: "ok",
      });
    const everything = [
      readFileSync(join(dir, "calls.jsonl"), "utf8"),
      readFileSync(join(dir, "ledger.json"), "utf8"),
      logs.join("\n"),
    ].join("\n");
    expect(everything).not.toContain(KEY);
  });

  it("skips existing fixtures without --force and remakes all four with it", async () => {
    const fetchImpl = vi.fn(async () => okImage());
    await makeTestFamily({ deps: deps(fetchImpl) });
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    writeFileSync(join(dir, "fixtures", "abba.png"), "KEEP-ME");
    const again = await makeTestFamily({ deps: deps(fetchImpl) });
    expect(again).toMatchObject({ exitCode: 0, made: [], skipped: ["ima", "abba", "child1", "child2"] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(readFileSync(join(dir, "fixtures", "abba.png"), "utf8")).toBe("KEEP-ME");

    const forced = await makeTestFamily({ force: true, deps: deps(fetchImpl) });
    expect(forced.made).toEqual(["ima", "abba", "child1", "child2"]);
    expect(fetchImpl).toHaveBeenCalledTimes(8);
    expect(readFileSync(join(dir, "fixtures", "abba.png")).equals(Buffer.from(PNG_B64, "base64"))).toBe(true);
  });

  it("makes only the missing image when one fixture exists", async () => {
    await makeTestFamily({ deps: deps(vi.fn(async () => okImage())) });
    const { rmSync } = await import("node:fs");
    rmSync(join(dir, "fixtures", "child2.png"));
    const fetchImpl = vi.fn(async () => okImage());
    const r = await makeTestFamily({ deps: deps(fetchImpl) });
    expect(r.made).toEqual(["child2"]);
    expect(r.skipped).toEqual(["ima", "abba", "child1"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("a refused fixture is reported with the exact error, the others continue, exit code 1, family.json lists what exists", async () => {
    const fetchImpl = vi.fn(async (_u: string, init: any) =>
      JSON.parse(init.body).prompt.includes(MEMBERS[0].look) ? res(400, refusedBody) : okImage(),
    );
    const r = await makeTestFamily({ deps: deps(fetchImpl) });
    expect(r.exitCode).toBe(1);
    expect(r.missing).toEqual(["ima"]);
    expect(r.made).toEqual(["abba", "child1", "child2"]);
    expect(fetchImpl).toHaveBeenCalledTimes(4); // the refusal was sent once, not retried
    expect(existsSync(join(dir, "fixtures", "ima.png"))).toBe(false);
    expect(logs.join("\n")).toContain(`[ima] FAILED (refused, HTTP 400): ${refusedBody}`);
    const fam = JSON.parse(readFileSync(join(dir, "fixtures", "family.json"), "utf8"));
    expect(fam.members.map((m: any) => m.id)).toEqual(["abba", "child1", "child2"]);
  });

  it("a spend cap stops the run with a clear message, exit 1, and the files made so far stay", async () => {
    const r = await makeTestFamily({
      deps: deps(
        vi.fn(async () => okImage()),
        { config: config({ spendCapUsd: 0.05 }), ledger: createLedger({ dir, capUsd: 0.05 }) },
      ),
    });
    expect(r.exitCode).toBe(1);
    expect(r.made).toEqual(["ima"]);
    expect(r.missing).toEqual(["abba", "child1", "child2"]);
    expect(logs.join("\n")).toMatch(/Stopped: spend cap reached/);
    expect(existsSync(join(dir, "fixtures", "ima.png"))).toBe(true);
  });

  it("a key in an error message is redacted in the log", async () => {
    const fetchImpl = vi.fn(async () => res(401, `invalid key ${KEY}`));
    await makeTestFamily({ deps: deps(fetchImpl) });
    expect(logs.join("\n")).not.toContain(KEY);
    expect(logs.join("\n")).toContain("[redacted]");
  });

  it("a thrown fetch is retried (4 sends per image) via the injected sleep", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("reset");
    });
    const sleep = vi.fn(async () => {});
    const r = await makeTestFamily({ deps: deps(fetchImpl, { sleep }) });
    expect(r.exitCode).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(16);
    expect(sleep).toHaveBeenCalledTimes(12);
  });

  it("--dry-run makes no fetch and writes nothing, prints each prompt and the estimate", async () => {
    const fetchImpl = vi.fn(async () => okImage());
    const before = listing(dir);
    const r = await makeTestFamily({ dryRun: true, deps: deps(fetchImpl, { ledger: undefined }) });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(listing(dir)).toEqual(before);
    expect(existsSync(join(dir, "fixtures"))).toBe(false);
    expect(existsSync(join(dir, "ledger.json"))).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.estimateUsd).toBeCloseTo(4 * 0.042, 6);
    const out = logs.join("\n");
    for (const m of MEMBERS) {
      expect(out).toContain(`[${m.id}] ${m.name}`);
      expect(out).toContain(m.look);
    }
    expect(out).toContain("Dry run: 4 image(s) to make");
  });

  it("--dry-run notes existing fixtures and leaves them untouched", async () => {
    await makeTestFamily({ deps: deps(vi.fn(async () => okImage())) });
    const before = listing(dir);
    logs = [];
    const r = await makeTestFamily({ dryRun: true, deps: deps(vi.fn(), { ledger: undefined }) });
    expect(listing(dir)).toEqual(before);
    expect(r.estimateUsd).toBe(0);
    expect(logs.join("\n")).toContain("(exists, would be skipped)");
  });
});
