import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// loadConfig reads the developer's real .env through loadDotEnv; only that is replaced.
vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const lib = await import("../../scripts/family/lib.mjs");
const {
  PRICES,
  SpendCapError,
  assertSafePrompt,
  buildScenePrompt,
  callClaudeJson,
  classifyImageError,
  createLedger,
  createPacer,
  configKeys,
  redactKeys,
  estimateClaudeCost,
  imageEdit,
  imageGenerate,
  imageUrl,
  loadConfig,
  missingClaudeSetting,
  missingImageSetting,
  toWireSchema,
  validateSchema,
  isMouseOnlyProblem,
  readQc,
} = lib as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<string, any>;
const loadPrompt = (name: string) => (lib as Record<string, any>).loadPrompt(name, LEGACY_HANUKKAH_PROFILE);

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY = "test-key-123456";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const okImage = () => res(200, { data: [{ b64_json: PNG_B64 }] });
const refusedBody =
  '{"error":{"code":"content_policy_violation","message":"Your request was rejected by the safety system."}}';

const cfg = (extra: Record<string, unknown> = {}) => ({
  apiKey: KEY,
  endpoint: "https://img.example.test/",
  deployment: "img-dep",
  apiVersion: "2024-02-01",
  auth: "bearer",
  ...extra,
});
const pacer = { wait: async () => {} };
let dir: string;
let ledger: any;
const callLines = () =>
  readFileSync(join(dir, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network is not allowed in unit tests");
  });
  dir = mkdtempSync(join(tmpdir(), "family-lib-"));
  ledger = createLedger({ dir, capUsd: 100 });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("validateSchema", () => {
  it("checks types, including integer and number", () => {
    expect(validateSchema({ type: "string" }, "x")).toEqual([]);
    expect(validateSchema({ type: "string" }, 3)).toEqual(["$: expected string, got number"]);
    expect(validateSchema({ type: "integer" }, 2)).toEqual([]);
    expect(validateSchema({ type: "integer" }, 2.5)).toHaveLength(1);
    expect(validateSchema({ type: "number" }, 2.5)).toEqual([]);
    expect(validateSchema({ type: "number" }, Number.NaN)).toHaveLength(1);
    expect(validateSchema({ type: "boolean" }, "true")).toHaveLength(1);
    expect(validateSchema({ type: "array" }, {})).toHaveLength(1);
    expect(validateSchema({ type: "object" }, [])).toHaveLength(1);
    expect(validateSchema({ type: "object" }, null)).toHaveLength(1);
  });
  it("checks enum", () => {
    expect(validateSchema({ enum: ["a", "b"] }, "a")).toEqual([]);
    expect(validateSchema({ enum: ["a", "b"] }, "c")).toEqual(['$: must be one of "a", "b"']);
  });
  it("checks minLength and maxLength at the boundary", () => {
    const s = { type: "string", minLength: 2, maxLength: 3 };
    expect(validateSchema(s, "ab")).toEqual([]);
    expect(validateSchema(s, "abc")).toEqual([]);
    expect(validateSchema(s, "a")).toEqual(["$: shorter than 2 characters"]);
    expect(validateSchema(s, "abcd")).toEqual(["$: longer than 3 characters"]);
  });
  it("checks minimum and maximum at the boundary", () => {
    const s = { type: "integer", minimum: 1, maximum: 5 };
    expect(validateSchema(s, 1)).toEqual([]);
    expect(validateSchema(s, 5)).toEqual([]);
    expect(validateSchema(s, 0)).toEqual(["$: below minimum 1"]);
    expect(validateSchema(s, 6)).toEqual(["$: above maximum 5"]);
  });
  it("checks minItems, maxItems and items with the index in the path", () => {
    const s = { type: "array", minItems: 1, maxItems: 2, items: { type: "string" } };
    expect(validateSchema(s, ["a"])).toEqual([]);
    expect(validateSchema(s, [])).toEqual(["$: fewer than 1 items"]);
    expect(validateSchema(s, ["a", "b", "c"])).toEqual(["$: more than 2 items"]);
    expect(validateSchema(s, ["a", 2])).toEqual(["$[1]: expected string, got number"]);
  });
  it("checks required, properties and additionalProperties false with nested paths", () => {
    const s = {
      type: "object",
      required: ["a", "b"],
      additionalProperties: false,
      properties: { a: { type: "string" }, b: { type: "object", properties: { c: { type: "integer" } } } },
    };
    expect(validateSchema(s, { a: "x", b: { c: 1 } })).toEqual([]);
    expect(validateSchema(s, { a: "x" })).toEqual(["$.b: required"]);
    expect(validateSchema(s, { a: "x", b: { c: "no" } })).toEqual(["$.b.c: expected integer, got string"]);
    expect(validateSchema(s, { a: "x", b: {}, extra: 1 })).toEqual(["$.extra: not allowed"]);
  });
  it("allows extra properties when additionalProperties is not false", () => {
    expect(validateSchema({ type: "object", properties: { a: { type: "string" } } }, { a: "x", z: 1 })).toEqual([]);
  });
});

describe("validateSchema anyOf (the quality check's mouseSpot)", () => {
  const s = { type: "object", required: ["m"], properties: { m: { anyOf: [{ type: "string" }, { type: "null" }] } } };
  it("accepts a string or null and rejects any other value", () => {
    expect(validateSchema(s, { m: "under the bench" })).toEqual([]);
    expect(validateSchema(s, { m: null })).toEqual([]);
    expect(validateSchema(s, { m: 3 })[0]).toMatch(/^\$\.m: matches none of the allowed forms/);
    expect(validateSchema(s, {})).toEqual(["$.m: required"]);
  });
  it("keeps anyOf on the wire", () => {
    expect(toWireSchema(s).properties.m).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
  });
});

describe("isMouseOnlyProblem / readQc (the hidden mouse is best-effort)", () => {
  it.each([
    "There is no hidden mouse.",
    "No mouse can be found",
    "Two mice are visible instead of one.",
    "The mouse is too small to see",
  ])("drops %s", (p) => expect(isMouseOnlyProblem(p)).toBe(true));
  it.each([
    "The mouse sits on Ava's face.",
    "A mouse covers the father's head",
    "the mouse is over a person",
    "The mouse is on someone's lap",
    "Ava has no glasses and the mouse is missing",
    "The mouse is missing, Noah is missing.",
    "Noah is missing",
    "",
    "the mouse is standing on the boy",
    "A mouse sits on the girl's shoulder",
    "The mouse is in the baby's hands",
    "mice on the children",
    "the mouse is on the man",
    "a mouse on the women",
    "the mouse covers the mother",
    "the mouse is on the father's lap",
    "a mouse on a kid",
    "the mouse is on the adults",
  ])("keeps %s", (p) => expect(isMouseOnlyProblem(p)).toBe(false));
  it("readQc passes a check that failed only for the mouse and keeps every other problem", () => {
    expect(readQc({ pass: false, problems: ["No mouse."] })).toEqual({ pass: true, problems: [], mouseSpot: null });
    expect(readQc({ pass: false, problems: ["No mouse.", "Noah is missing"] })).toEqual({
      pass: false,
      problems: ["Noah is missing"],
      mouseSpot: null,
    });
    expect(readQc({ pass: true, problems: [], mouseSpot: " by the  jar " }).mouseSpot).toBe("by the jar");
  });
});

describe("toWireSchema", () => {
  it("strips unsupported keywords and sets additionalProperties false on every object, without mutating", () => {
    const schema = {
      type: "object",
      required: ["a", "b"],
      properties: {
        a: { type: "string", minLength: 1, maxLength: 5 },
        b: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: { type: "object", properties: { c: { type: "integer", minimum: 1, maximum: 5 } } },
        },
      },
    };
    const before = JSON.stringify(schema);
    const wire = toWireSchema(schema);
    expect(JSON.stringify(schema)).toBe(before);
    expect(wire.additionalProperties).toBe(false);
    expect(wire.required).toEqual(["a", "b"]);
    expect(wire.properties.a).toEqual({ type: "string" });
    expect(wire.properties.b).toEqual({
      type: "array",
      items: { type: "object", properties: { c: { type: "integer" } }, additionalProperties: false },
    });
  });
});

describe("classifyImageError", () => {
  it.each([
    [400, refusedBody],
    [400, "moderation_blocked"],
    [400, "content_filter triggered"],
    [400, "ResponsibleAIPolicyViolation"],
    [400, "blocked by the safety system"],
  ])("refused: %s %s", (status, body) => {
    expect(classifyImageError(status, body)).toBe("refused");
  });
  it("unsupported input_fidelity (a 400 naming the parameter, not a refusal)", () => {
    expect(classifyImageError(400, "Unknown parameter: input_fidelity")).toBe("unsupported");
    expect(classifyImageError(400, "unrecognized field 'x'")).toBe("unsupported");
  });
  it("api-version on 400 and 404", () => {
    expect(classifyImageError(404, "Resource not found: unsupported api version")).toBe("api-version");
    expect(classifyImageError(400, "The API version 2024-02-01 does not have operation edits")).toBe("api-version");
    expect(classifyImageError(400, "Invalid api-version")).toBe("api-version");
  });
  it("not-found on a plain 404", () => {
    expect(classifyImageError(404, '{"error":"DeploymentNotFound"}')).toBe("not-found");
    expect(classifyImageError(404)).toBe("not-found");
  });
  it.each([408, 429, 500, 502, 503, 599])("retryable: %s", (status) => {
    expect(classifyImageError(status, "slow down")).toBe("retryable");
  });
  it("everything else is error", () => {
    expect(classifyImageError(400, "bad request")).toBe("error");
    expect(classifyImageError(401, "unauthorized")).toBe("error");
    expect(classifyImageError(403, "")).toBe("error");
  });
});

describe("spend ledger", () => {
  it("persists across two createLedger instances", () => {
    ledger.record({ script: "t", step: "s", costUsd: 0.5 });
    ledger.record({ script: "t", step: "s", costUsd: 0.25 });
    const again = createLedger({ dir, capUsd: 100 });
    expect(again.spent()).toBeCloseTo(0.75, 6);
    again.record({ script: "t", step: "s", costUsd: 1 });
    expect(JSON.parse(readFileSync(join(dir, "ledger.json"), "utf8"))).toEqual({ spentUsd: 1.75, calls: 3 });
  });
  it("reserve throws SpendCapError when the call would pass the cap, and allows exactly the cap", () => {
    const l = createLedger({ dir, capUsd: 1 });
    l.record({ costUsd: 0.6 });
    expect(() => l.reserve(0.4)).not.toThrow();
    expect(() => l.reserve(0.41)).toThrow(SpendCapError);
    try {
      l.reserve(0.41);
    } catch (e: any) {
      expect(e.code).toBe("SPEND_CAP");
      expect(e.message).toContain("FAMILY_SPEND_CAP");
    }
  });
  it("the cap message names the capSetting it was given", () => {
    const l = createLedger({ dir, capUsd: 1, capSetting: "X_CAP" });
    try {
      l.reserve(5);
      expect.unreachable();
    } catch (e: any) {
      expect(e).toBeInstanceOf(SpendCapError);
      expect(e.message).toContain("X_CAP");
      expect(e.message).not.toContain("FAMILY_SPEND_CAP");
    }
  });
  it("fails closed on a NaN cap and on a NaN estimate", () => {
    const cfgNaN = loadConfig({ FAMILY_SPEND_CAP: "abc" });
    expect(Number.isNaN(cfgNaN.spendCapUsd)).toBe(true);
    const l = createLedger({ dir, capUsd: cfgNaN.spendCapUsd });
    expect(() => l.reserve(0.01)).toThrow(SpendCapError);
    expect(() => createLedger({ dir, capUsd: 5 }).reserve(Number.NaN)).toThrow(SpendCapError);
  });
  it("reserve throws before fetchImpl is called", async () => {
    const tight = createLedger({ dir, capUsd: 0.01 });
    const fetchImpl = vi.fn();
    await expect(
      imageGenerate({ cfg: cfg(), prompt: "A calm hill.", ledger: tight, pacer, fetchImpl, script: "t", step: "s" }),
    ).rejects.toBeInstanceOf(SpendCapError);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "calls.jsonl"))).toBe(false);
  });
  it("calls.jsonl lines have the documented fields and never the key", async () => {
    const fetchImpl = vi.fn(async () => okImage());
    await imageGenerate({
      cfg: cfg(),
      prompt: "A calm hill.",
      quality: "low",
      size: "1024x1024",
      ledger,
      pacer,
      fetchImpl,
      script: "unit",
      step: "one",
    });
    const [line] = callLines();
    expect(line).toMatchObject({
      script: "unit",
      step: "one",
      kind: "image-generate",
      model: "img-dep",
      images: 1,
      quality: "low",
      size: "1024x1024",
      outcome: "ok",
      status: 200,
    });
    expect(typeof line.at).toBe("string");
    expect(new Date(line.at).toISOString()).toBe(line.at);
    expect(typeof line.latencyMs).toBe("number");
    expect(line.costUsd).toBeCloseTo(0.011, 6);
    expect(readFileSync(join(dir, "calls.jsonl"), "utf8")).not.toContain(KEY);
  });
});

describe("createPacer", () => {
  it("spaces calls at least 60000/rpm ms apart", async () => {
    let t = 1000;
    const sleep = vi.fn(async (ms: number) => {
      t += ms;
    });
    const p = createPacer(10, { now: () => t, sleep });
    await p.wait();
    expect(sleep).not.toHaveBeenCalled();
    t += 1000;
    await p.wait();
    expect(sleep).toHaveBeenCalledWith(5000);
  });
});

describe("imageUrl", () => {
  it("builds both styles and never puts the key in the URL", () => {
    const c = cfg();
    expect(imageUrl(c, "generations")).toBe(
      "https://img.example.test/openai/deployments/img-dep/images/generations?api-version=2024-02-01",
    );
    expect(imageUrl(c, "edits", "v1")).toBe("https://img.example.test/openai/v1/images/edits");
    expect(imageUrl(c, "edits", "v1")).not.toContain(KEY);
    expect(imageUrl(c, "edits")).not.toContain(KEY);
  });
  it("the key travels only in headers (bearer or api-key)", async () => {
    const seen: any[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any) => {
      seen.push({ url, init });
      return okImage();
    });
    await imageGenerate({ cfg: cfg(), prompt: "A hill.", ledger, pacer, fetchImpl, script: "t", step: "s" });
    await imageGenerate({
      cfg: cfg({ auth: "api-key" }),
      prompt: "A hill.",
      style: "v1",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
    });
    expect(seen[0].init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(seen[1].init.headers["api-key"]).toBe(KEY);
    expect(seen[1].url).toBe("https://img.example.test/openai/v1/images/generations");
    expect(JSON.parse(seen[1].init.body).model).toBe("img-dep");
    for (const s of seen) {
      expect(s.url).not.toContain(KEY);
      expect(String(s.init.body)).not.toContain(KEY);
    }
  });
});

describe("imageGenerate", () => {
  it("retries 429 then succeeds: 3 fetch calls, waits 2s then 4s, every attempt recorded", async () => {
    const queue = [res(429, "rate limited"), res(429, "rate limited"), okImage()];
    const fetchImpl = vi.fn(async () => queue.shift());
    const sleep = vi.fn(async () => {});
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A calm hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(r.ok).toBe(true);
    expect(r.b64).toBe(PNG_B64);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[2000], [4000]]);
    expect(callLines().map((l) => [l.outcome, l.status])).toEqual([
      ["error", 429],
      ["error", 429],
      ["ok", 200],
    ]);
  });
  it("never retries a refusal and returns the exact error text", async () => {
    const fetchImpl = vi.fn(async () => res(400, refusedBody));
    const sleep = vi.fn(async () => {});
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A calm hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, outcome: "refused", status: 400, error: refusedBody });
    expect(callLines()).toHaveLength(1);
    expect(callLines()[0].outcome).toBe("refused");
  });
  it("gives up after 3 retries on a persistent 5xx (4 sends)", async () => {
    const fetchImpl = vi.fn(async () => res(503, "busy"));
    const sleep = vi.fn(async () => {});
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A calm hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls).toEqual([[2000], [4000], [8000]]);
    expect(r).toMatchObject({ ok: false, outcome: "failed", status: 503 });
  });
  it("B7: a 500 on every attempt ends with outcome failed (never retryable), keeping the last status", async () => {
    const fetchImpl = vi.fn(async () => res(500, "server broke"));
    const sleep = vi.fn(async () => {});
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A calm hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(r).toMatchObject({ ok: false, outcome: "failed", status: 500, error: "server broke" });
    const e = await imageEdit({
      cfg: cfg(),
      prompt: "A calm hill.",
      images: [{ data: Buffer.from("x"), mime: "image/png", name: "a.png" }],
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(e).toMatchObject({ ok: false, outcome: "failed", status: 500 });
  });
  it("does not retry a plain 400 error", async () => {
    const fetchImpl = vi.fn(async () => res(400, "bad request"));
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep: async () => {},
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, outcome: "error", status: 400, error: "bad request" });
  });
  it("retries a thrown fetch like a 5xx (status 0), records every attempt and redacts the key", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`connect failed for ${KEY}`);
    });
    const sleep = vi.fn(async () => {});
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
    expect(r.error).toContain("network error");
    expect(r.error).not.toContain(KEY);
    const lines = callLines();
    expect(lines).toHaveLength(4);
    expect(lines.every((l) => l.outcome === "error" && !("status" in l))).toBe(true);
    expect(readFileSync(join(dir, "calls.jsonl"), "utf8")).not.toContain(KEY);
  });
  it("a thrown fetch that recovers succeeds on the retry", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => {
      if (n++ === 0) throw new Error("reset");
      return okImage();
    });
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep: async () => {},
    });
    expect(r.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("a 200 without data is an error, not ok", async () => {
    const fetchImpl = vi.fn(async () => res(200, { data: [] }));
    const r = await imageGenerate({
      cfg: cfg(),
      prompt: "A hill.",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
      sleep: async () => {},
    });
    expect(r).toMatchObject({ ok: false, outcome: "error", status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("rejects a risky prompt before any fetch", async () => {
    const fetchImpl = vi.fn(async () => okImage());
    await expect(
      imageGenerate({ cfg: cfg(), prompt: "no blood here", ledger, pacer, fetchImpl, script: "t", step: "s" }),
    ).rejects.toMatchObject({ code: "RISKY_WORDS" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("imageEdit", () => {
  const img = (name: string) => ({ data: Buffer.from(`bytes-${name}`), mime: "image/png", name });
  it("sends one reference as a single image field", async () => {
    let init: any;
    const fetchImpl = vi.fn(async (_u: string, i: any) => {
      init = i;
      return okImage();
    });
    const r = await imageEdit({
      cfg: cfg(),
      prompt: "A portrait.",
      images: [img("a.png")],
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
    });
    expect(r.ok).toBe(true);
    expect(r.formShape).toBe("image");
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.getAll("image")).toHaveLength(1);
    expect(form.getAll("image[]")).toHaveLength(0);
    expect(form.get("prompt")).toBe("A portrait.");
    expect(form.get("n")).toBe("1");
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(init.headers["Content-Type"]).toBeUndefined();
  });
  it("sends several references as repeated image[] fields, plus extra fields", async () => {
    let init: any,
      url = "";
    const fetchImpl = vi.fn(async (u: string, i: any) => {
      url = u;
      init = i;
      return okImage();
    });
    const r = await imageEdit({
      cfg: cfg(),
      prompt: "A family.",
      images: [img("a.png"), img("b.png"), img("c.png")],
      extra: { input_fidelity: "high" },
      style: "v1",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
    });
    expect(r.formShape).toBe("image[]");
    const form = init.body as FormData;
    expect(form.getAll("image[]")).toHaveLength(3);
    expect(form.getAll("image")).toHaveLength(0);
    expect(form.get("input_fidelity")).toBe("high");
    expect(form.get("model")).toBe("img-dep");
    expect(url).toBe("https://img.example.test/openai/v1/images/edits");
    const blob = form.getAll("image[]")[1] as File;
    expect(Buffer.from(await blob.arrayBuffer()).toString()).toBe("bytes-b.png");
    expect(blob.name).toBe("b.png");
  });
  it("records the reference charge in the cost and never re-sends a refusal", async () => {
    const fetchImpl = vi.fn(async () => res(400, refusedBody));
    const r = await imageEdit({
      cfg: cfg(),
      prompt: "A portrait.",
      images: [img("a.png"), img("b.png")],
      quality: "low",
      ledger,
      pacer,
      fetchImpl,
      script: "t",
      step: "s",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, outcome: "refused", error: refusedBody, formShape: "image[]" });
    const [line] = callLines();
    expect(line.kind).toBe("image-edit");
    expect(line.costUsd).toBeCloseTo(0.016 + 2 * PRICES.inputImageUsd, 6);
  });
});

describe("redactKeys and configKeys", () => {
  it("replaces every occurrence of both keys and leaves short or empty keys alone", () => {
    const out = redactKeys("a KEYONE-12345 b KEYTWO-12345 c KEYONE-12345 abc", [
      "KEYONE-12345",
      "KEYTWO-12345",
      "abc",
      "",
      undefined,
    ]);
    expect(out).toBe("a [redacted] b [redacted] c [redacted] abc");
    expect(redactKeys(42, ["12345678"])).toBe("42");
  });
  it("configKeys lists the claude and image keys and drops missing ones", () => {
    expect(configKeys({ claude: { apiKey: "c-key" }, image: { apiKey: "i-key" } })).toEqual(["c-key", "i-key"]);
    expect(configKeys({ claude: {}, image: { apiKey: "i-key" } })).toEqual(["i-key"]);
  });
});

describe("callClaudeJson", () => {
  const schema = {
    type: "object",
    required: ["a", "b"],
    properties: {
      a: { type: "string", minLength: 2, maxLength: 9 },
      b: {
        type: "array",
        minItems: 1,
        items: { type: "object", properties: { c: { type: "integer", minimum: 1, maximum: 5 } } },
      },
    },
  };
  const good = { a: "hello", b: [{ c: 3 }] };
  const reply = (text: string, extra: Record<string, unknown> = {}) => ({
    stop_reason: "end_turn",
    content: [{ type: "text", text }],
    usage: { input_tokens: 1000, output_tokens: 500 },
    ...extra,
  });
  const clientWith = (replies: any[]) => {
    const create = vi.fn(async (_body?: any) => {
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    });
    return { apiKey: KEY, messages: { create } };
  };
  const run = (client: any, extra: Record<string, unknown> = {}) =>
    callClaudeJson({
      client,
      model: "claude-test-fast",
      system: "sys",
      content: "hi",
      schema,
      ledger,
      script: "t",
      step: "claude",
      ...extra,
    });

  it("sends output_config.format json_schema with the wire schema and no tool_choice, and returns the parsed value", async () => {
    const client = clientWith([reply(JSON.stringify(good))]);
    const v = await run(client);
    expect(v).toEqual(good);
    const body = (client.messages.create.mock.calls as any[][])[0]![0];
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.output_config.format.schema).toEqual(toWireSchema(schema));
    expect(JSON.stringify(body.output_config.format.schema)).not.toMatch(
      /minLength|maxLength|minItems|minimum|maximum/,
    );
    expect(body.output_config.format.schema.additionalProperties).toBe(false);
    expect(body.output_config.format.schema.properties.b.items.additionalProperties).toBe(false);
    expect("tool_choice" in body).toBe(false);
    expect(body.model).toBe("claude-test-fast");
    expect(body.system).toBe("sys");
  });
  it("records tokens and a token-based cost (fast rates for a -fast model)", async () => {
    await run(clientWith([reply(JSON.stringify(good))]));
    const [line] = callLines();
    expect(line).toMatchObject({
      kind: "claude",
      model: "claude-test-fast",
      inputTokens: 1000,
      outputTokens: 500,
      outcome: "ok",
      script: "t",
      step: "claude",
    });
    expect(line.costUsd).toBeCloseTo((1000 * 8 + 500 * 40) / 1e6, 8);
    expect(ledger.spent()).toBeCloseTo(line.costUsd, 8);
  });
  it("B6: an SDK error whose message holds the key is thrown redacted, with the original as cause", async () => {
    const original = Object.assign(new Error(`401 bad credential ${KEY} rejected`), {
      status: 401,
      name: "AuthenticationError",
    });
    const client = clientWith([original]);
    const err: any = await run(client).then(
      () => null,
      (e: any) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain("[redacted]");
    expect(err.status).toBe(401);
    expect(err.name).toBe("AuthenticationError");
    expect(err.cause).toBe(original);
  });
  it("re-asks once on invalid JSON, with the problems in the follow-up message", async () => {
    const client = clientWith([reply("not json"), reply(JSON.stringify(good))]);
    expect(await run(client)).toEqual(good);
    expect(client.messages.create).toHaveBeenCalledTimes(2);
    const msgs = (client.messages.create.mock.calls as any[][])[1]![0].messages;
    expect(msgs).toHaveLength(3);
    expect(msgs[2].content).toContain("not valid JSON");
    expect(callLines().map((l) => l.outcome)).toEqual(["invalid", "ok"]);
  });
  it("re-asks once on a schema violation (the full schema, stripped limits included)", async () => {
    const client = clientWith([reply(JSON.stringify({ a: "x", b: [{ c: 3 }] })), reply(JSON.stringify(good))]);
    expect(await run(client)).toEqual(good);
    expect((client.messages.create.mock.calls as any[][])[1]![0].messages[2].content).toContain(
      "shorter than 2 characters",
    );
  });
  it("throws INVALID_JSON after the second failure and calls Claude exactly twice", async () => {
    const client = clientWith([reply("nope"), reply("still nope"), reply(JSON.stringify(good))]);
    await expect(run(client)).rejects.toMatchObject({ code: "INVALID_JSON" });
    expect(client.messages.create).toHaveBeenCalledTimes(2);
    expect(callLines().map((l) => l.outcome)).toEqual(["invalid", "invalid"]);
  });
  it("throws CLAUDE_REFUSED on stop_reason refusal and records refused", async () => {
    const client = clientWith([reply("", { stop_reason: "refusal", stop_details: { category: "x" } })]);
    await expect(run(client)).rejects.toMatchObject({ code: "CLAUDE_REFUSED" });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
    expect(callLines()[0].outcome).toBe("refused");
  });
  it("throws CUT_OFF on max_tokens", async () => {
    const client = clientWith([reply("{", { stop_reason: "max_tokens" })]);
    await expect(run(client)).rejects.toMatchObject({ code: "CUT_OFF" });
    expect(callLines()[0]).toMatchObject({ outcome: "error", error: "cut off (max_tokens)" });
  });
  it("stores an SDK error that contains the key as [redacted]", async () => {
    const err: any = new Error(`401 invalid key ${KEY}`);
    err.status = 401;
    await expect(run(clientWith([err]))).rejects.toThrow("401");
    const [line] = callLines();
    expect(line).toMatchObject({ outcome: "error", status: 401 });
    expect(line.error).toContain("[redacted]");
    expect(line.error).not.toContain(KEY);
    expect(readFileSync(join(dir, "calls.jsonl"), "utf8")).not.toContain(KEY);
  });
  it("reserves before the call: a spent-out ledger throws SpendCapError and never calls Claude", async () => {
    const client = clientWith([reply(JSON.stringify(good))]);
    await expect(run(client, { ledger: createLedger({ dir, capUsd: 0 }) })).rejects.toBeInstanceOf(SpendCapError);
    expect(client.messages.create).not.toHaveBeenCalled();
  });
});

describe("PRICES and estimates", () => {
  it("picks fast rates for a -fast deployment and standard for any other", () => {
    expect(estimateClaudeCost({ inputTokens: 1e6, outputTokens: 1e6, model: "claude-opus-5-5-fast" })).toBe(
      PRICES.claude.fast.input + PRICES.claude.fast.output,
    );
    expect(estimateClaudeCost({ inputTokens: 1e6, outputTokens: 1e6, model: "claude-opus-5-5" })).toBe(
      PRICES.claude.standard.input + PRICES.claude.standard.output,
    );
    expect(estimateClaudeCost({ inputTokens: 1e6 })).toBe(4);
    expect(estimateClaudeCost({ inputTokens: 1e6, model: "x-fast" })).toBe(8);
    expect(estimateClaudeCost({ inputTokens: 1e6, model: "fast-x" })).toBe(4);
  });
});

describe("loadConfig", () => {
  it("reads only the env object passed in, with defaults", () => {
    const c = loadConfig({
      AZURE_IMAGE_API_KEY: "k1",
      FAMILY_TEST_DIR: "/x",
      FAMILY_SPEND_CAP: "3",
      REQUESTS_PER_MINUTE: "20",
      AZURE_AUTH: "api-key",
    });
    expect(c.image).toMatchObject({
      apiKey: "k1",
      auth: "api-key",
      deployment: "gpt-image-2.5-sunburst",
      apiVersion: "2024-02-01",
    });
    expect(c.claude).toMatchObject({ apiKey: "k1", deployment: "claude-opus-5-5-fast" });
    expect(c).toMatchObject({ outDir: "/x", spendCapUsd: 3, rpm: 20 });
    const d = loadConfig({});
    expect(d).toMatchObject({ outDir: "family-test", spendCapUsd: 15, rpm: 10 });
    expect(d.image.auth).toBe("bearer");
    expect(d.image.apiKey).toBeUndefined();
  });

  it("has no default Foundry resource or image endpoint; the missing-setting helpers name them", () => {
    const d = loadConfig({});
    expect(d.claude.resource).toBe("");
    expect(d.image.endpoint).toBe("");
    expect(missingClaudeSetting(d)).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
    expect(missingImageSetting(d)).toContain("AZURE_IMAGE_ENDPOINT");
    const set = loadConfig({ ANTHROPIC_FOUNDRY_RESOURCE: "r1", AZURE_IMAGE_ENDPOINT: "https://r1.example.com" });
    expect(missingClaudeSetting(set)).toBeNull();
    expect(missingImageSetting(set)).toBeNull();
    expect(missingClaudeSetting(loadConfig({ ANTHROPIC_FOUNDRY_BASE_URL: "http://127.0.0.1:9" }))).toBeNull();
  });

  it("treats a copied <your-...> placeholder as a missing setting", () => {
    const ph = loadConfig({
      ANTHROPIC_FOUNDRY_RESOURCE: "<your-resource>",
      AZURE_IMAGE_ENDPOINT: "https://<your-resource>.cognitiveservices.azure.com",
    });
    expect(missingClaudeSetting(ph)).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
    expect(missingImageSetting(ph)).toContain("AZURE_IMAGE_ENDPOINT");
  });

  it("ignores the old AZURE_API_KEY name (AZURE_IMAGE_API_KEY is the only image key)", () => {
    const old = loadConfig({ AZURE_API_KEY: "xxxxxx" }); // old name, not AZURE_IMAGE_API_KEY
    expect(old.image.apiKey).toBeUndefined();
    expect(old.claude.apiKey).toBeUndefined();
    const now = loadConfig({ AZURE_IMAGE_API_KEY: "k1" });
    expect(now.image.apiKey).toBe("k1");
    expect(now.claude.apiKey).toBe("k1");
  });
});

describe("loadPrompt", () => {
  it("parses the version and returns the body without the version line", () => {
    const p = loadPrompt("photo-check");
    expect(p.version).toBe(1);
    expect(p.text.length).toBeGreaterThan(20);
    expect(p.text).not.toMatch(/^version:/);
  });
  it("throws a clear error for a missing prompt file", () => {
    expect(() => loadPrompt("does-not-exist-xyz")).toThrow(/prompt file not found/);
  });
  it("every family prompt file starts with a parseable version and passes assertSafePrompt", () => {
    for (const n of [
      "photo-check",
      "appearance",
      "character-sheet",
      "page-scene",
      "quality-check",
      "lampstand-check",
      "coloring",
      "consistency",
    ]) {
      const p = loadPrompt(n);
      expect(Number.isInteger(p.version)).toBe(true);
      expect(() => assertSafePrompt(p.text)).not.toThrow();
    }
  });
});

describe("buildScenePrompt", () => {
  const book = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "books", "hanukkah", "book.json"), "utf8"));
  const page = book.pages.find((p: any) => p.number === 14);

  it("equals the picture prompt format: STYLE, cast lines, SCENE", () => {
    const cast = page.image.cast
      .map((id: string) => book.cast[id])
      .filter(Boolean)
      .join("\n");
    expect(buildScenePrompt(book, page)).toBe(`STYLE: ${book.imageStyle}\n\n${cast}\n\nSCENE: ${page.image.prompt}`);
  });
  it("applies castOverrides and a replacement scene without mutating the book", () => {
    const before = JSON.stringify(book);
    const out = buildScenePrompt(book, page, { castOverrides: { family: "OVERRIDE FAMILY" }, scene: "NEW SCENE" });
    expect(out).toContain("OVERRIDE FAMILY");
    expect(out).not.toContain(book.cast.family);
    expect(out.endsWith("SCENE: NEW SCENE")).toBe(true);
    expect(out).toContain(book.cast.judah);
    expect(JSON.stringify(book)).toBe(before);
  });
  it("uses the coloring style and prompt for style coloring", () => {
    const withColoring = { image: { cast: ["judah"], prompt: "PICTURE" }, coloring: { prompt: "OUTLINE ONLY" } };
    const out = buildScenePrompt(book, withColoring, { style: "coloring" });
    expect(out).toBe(`STYLE: ${book.coloringStyle}\n\n${book.cast.judah}\n\nSCENE: OUTLINE ONLY`);
    const fallback = buildScenePrompt(book, { image: { cast: [], prompt: "PICTURE" } }, { style: "coloring" });
    expect(fallback.endsWith("SCENE: PICTURE")).toBe(true);
  });
});

describe("assertSafePrompt", () => {
  it("rejects 'no blood' with code RISKY_WORDS", () => {
    expect(() => assertSafePrompt("a quiet street, no blood")).toThrow(/risky words: blood/);
    try {
      assertSafePrompt("they attack");
    } catch (e: any) {
      expect(e.code).toBe("RISKY_WORDS");
    }
  });
  it("accepts a gentle prompt", () => {
    expect(() => assertSafePrompt("A girl lights a candle in a warm kitchen.")).not.toThrow();
  });
});

describe("lampstandProblems and expectsLampstand", () => {
  const { lampstandProblems, expectsLampstand, LAMPSTAND_SCHEMA } = lib as Record<string, any>;
  const book = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "books", "hanukkah", "book.json"), "utf8"));
  const page = (prompt: string, cast: string[] = []) => ({ number: 1, image: { prompt, cast } });

  it("seven branches is no problem, whether or not one is expected", () => {
    expect(lampstandProblems({ present: true, branches: 7 }, { expected: true })).toEqual([]);
    expect(lampstandProblems({ present: true, branches: 7 })).toEqual([]);
  });

  it("nine and five branches are a problem that names the count and says what seven look like", () => {
    for (const b of [9, 5, 6, 8, 0]) {
      const p = lampstandProblems({ present: true, branches: b }, { expected: false });
      expect(p).toHaveLength(1);
      expect(p[0]).toContain(`has ${b} branches`);
      expect(p[0]).toMatch(/exactly seven branches with seven lamps: one central stem and three branches on each side/);
      expect(p[0]).not.toMatch(/menorah has nine/i);
    }
  });

  it("a lampstand the scene names but the picture lacks is a problem; one nobody expected is not", () => {
    expect(lampstandProblems({ present: false, branches: null }, { expected: true })).toEqual([
      "the seven-branched lampstand named in the scene is missing",
    ]);
    expect(lampstandProblems({ present: false, branches: null }, { expected: false })).toEqual([]);
    expect(lampstandProblems({ present: false, branches: null })).toEqual([]);
  });

  it("an answer that cannot be read, or has no count, is a problem only where one is expected", () => {
    for (const bad of [
      null,
      undefined,
      {},
      "seven",
      { present: "yes", branches: 7 },
      { present: true, branches: null },
      { present: true, branches: 7.5 },
    ]) {
      expect(lampstandProblems(bad, { expected: true })).toEqual(["the lampstand could not be counted"]);
      expect(lampstandProblems(bad, { expected: false })).toEqual([]);
    }
  });

  it("LAMPSTAND_SCHEMA accepts a count or null and rejects a missing field, a fraction or a count above 20", () => {
    const ok = (v: unknown) => lib.validateSchema(LAMPSTAND_SCHEMA, v).length === 0;
    expect(ok({ present: true, branches: 7 })).toBe(true);
    expect(ok({ present: false, branches: null })).toBe(true);
    expect(ok({ present: true })).toBe(false);
    expect(ok({ present: true, branches: 7.5 })).toBe(false);
    expect(ok({ present: true, branches: 21 })).toBe(false);
    expect(ok({ present: true, branches: 20 })).toBe(true);
  });

  it("over the real book: the lampstand pages expect one, the hanukkiyah-only page does not", () => {
    const expecting = book.pages.filter((p: any) => expectsLampstand(p)).map((p: any) => p.number);
    expect(expecting).toEqual([0, 9, 16, 17, 20]);
    expect(expecting).not.toContain(19);
    const nineLights = book.pages.find((p: any) => p.number === 19);
    expect(String(nineLights.image.prompt)).toMatch(/hanukkiyah|nine/i); // precondition: page 19 really shows the Hanukkah lights
    expect(expectsLampstand(nineLights)).toBe(false);
  });

  it("reads the scene text only: a lampstand listed only in the cast does not count", () => {
    expect(expectsLampstand(page("A family lights candles at the kitchen table.", ["lampstand", "temple"]))).toBe(
      false,
    );
    expect(expectsLampstand(page("The golden lampstand glows."))).toBe(true);
    expect(expectsLampstand(page("a seven-branched light stands in the hall"))).toBe(true);
    expect(expectsLampstand(page("The golden menorah glows in the Temple."))).toBe(true);
    expect(expectsLampstand(page("A Hanukkah menorah with nine lights on the sill."))).toBe(false);
    expect(expectsLampstand(null)).toBe(false);
    expect(expectsLampstand({})).toBe(false);
  });
});
