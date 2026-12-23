import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// The repository holds no book: the probe's read of public/book/book.json gets the test copy of Hanukkah instead.
vi.mock("../../scripts/family/lib.mjs", async (importOriginal) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const copy = path.resolve(__dirname, "..", "fixtures", "books", "hanukkah", "book.json");
  const repoBook = path.join("public", "book", "book.json");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    readJson: (file: string) => JSON.parse(fs.readFileSync(String(file).endsWith(repoBook) ? copy : file, "utf8")),
  };
});

// @ts-expect-error plain .mjs script, no type declarations
const { runProbes } = (await import("../../scripts/family/probe.mjs")) as Record<string, any>;
// biome-ignore format: @ts-expect-error must stay on the line it covers
// @ts-expect-error plain .mjs script, no type declarations
const { createLedger, SpendCapError, loadPrompt } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_C = "claude-key-123456";
const KEY_I = "image-key-123456";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const okImage = () => res(200, { data: [{ b64_json: PNG_B64 }] });
const refusedBody = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const IDS = ["ima", "abba", "child1", "child2"];

let dir: string;
let logs: string[];

const config = (extra: Record<string, unknown> = {}) => ({
  claude: { apiKey: KEY_C, resource: "r", deployment: "claude-test-fast" },
  image: {
    apiKey: KEY_I,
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

function writeFamily() {
  mkdirSync(join(dir, "fixtures"), { recursive: true });
  const members = IDS.map((id, i) => ({
    id,
    name: ["Miriam", "David", "Ava", "Noah"][i],
    role: ["Ima/Mom", "Abba/Dad", "child", "child"][i],
    ageGroup: ["adult", "adult", "6–9", "2–5"][i],
    kind: i < 2 ? "photo" : "illustrated",
    look: `look of ${id}`,
    photos: [`${id}.png`],
  }));
  writeFileSync(
    join(dir, "fixtures", "family.json"),
    JSON.stringify({ version: 1, createdAt: "2026-01-01T00:00:00.000Z", promptVersions: {}, members }),
  );
  for (const id of IDS) writeFileSync(join(dir, "fixtures", `${id}.png`), Buffer.from(PNG_B64, "base64"));
}

const photoAnswer = { usable: true, problems: [], ageGroupGuess: "adult" };
const appearanceAnswer = (n: string) => ({
  description: `${n} has dark hair`,
  hair: "dark",
  eyes: "brown",
  skinTone: "olive",
  glasses: false,
  facialHair: "none",
  expression: "calm",
  apparentAgeGroup: "adult",
});

type ClaudeHook = (kind: "photo" | "appearance", n: number, body: any) => any;
/** Claude mock: answers by the schema it is asked for. The hook may return a reply, throw, or undefined (default answer). */
function makeClient(hook?: ClaudeHook) {
  const counts = { photo: 0, appearance: 0 };
  const create = vi.fn(async (body: any) => {
    const kind = "usable" in body.output_config.format.schema.properties ? "photo" : "appearance";
    const n = ++counts[kind];
    const custom = hook?.(kind, n, body);
    if (custom !== undefined) return custom;
    const value = kind === "photo" ? photoAnswer : appearanceAnswer(`m${n}`);
    return {
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(value) }],
      usage: { input_tokens: 100, output_tokens: 50 },
    };
  });
  return { apiKey: KEY_C, messages: { create } };
}
const textReply = (value: unknown) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  usage: { input_tokens: 100, output_tokens: 50 },
});

interface EditCall {
  url: string;
  form: FormData;
  n: number;
}
type EditHandler = (c: EditCall) => any;
/** fetch mock: generations (the sheet) always ok; edits go through the handler (default ok). */
function makeFetch(handler: EditHandler = () => okImage()) {
  const edits: any[] = [];
  const generations: { url: string; body: any }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: any) => {
    if (url.includes("/images/generations")) {
      generations.push({ url, body: JSON.parse(init.body) });
      return okImage();
    }
    const call = { url, form: init.body as FormData, n: edits.length + 1 };
    edits.push(call);
    return handler(call);
  });
  return { fetchImpl, edits, generations };
}

function deps(over: Record<string, unknown> = {}) {
  return {
    config: config(),
    ledger: createLedger({ dir, capUsd: 100 }),
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    ...over,
  };
}
const probesJson = () => JSON.parse(readFileSync(join(dir, "results", "probes.json"), "utf8"));
const callLines = () =>
  readFileSync(join(dir, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const listing = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String).sort() : []);

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network is not allowed in unit tests");
  });
  dir = mkdtempSync(join(tmpdir(), "family-probe-"));
  logs = [];
  writeFamily();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runProbes: full run", () => {
  it("writes probes.json in the documented shape and stores validated Claude outputs", async () => {
    const client = makeClient();
    const { fetchImpl, edits } = makeFetch();
    const r = await runProbes({ deps: deps({ client, fetchImpl }) });
    expect(r.exitCode).toBe(0);
    const p = probesJson();
    expect(p).toEqual(r.probes);
    expect(p.version).toBe(1);
    expect(p.deployments).toEqual({ claude: "claude-test-fast", image: "img-dep" });
    expect(p.promptVersions).toEqual({ "photo-check": 1, appearance: 1, "probe-sheet": 1, "probe-edit": 1 });
    expect(p.claudeJson).toEqual({ ok: true, validFirstTry: 8, reasked: 0, failed: 0 });
    expect(p.photoChecks).toEqual(IDS.map((id) => ({ member: id, photo: `${id}.png`, ...photoAnswer })));
    expect(Object.keys(p.appearance)).toEqual(IDS);
    expect(p.appearance.ima).toEqual(appearanceAnswer("m1"));
    expect(p.sheet).toMatchObject({ ok: true, file: "images/probe-child1-sheet.png" });
    expect(existsSync(join(dir, "images", "probe-child1-sheet.png"))).toBe(true);
    expect(p.edits.endpointStyle).toBe("deployments");
    expect(p.edits.inputFidelity).toBe("supported");
    expect(Object.keys(p.edits.probes)).toEqual(["adultPhoto", "childSheet", "multiRef"]);
    expect(p.edits.probes.adultPhoto).toMatchObject({
      outcome: "ok",
      status: 200,
      error: null,
      file: "images/probe-adultPhoto.png",
      references: 1,
      formShape: "image",
      quality: "medium",
      sentWithInputFidelity: true,
    });
    expect(p.edits.probes.childSheet).toMatchObject({
      outcome: "ok",
      references: 1,
      formShape: "image",
      quality: "medium",
    });
    expect(p.edits.probes.multiRef).toMatchObject({
      outcome: "ok",
      references: 3,
      formShape: "image[]",
      quality: "medium",
    });
    for (const f of ["adultPhoto", "childSheet", "multiRef"])
      expect(existsSync(join(dir, "images", `probe-${f}.png`))).toBe(true);
    expect(p).toMatchObject({
      referenceModeAllowed: true,
      illustratedReferencesAllowed: true,
      multiReferenceAllowed: true,
    });
    expect(edits).toHaveLength(3);
    expect(edits.map((e) => e.form.getAll("image").length + e.form.getAll("image[]").length)).toEqual([1, 1, 3]);
    expect(edits.every((e) => e.form.get("input_fidelity") === "high")).toBe(true);
    // every call is in the cost log with script probe and the documented steps; no key anywhere
    const steps = callLines().map((l) => l.step);
    expect(new Set(callLines().map((l) => l.script))).toEqual(new Set(["probe"]));
    expect(steps.filter((s) => s === "photo-check")).toHaveLength(4);
    expect(steps.filter((s) => s === "appearance")).toHaveLength(4);
    expect(steps).toEqual(expect.arrayContaining(["sheet", "edit-adultPhoto", "edit-childSheet", "edit-multiRef"]));
    const all = [JSON.stringify(p), readFileSync(join(dir, "calls.jsonl"), "utf8"), logs.join("\n")].join("\n");
    expect(all).not.toContain(KEY_C);
    expect(all).not.toContain(KEY_I);
  });

  it("sends the fixture image to Claude as a base64 block and the system prompt from the versioned file", async () => {
    const client = makeClient();
    await runProbes({ only: ["claude"], deps: deps({ client }) });
    const first = (client.messages.create.mock.calls as any[][])[0]![0];
    expect(first.system).toBe(loadPrompt("photo-check").text);
    expect(first.messages[0].content[0]).toMatchObject({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_B64 },
    });
    expect(first.output_config.format.type).toBe("json_schema");
  });

  it("records a re-ask when the first answer was invalid, and still stores the corrected output", async () => {
    const client = makeClient((kind, n) => (kind === "photo" && n === 1 ? textReply({ usable: "yes" }) : undefined));
    await runProbes({ only: ["claude"], deps: deps({ client }) });
    const p = probesJson();
    expect(p.claudeJson).toEqual({ ok: true, validFirstTry: 7, reasked: 1, failed: 0 });
    expect(p.photoChecks).toHaveLength(4);
    expect(p.photoChecks[0]).toMatchObject({ member: "ima", usable: true, ageGroupGuess: "adult" });
  });

  it("records failures: a refused photo check is stored as declined and ok is false", async () => {
    const client = makeClient((kind) =>
      kind === "photo"
        ? { stop_reason: "refusal", content: [], usage: { input_tokens: 1, output_tokens: 1 } }
        : undefined,
    );
    const r = await runProbes({ only: ["claude"], deps: deps({ client }) });
    const p = r.probes;
    expect(p.claudeJson).toEqual({ ok: false, validFirstTry: 4, reasked: 0, failed: 4 });
    expect(p.photoChecks.every((c: any) => c.usable === false && c.problems[0] === "declined")).toBe(true);
    expect(Object.keys(p.appearance)).toHaveLength(4);
  });

  it("a Claude 401 stops the step and counts one failure", async () => {
    const client = makeClient(() => {
      const e: any = new Error("401 bad key");
      e.status = 401;
      throw e;
    });
    const r = await runProbes({ only: ["claude"], deps: deps({ client }) });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
    expect(r.probes.claudeJson).toMatchObject({ ok: false, failed: 1 });
    expect(logs.join("\n")).toContain("Claude answered HTTP 401");
  });
});

describe("runProbes: edits probes", () => {
  it("a refused adultPhoto is sent exactly once, recorded with the exact body, and referenceModeAllowed is false", async () => {
    const { fetchImpl, edits } = makeFetch((c) => (c.n === 1 ? res(400, refusedBody) : okImage()));
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(edits).toHaveLength(3); // adultPhoto once, childSheet once, multiRef once
    expect(edits[0].form.getAll("image")).toHaveLength(1);
    expect(r.probes.edits.probes.adultPhoto).toMatchObject({
      outcome: "refused",
      status: 400,
      error: refusedBody,
      file: null,
    });
    expect(probesJson().edits.probes.adultPhoto.error).toBe(refusedBody);
    expect(probesJson()).toMatchObject({
      referenceModeAllowed: false,
      illustratedReferencesAllowed: true,
      multiReferenceAllowed: true,
    });
    expect(existsSync(join(dir, "images", "probe-adultPhoto.png"))).toBe(false);
    expect(callLines().filter((l) => l.step === "edit-adultPhoto")).toHaveLength(1);
  });

  it("B7: an edit probe that gets 503 on every attempt is written with outcome error", async () => {
    const { fetchImpl, edits } = makeFetch(() => res(503, "busy"));
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(edits.length).toBeGreaterThanOrEqual(4); // retried before giving up
    expect(r.probes.edits.probes.adultPhoto).toMatchObject({ outcome: "error", status: 503 });
    expect(probesJson().edits.probes.adultPhoto.outcome).toBe("error");
  });

  it("a refused probe is not re-sent on a --only edits re-run; the other unfinished probe is, and Claude results are reused", async () => {
    const client = makeClient();
    const first = makeFetch((c) => (c.n === 1 ? res(400, refusedBody) : c.n === 3 ? res(400, "boom") : okImage()));
    await runProbes({ deps: deps({ client, fetchImpl: first.fetchImpl }) });
    expect(probesJson().edits.probes.multiRef.outcome).toBe("error");
    const claudeCalls = client.messages.create.mock.calls.length;

    const second = makeFetch(() => okImage());
    const r = await runProbes({ only: ["edits"], deps: deps({ fetchImpl: second.fetchImpl }) }); // no client at all
    expect(client.messages.create.mock.calls.length).toBe(claudeCalls);
    expect(second.generations).toHaveLength(0);
    expect(second.edits).toHaveLength(1);
    expect(second.edits[0].form.getAll("image[]")).toHaveLength(3); // only multiRef was sent again
    expect(r.probes.edits.probes.adultPhoto).toMatchObject({ outcome: "refused", error: refusedBody });
    expect(r.probes.edits.probes.childSheet.outcome).toBe("ok");
    expect(r.probes.edits.probes.multiRef.outcome).toBe("ok");
    expect(r.probes.photoChecks).toHaveLength(4); // step a reused from the file
    expect(Object.keys(r.probes.appearance)).toHaveLength(4);
    expect(logs.join("\n")).toContain("adultPhoto: refused before, never re-sent");
  });

  it("a refused sheet is never re-sent either", async () => {
    mkdirSync(join(dir, "results"), { recursive: true });
    writeFileSync(
      join(dir, "results", "probes.json"),
      JSON.stringify({
        sheet: { ok: false, outcome: "refused", error: "x" },
        edits: { endpointStyle: "none", inputFidelity: "unknown", probes: {} },
      }),
    );
    const { fetchImpl, generations } = makeFetch();
    const r = await runProbes({ only: ["sheet"], deps: deps({ fetchImpl }) });
    expect(generations).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r.probes.sheet.outcome).toBe("refused");
  });

  it("discovers the v1 endpoint when deployments answers 404, and uses it for the remaining probes", async () => {
    const { fetchImpl, edits } = makeFetch((c) =>
      c.url.includes("/openai/deployments/") ? res(404, '{"error":"DeploymentNotFound"}') : okImage(),
    );
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(r.probes.edits.endpointStyle).toBe("v1");
    expect(edits.map((e) => (e.url.includes("/openai/v1/") ? "v1" : "deployments"))).toEqual([
      "deployments",
      "v1",
      "v1",
      "v1",
    ]);
    expect(edits[1].form.get("model")).toBe("img-dep");
    expect(Object.values(r.probes.edits.probes).map((x: any) => x.outcome)).toEqual(["ok", "ok", "ok"]);
    expect(probesJson().edits.endpointStyle).toBe("v1");
  });

  it("an api-version answer also switches to v1", async () => {
    const { fetchImpl } = makeFetch((c) =>
      c.url.includes("/openai/deployments/")
        ? res(400, "The API version 2024-02-01 does not have operation edits")
        : okImage(),
    );
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(r.probes.edits.endpointStyle).toBe("v1");
    expect(r.probes.edits.probes.adultPhoto.outcome).toBe("ok");
  });

  it("records endpointStyle none and not-found for every probe when both styles 404, sending only two requests", async () => {
    const { fetchImpl, edits } = makeFetch(() => res(404, "not found"));
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(edits).toHaveLength(2);
    expect(r.probes.edits.endpointStyle).toBe("none");
    expect(Object.values(r.probes.edits.probes).map((x: any) => x.outcome)).toEqual([
      "not-found",
      "not-found",
      "not-found",
    ]);
    expect(r.probes).toMatchObject({
      referenceModeAllowed: false,
      illustratedReferencesAllowed: false,
      multiReferenceAllowed: false,
    });
  });

  it("re-sends once without input_fidelity when the service rejects it, and records unsupported", async () => {
    const { fetchImpl, edits } = makeFetch((c) =>
      c.form.get("input_fidelity") ? res(400, '{"error":{"message":"Unknown parameter: input_fidelity"}}') : okImage(),
    );
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(edits.map((e) => e.form.get("input_fidelity"))).toEqual(["high", null, null, null]); // adultPhoto twice, then no more attempts with it
    expect(r.probes.edits.inputFidelity).toBe("unsupported");
    expect(r.probes.edits.probes.adultPhoto).toMatchObject({ outcome: "ok", sentWithInputFidelity: false });
    expect(r.probes.edits.probes.childSheet.sentWithInputFidelity).toBe(false);
    expect(r.probes.referenceModeAllowed).toBe(true);
    expect(callLines().filter((l) => l.step === "edit-adultPhoto")).toHaveLength(2);
  });

  it("a non-refusal error that is neither a style nor a fidelity problem is recorded and sent once", async () => {
    const { fetchImpl, edits } = makeFetch((c) => (c.n === 2 ? res(400, "bad image") : okImage()));
    const r = await runProbes({ only: ["sheet", "edits"], deps: deps({ fetchImpl }) });
    expect(edits).toHaveLength(3);
    expect(r.probes.edits.probes.childSheet).toMatchObject({ outcome: "error", status: 400, error: "bad image" });
    expect(r.probes.illustratedReferencesAllowed).toBe(false);
  });

  it("skips a probe whose reference image is missing, without sending", async () => {
    const { fetchImpl, edits } = makeFetch();
    const r = await runProbes({ only: ["edits"], deps: deps({ fetchImpl }) }); // no sheet was made
    expect(edits).toHaveLength(1); // adultPhoto only
    expect(r.probes.edits.probes.childSheet.outcome).toBe("skipped");
    expect(r.probes.edits.probes.multiRef.outcome).toBe("skipped");
    expect(r.probes.edits.probes.childSheet.error).toContain("reference image missing");
  });
});

describe("runProbes: spend cap, partial results and stale files", () => {
  it("SpendCapError mid edits writes a partial probes.json that keeps endpointStyle and inputFidelity", async () => {
    const { fetchImpl, edits } = makeFetch();
    const r = await runProbes({
      only: ["sheet", "edits"],
      deps: deps({ fetchImpl, config: config({ spendCapUsd: 0.15 }), ledger: createLedger({ dir, capUsd: 0.15 }) }),
    });
    expect(r.exitCode).toBe(1);
    expect(edits).toHaveLength(1);
    expect(logs.join("\n")).toMatch(/Stopped: spend cap reached/);
    const p = probesJson();
    expect(p.edits.endpointStyle).toBe("deployments");
    expect(p.edits.inputFidelity).toBe("supported");
    expect(p.edits.probes.adultPhoto.outcome).toBe("ok");
    expect(p.edits.probes.childSheet).toBeUndefined();
    expect(p.referenceModeAllowed).toBe(true);
    expect(p.sheet.ok).toBe(true);
  });

  it("a stop mid Claude step keeps the counts so far and sets ok false", async () => {
    let reserves = 0;
    const stub = {
      spent: () => 0,
      reserve: () => {
        if (++reserves > 3) throw new SpendCapError("spend cap reached (test)");
      },
      record: () => {},
    };
    const client = makeClient();
    const r = await runProbes({ only: ["claude"], deps: deps({ client, ledger: stub }) });
    expect(r.exitCode).toBe(1);
    expect(client.messages.create).toHaveBeenCalledTimes(3);
    const p = probesJson();
    expect(p.claudeJson).toEqual({ ok: false, validFirstTry: 3, reasked: 0, failed: 0 });
    expect(p.photoChecks).toHaveLength(3);
  });

  it("current promptVersions win over a stale file, and unrelated stale entries stay", async () => {
    mkdirSync(join(dir, "results"), { recursive: true });
    writeFileSync(
      join(dir, "results", "probes.json"),
      JSON.stringify({
        promptVersions: { "photo-check": 99, "probe-edit": 99, legacy: 4 },
        edits: { endpointStyle: "none", inputFidelity: "unknown", probes: {} },
      }),
    );
    const { fetchImpl } = makeFetch();
    await runProbes({ only: ["edits"], deps: deps({ fetchImpl }) });
    expect(probesJson().promptVersions).toEqual({
      "photo-check": 1,
      appearance: 1,
      "probe-sheet": 1,
      "probe-edit": 1,
      legacy: 4,
    });
  });
});

describe("runProbes: dry run and missing input", () => {
  it("--dry-run lists the calls and the estimate, makes no network call and writes nothing", async () => {
    const before = listing(dir);
    const client = makeClient();
    const { fetchImpl } = makeFetch();
    const r = await runProbes({ dryRun: true, deps: deps({ client, fetchImpl }) });
    expect(r).toEqual({ exitCode: 0, probes: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.messages.create).not.toHaveBeenCalled();
    expect(listing(dir)).toEqual(before);
    const out = logs.join("\n");
    expect(out).toMatch(/photo-check\s+ima\/ima\.png/);
    expect(out).toContain("imageEdit multiRef");
    expect(out).toMatch(/Estimated cost of one pass: about \$\d/);
  });

  it("without family.json it exits 1 and names npm run family:fixtures", async () => {
    const empty = mkdtempSync(join(tmpdir(), "family-probe-empty-"));
    const { fetchImpl } = makeFetch();
    const r = await runProbes({ deps: deps({ fetchImpl, config: config({ outDir: empty }) }) });
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("npm run family:fixtures");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(listing(empty)).toEqual([]);
  });

  it("without keys and without injected clients it exits 1 and calls nothing", async () => {
    const noKeys = config({
      claude: { deployment: "c" },
      image: { endpoint: "https://x", deployment: "d", apiVersion: "v" },
    });
    const r = await runProbes({ deps: deps({ config: noKeys }) });
    expect(r.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("is not set");
    expect(existsSync(join(dir, "results"))).toBe(false);
  });

  it("with keys but no Foundry resource or image endpoint it exits 1 naming the missing setting and makes no call", async () => {
    const noRes = config({ claude: { apiKey: KEY_C, deployment: "c", resource: "" } });
    const r1 = await runProbes({ deps: deps({ config: noRes }), only: ["claude"] });
    expect(r1.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
    logs.length = 0;
    const noEp = config({ image: { apiKey: KEY_I, endpoint: "", deployment: "d", apiVersion: "v" } });
    const r2 = await runProbes({ deps: deps({ config: noEp }), only: ["sheet"] });
    expect(r2.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("AZURE_IMAGE_ENDPOINT");
    expect(existsSync(join(dir, "results"))).toBe(false);
  });

  it("an unknown step name throws", async () => {
    await expect(runProbes({ only: ["bogus"], deps: deps() })).rejects.toThrow(/unknown step bogus/);
  });
});
