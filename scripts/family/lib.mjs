// Shared library for the family-book Phase 0 scripts (make-test-family, probe, pages).
// Config from .env, a persisted spend ledger with a cap, a JSONL cost log, a rate-limit pacer,
// Claude calls with JSON-schema structured output, image generations/edits with refusal
// classification, prompt files, scene prompts and risky-word checks.
//
// Every network function takes an injectable fetchImpl / client / clock, so tests never touch the
// network. The API key is used only in loadConfig, the auth header and the Claude client
// constructor; it is never printed, logged or written (error text is redacted).

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AnthropicFoundry from "@anthropic-ai/foundry-sdk";
import { loadDotEnv, RISKY_WORDS } from "../book-utils.mjs";
import { mouseHint } from "./order.mjs";
import { HANUKKAH_PROFILE, renderPrompt } from "./profile.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---------------------------------------------------------------- config

/**
 * Reads settings (after loading .env; values already set win). Same defaults as
 * scripts/write-prompts.mjs (claude) and scripts/generate-images.sh (image).
 * The Foundry resource and the image endpoint have no default: a missing one is an empty string here
 * (so --help, dry runs and estimates work) and is reported by missingClaudeSetting / missingImageSetting
 * where a request would be made.
 */
export function loadConfig(env = process.env) {
  loadDotEnv();
  return {
    claude: {
      apiKey: env.ANTHROPIC_FOUNDRY_API_KEY || env.AZURE_IMAGE_API_KEY,
      resource: env.ANTHROPIC_FOUNDRY_RESOURCE || "",
      baseURL: env.ANTHROPIC_FOUNDRY_BASE_URL || undefined,
      deployment: env.AZURE_CHAT_DEPLOYMENT || "claude-opus-5-5-fast",
    },
    image: {
      apiKey: env.AZURE_IMAGE_API_KEY,
      endpoint: env.AZURE_IMAGE_ENDPOINT || "",
      deployment: env.AZURE_IMAGE_DEPLOYMENT || "gpt-image-2.5-sunburst",
      apiVersion: env.AZURE_IMAGE_API_VERSION || "2024-02-01",
      auth: env.AZURE_AUTH === "api-key" ? "api-key" : "bearer",
    },
    spendCapUsd: env.FAMILY_SPEND_CAP !== undefined && env.FAMILY_SPEND_CAP !== "" ? Number(env.FAMILY_SPEND_CAP) : 15,
    outDir: env.FAMILY_TEST_DIR || "family-test",
    rpm: Number(env.REQUESTS_PER_MINUTE) || 10,
  };
}

/** The message for a Claude call that has neither a Foundry resource nor a base URL, else null. */
export function missingClaudeSetting(config) {
  const set = (v) => Boolean(v) && !String(v).includes("<your-"); // a copied .env.example placeholder counts as unset
  if (set(config?.claude?.baseURL) || set(config?.claude?.resource)) return null;
  return "No Claude endpoint: ANTHROPIC_FOUNDRY_RESOURCE (the resource name, https://<resource>.services.ai.azure.com/anthropic/) or ANTHROPIC_FOUNDRY_BASE_URL is not set; put it in .env (see .env.example).";
}

/** The message for an image call without an endpoint, else null. */
export function missingImageSetting(config) {
  if (config?.image?.endpoint && !String(config.image.endpoint).includes("<your-")) return null; // a copied placeholder counts as unset
  return "No image endpoint: AZURE_IMAGE_ENDPOINT is not set (https://<your-resource>.cognitiveservices.azure.com); put it in .env (see .env.example).";
}

// ---------------------------------------------------------------- files

/** The three folders under the output directory. */
export function paths(outDir) {
  return { fixtures: join(outDir, "fixtures"), results: join(outDir, "results"), images: join(outDir, "images") };
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Pretty JSON with a trailing newline; creates parent folders. */
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

// ---------------------------------------------------------------- prices

/**
 * ESTIMATES, to be replaced by the measurements Phase 0 records in calls.jsonl.
 *  - claude: USD per million tokens. A deployment name ending in "-fast" is fast mode
 *    ($8 / $40); any other is standard Claude Opus 5.5 ($4 / $20). Source: claude-api skill model table.
 *  - image: USD per image by size and quality. Stand-in: published GPT Image 1.5 per-image prices
 *    (estimate; the deployment's real prices may differ). Sizes not listed use the 1024x1536 rates.
 *  - inputImageUsd: estimate per reference image sent to /images/edits.
 */
export const PRICES = {
  claude: { standard: { input: 4, output: 20 }, fast: { input: 8, output: 40 } },
  image: {
    "1024x1024": { low: 0.011, medium: 0.042, high: 0.167 },
    "1024x1536": { low: 0.016, medium: 0.063, high: 0.25 },
  },
  inputImageUsd: 0.01,
};

/** Claude cost in USD. Callers must pass `model` (the deployment name) so "-fast" rates apply; without it the standard rates are used. */
export function estimateClaudeCost({ inputTokens = 0, outputTokens = 0, model = "" } = {}) {
  const r = /-fast$/.test(model) ? PRICES.claude.fast : PRICES.claude.standard;
  return (inputTokens * r.input + outputTokens * r.output) / 1e6;
}

/** Image cost in USD: n images plus a charge per reference image. */
export function estimateImageCost({ quality = "medium", size = "1024x1536", n = 1, inputImages = 0 } = {}) {
  const table = PRICES.image[size] ?? PRICES.image["1024x1536"];
  return n * (table[quality] ?? table.medium) + inputImages * PRICES.inputImageUsd;
}

// ---------------------------------------------------------------- spend ledger

export class SpendCapError extends Error {
  constructor(message) {
    super(message);
    this.name = "SpendCapError";
    this.code = "SPEND_CAP";
  }
}

/**
 * Cumulative spend in <dir>/ledger.json ({ spentUsd, calls }), one JSON line per call in
 * <dir>/calls.jsonl. reserve() throws SpendCapError before a call that would pass the cap.
 */
export function createLedger({ dir, capUsd, capSetting = "FAMILY_SPEND_CAP" }) {
  const file = join(dir, "ledger.json");
  const log = join(dir, "calls.jsonl");
  let state = { spentUsd: 0, calls: 0 };
  if (existsSync(file)) {
    const saved = readJson(file);
    state = { spentUsd: Number(saved.spentUsd) || 0, calls: Number(saved.calls) || 0 };
  }
  return {
    spent: () => state.spentUsd,
    reserve(estimateUsd) {
      if (!(state.spentUsd + estimateUsd <= capUsd)) {
        // fails closed on a NaN cap or estimate
        throw new SpendCapError(
          `spend cap reached: $${state.spentUsd.toFixed(2)} spent + $${estimateUsd.toFixed(2)} estimated would pass the $${capUsd} cap (${capSetting})`,
        );
      }
    },
    record(entry) {
      state = { spentUsd: state.spentUsd + (Number(entry.costUsd) || 0), calls: state.calls + 1 };
      writeJson(file, state);
      appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    },
  };
}

// ---------------------------------------------------------------- pacing

/** wait() spaces calls at least 60000/rpm ms apart. now/sleep are injectable for tests. */
export function createPacer(rpm, { now = Date.now, sleep = defaultSleep } = {}) {
  const gap = 60000 / rpm;
  let last = null;
  return {
    async wait() {
      if (last !== null) {
        const remaining = last + gap - now();
        if (remaining > 0) await sleep(remaining);
      }
      last = now();
    },
  };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- prompts

/** Throws (code RISKY_WORDS) if the text has a word image models refuse. */
export function assertSafePrompt(text) {
  const hit = RISKY_WORDS.filter((r) => r.test(text)).map((r) => r.source.replace(/\\b/g, ""));
  if (hit.length) {
    const e = new Error(`prompt has risky words: ${hit.join(", ")}`);
    e.code = "RISKY_WORDS";
    throw e;
  }
}

/** Reads prompts/family/<name>.md. First line "version: <n>"; returns { version, text }. */
export function loadPrompt(name, profile = HANUKKAH_PROFILE, options = {}) {
  const file = join(REPO_ROOT, "prompts", "family", `${name}.md`);
  if (!existsSync(file)) throw new Error(`prompt file not found: ${file}`);
  const raw = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const nl = raw.indexOf("\n");
  const first = nl < 0 ? raw : raw.slice(0, nl);
  const m = first.match(/^version:\s*(\d+)\s*$/);
  if (!m) throw new Error(`prompt file ${file} must start with "version: <n>"`);
  const body = (nl < 0 ? "" : raw.slice(nl + 1)).replace(/^\n+/, "");
  return { version: Number(m[1]), text: renderPrompt(body, profile, options) };
}

/**
 * Mirrors build_prompt in scripts/generate-images.sh: "STYLE: ...\n\n<cast lines>\n\nSCENE: ...".
 * castOverrides[id] replaces book.cast[id]; scene replaces the page's scene text. Never mutates.
 */
export function buildScenePrompt(book, page, { style = "image", castOverrides = {}, scene = null } = {}) {
  const styleText = style === "coloring" ? book.coloringStyle : book.imageStyle;
  const cast = (page.image?.cast ?? [])
    .map((id) => (Object.hasOwn(castOverrides, id) ? castOverrides[id] : book.cast?.[id]))
    .filter(Boolean)
    .join("\n");
  const sceneText =
    scene ?? (style === "coloring" ? (page.coloring?.prompt ?? page.image?.prompt) : page.image?.prompt);
  return `STYLE: ${styleText}\n\n${cast}\n\nSCENE: ${sceneText}`;
}

// ---------------------------------------------------------------- images

/**
 * Sorts a failed image response. Order: refused, api-version, unsupported, not-found, retryable, error.
 * "refused" calls are never re-sent.
 */
export function classifyImageError(status, bodyText = "") {
  const body = String(bodyText);
  if (/content_policy_violation|content_filter|moderation_blocked|safety|ResponsibleAIPolicyViolation/i.test(body))
    return "refused";
  if (
    (status === 400 || status === 404) &&
    /api[-_ ]?version|unsupported (api|operation)|operation .{0,60}(not supported|unsupported)/i.test(body)
  )
    return "api-version";
  if (
    status === 400 &&
    /input_fidelity|(unknown|unsupported|unrecognized|invalid|not supported)\b.{0,40}\b(parameter|field|argument)|\b(parameter|field|argument)\b.{0,40}(unknown|unsupported|unrecognized|not supported)/i.test(
      body,
    )
  )
    return "unsupported";
  if (status === 404) return "not-found";
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return "retryable";
  return "error";
}

/**
 * op = "generations" | "edits"; style = "deployments" (<endpoint>/openai/deployments/<d>/images/<op>?api-version=<v>)
 * or "v1" (<endpoint>/openai/v1/images/<op>; the body then carries model: <deployment>).
 * The key is never in the URL.
 */
export function imageUrl(image, op, style = "deployments") {
  const endpoint = image.endpoint.replace(/\/+$/, "");
  if (style === "v1") return `${endpoint}/openai/v1/images/${op}`;
  return `${endpoint}/openai/deployments/${image.deployment}/images/${op}?api-version=${image.apiVersion}`;
}

function authHeader(image) {
  return image.auth === "api-key"
    ? { "api-key": image.apiKey ?? "" }
    : { Authorization: `Bearer ${image.apiKey ?? ""}` };
}

/** Replaces every occurrence of each key (8 characters or longer) in the text with [redacted]. */
export function redactKeys(text, keys = []) {
  let out = String(text);
  for (const k of keys) if (k && String(k).length >= 8) out = out.split(String(k)).join("[redacted]");
  return out;
}

/** The secrets a config holds, for redactKeys. */
export function configKeys(config) {
  return [config?.claude?.apiKey, config?.image?.apiKey].filter(Boolean);
}

const BACKOFF_MS = [2000, 4000, 8000];

async function sendImage({
  cfg,
  op,
  prompt,
  quality,
  size,
  style,
  inputImages,
  makeInit,
  ledger,
  pacer,
  fetchImpl,
  script,
  step,
  sleep,
  formShape,
}) {
  assertSafePrompt(prompt);
  const estimate = estimateImageCost({ quality, size, inputImages });
  const url = imageUrl(cfg, op, style);
  const kind = op === "edits" ? "image-edit" : "image-generate";
  let last;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    ledger.reserve(estimate); // throws SpendCapError before the call
    await pacer.wait();
    const t0 = Date.now();
    let status = 0,
      text = "";
    try {
      const res = await fetchImpl(url, { method: "POST", ...makeInit() });
      status = res.status;
      text = await res.text();
    } catch (e) {
      text = `network error: ${e.message}`; // status stays 0
    }
    const latencyMs = Date.now() - t0;
    const error = redactKeys(text, [cfg.apiKey]).slice(0, 2000);
    let b64 = null;
    if (status === 200) {
      try {
        b64 = JSON.parse(text).data?.[0]?.b64_json ?? null;
      } catch {
        /* handled below */
      }
    }
    const ok = status === 200 && Boolean(b64);
    // status 0 = the fetch itself threw (network failure): transient, so retryable like a 5xx.
    const outcome = ok
      ? "ok"
      : status === 200
        ? "error"
        : status === 0
          ? "retryable"
          : classifyImageError(status, text);
    ledger.record({
      script,
      step,
      kind,
      model: cfg.deployment,
      images: 1,
      quality,
      size,
      latencyMs,
      outcome: ok ? "ok" : outcome === "refused" ? "refused" : "error",
      ...(status ? { status } : {}),
      ...(ok ? {} : { error: status === 200 ? "200 response without data[0].b64_json" : error }),
      costUsd: estimate, // conservative: failed calls log the estimate too
    });
    if (ok) return { ok: true, b64, latencyMs, costUsd: estimate, ...(formShape ? { formShape } : {}) };
    last = {
      ok: false,
      outcome,
      status,
      error: status === 200 ? "200 response without data[0].b64_json" : error,
      latencyMs,
      ...(formShape ? { formShape } : {}),
    };
    if (outcome !== "retryable") return last; // refused is never re-sent
    if (attempt === BACKOFF_MS.length) return { ...last, outcome: "failed" }; // retries exhausted
    await sleep(BACKOFF_MS[attempt]);
  }
  return last;
}

/** Text-to-image. A network failure (fetch throws, status 0) is treated as "retryable": same 3 retries (2s/4s/8s), every attempt recorded; a refusal is never re-sent. Returns { ok: true, b64, latencyMs, costUsd } or { ok: false, outcome, status, error, latencyMs }. */
export async function imageGenerate({
  cfg,
  prompt,
  quality = "medium",
  size = "1024x1536",
  style = "deployments",
  ledger,
  pacer,
  fetchImpl = fetch,
  script,
  step,
  sleep = defaultSleep,
}) {
  const body = {
    prompt,
    size,
    quality,
    background: "auto",
    output_format: "png",
    n: 1,
    ...(style === "v1" ? { model: cfg.deployment } : {}),
  };
  return sendImage({
    cfg,
    op: "generations",
    prompt,
    quality,
    size,
    style,
    inputImages: 0,
    ledger,
    pacer,
    fetchImpl,
    script,
    step,
    sleep,
    makeInit: () => ({
      headers: { "Content-Type": "application/json", ...authHeader(cfg) },
      body: JSON.stringify(body),
    }),
  });
}

/**
 * Image edit with reference images, multipart/form-data. One image is sent as a single "image"
 * field; two or more as repeated "image[]" fields (the result carries formShape). `extra` is merged
 * into the form (e.g. { input_fidelity: "high" }).
 */
export async function imageEdit({
  cfg,
  prompt,
  images,
  quality = "medium",
  size = "1024x1536",
  style = "deployments",
  extra = {},
  ledger,
  pacer,
  fetchImpl = fetch,
  script,
  step,
  sleep = defaultSleep,
}) {
  const formShape = images.length === 1 ? "image" : "image[]";
  return sendImage({
    cfg,
    op: "edits",
    prompt,
    quality,
    size,
    style,
    inputImages: images.length,
    ledger,
    pacer,
    fetchImpl,
    script,
    step,
    sleep,
    formShape,
    makeInit: () => {
      const form = new FormData();
      form.append("prompt", prompt);
      form.append("size", size);
      form.append("quality", quality);
      form.append("n", "1");
      if (style === "v1") form.append("model", cfg.deployment);
      for (const [k, v] of Object.entries(extra)) form.append(k, String(v));
      for (const img of images) form.append(formShape, new Blob([img.data], { type: img.mime }), img.name);
      return { headers: authHeader(cfg), body: form }; // fetch sets the multipart boundary
    },
  });
}

// ---------------------------------------------------------------- Claude

/** Foundry client, as in scripts/write-prompts.mjs (resource xor baseURL). */
export function createClaude(cfg) {
  return new AnthropicFoundry({
    apiKey: cfg.apiKey,
    ...(cfg.baseURL ? { baseURL: cfg.baseURL } : { resource: cfg.resource }),
    maxRetries: 4,
    timeout: 180_000,
  });
}

const WIRE_STRIP = ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"];

/**
 * Turns a schema into one structured outputs accepts: strips minimum, maximum, minLength,
 * maxLength, minItems, maxItems and sets additionalProperties: false on EVERY object.
 * Because of that, a map keyed by member id must be built per call with those ids listed as
 * explicit (required) `properties`; a free-form map is not possible. Keep the full schema for
 * validateSchema, which still enforces the stripped limits.
 */
export function toWireSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toWireSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out = { ...schema };
  for (const k of WIRE_STRIP) delete out[k];
  if (out.properties)
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, toWireSchema(v)]));
  if (out.items) out.items = toWireSchema(out.items);
  for (const k of ["anyOf", "oneOf", "allOf"]) if (out[k]) out[k] = out[k].map(toWireSchema);
  for (const k of ["$defs", "definitions"])
    if (out[k]) out[k] = Object.fromEntries(Object.entries(out[k]).map(([n, v]) => [n, toWireSchema(v)]));
  if (out.type === "object" || out.properties) out.additionalProperties = false;
  return out;
}

const MOUSE_WORDS = /\b(?:mouse|mice)\b/i;
// A mouse on or over a face or a person breaks the picture rules: that problem is always kept.
const MOUSE_ON_PERSON =
  /\b(?:faces?|heads?|persons?|people|someone|anyone|body|bodies|members?|child|children|kids?|girls?|boys?|man|men|wom[ae]n|mothers?|fathers?|bab(?:y|ies)|adults?|hands?|laps?|shoulders?)\b/i;

/**
 * True when a quality-check problem is only about the hidden mouse being missing, extra, hard to see or
 * where it is. A problem that also names anything else (each clause must mention the mouse) or says the
 * mouse is on or over a face or a person is not mouse-only.
 */
export function isMouseOnlyProblem(problem) {
  const s = String(problem);
  if (!MOUSE_WORDS.test(s) || MOUSE_ON_PERSON.test(s)) return false;
  const clauses = s
    .split(/[;,.:!?]|\b(?:and|but|also|while|plus)\b/i)
    .map((c) => c.trim())
    .filter((c) => /[a-z]/i.test(c));
  return clauses.every((c) => MOUSE_WORDS.test(c));
}

/**
 * The hidden mouse is best-effort: a problem only about the mouse never fails a picture or causes a redraw.
 * Returns { pass, problems, mouseSpot }: mouse-only problems dropped (a check that failed only for them
 * passes), every other problem kept, and mouseSpot as a safe reader hint (see mouseHint) or null.
 * Used by book-pages.mjs (orders) and pages.mjs (Phase 0).
 */
export function readQc(qc) {
  const raw = Array.isArray(qc?.problems) ? qc.problems : [];
  const problems = raw.filter((p) => !isMouseOnlyProblem(p));
  const pass = qc?.pass === true || (raw.length > 0 && problems.length === 0);
  let mouseSpot = mouseHint(qc?.mouseSpot);
  if (mouseSpot) {
    try {
      assertSafePrompt(mouseSpot);
    } catch {
      mouseSpot = null;
    }
  }
  return { pass, problems: pass ? [] : problems, mouseSpot };
}

/** The counted Temple lampstand: whether one is visible and how many branches it has (null when none). Shared by the quality check and the lampstand check. */
export const LAMPSTAND_SCHEMA = {
  type: "object",
  required: ["present", "branches"],
  properties: {
    present: { type: "boolean" },
    branches: { anyOf: [{ type: "integer", minimum: 0, maximum: 20 }, { type: "null" }] },
  },
};

const LAMPSTAND_WORDS = /\b(?:lampstand|seven-branched)\b/i;

/**
 * True when the picture scene of a foundation page names the Temple lampstand: "lampstand", "seven-branched",
 * or a "menorah" not qualified as a Hanukkah menorah (hanukkiyah, nine lights). Reads the scene text only
 * (page.image.prompt), never the cast id list. Pure.
 */
export function expectsLampstand(page) {
  const text = String(page?.image?.prompt ?? "");
  if (LAMPSTAND_WORDS.test(text)) return true;
  for (const m of text.matchAll(/\bmenorah\b/gi)) {
    const around = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 60);
    if (!/hanukk|nine/i.test(around)) return true;
  }
  return false;
}

/**
 * Problems with a counted lampstand answer (see LAMPSTAND_SCHEMA). A lampstand that is visible must have
 * exactly seven branches; one the scene names must be there; an answer that cannot be read counts as a
 * problem only where a lampstand is expected. Never a mouse problem: code, not the model, decides.
 */
export function lampstandProblems(lampstand, { expected = false } = {}) {
  const ok = lampstand && typeof lampstand === "object" && typeof lampstand.present === "boolean";
  if (!ok) return expected ? ["the lampstand could not be counted"] : [];
  if (lampstand.present) {
    const b = lampstand.branches;
    if (!Number.isInteger(b)) return expected ? ["the lampstand could not be counted"] : [];
    if (b !== 7)
      return [
        `the Temple lampstand has ${b} branches; it must have exactly seven branches with seven lamps: one central stem and three branches on each side`,
      ];
    return [];
  }
  return expected ? ["the seven-branched lampstand named in the scene is missing"] : [];
}

/** Validates value against a JSON-Schema subset (anyOf included). Returns error strings (empty = valid). */
export function validateSchema(schema, value, at = "$") {
  const errors = [];
  if (Array.isArray(schema.anyOf)) {
    const tries = schema.anyOf.map((s) => validateSchema(s, value, at));
    if (!tries.some((e) => e.length === 0))
      errors.push(`${at}: matches none of the allowed forms (${tries.map((e) => e[0]).join("; ")})`);
  }
  const t = schema.type;
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (t) {
    const okType =
      t === "integer"
        ? Number.isInteger(value)
        : t === "number"
          ? typeof value === "number" && Number.isFinite(value)
          : t === "array"
            ? Array.isArray(value)
            : t === "object"
              ? kind === "object"
              : kind === t;
    if (!okType) return [`${at}: expected ${t}, got ${kind}`];
  }
  if (schema.enum && !schema.enum.includes(value))
    errors.push(`${at}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      errors.push(`${at}: shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      errors.push(`${at}: longer than ${schema.maxLength} characters`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      errors.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validateSchema(schema.items, v, `${at}[${i}]`)));
  }
  if (kind === "object" && (t === "object" || schema.properties || schema.required)) {
    for (const k of schema.required ?? []) if (!(k in value)) errors.push(`${at}.${k}: required`);
    for (const [k, sub] of Object.entries(schema.properties ?? {}))
      if (k in value) errors.push(...validateSchema(sub, value[k], `${at}.${k}`));
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) if (!(k in (schema.properties ?? {}))) errors.push(`${at}.${k}: not allowed`);
    }
  }
  return errors;
}

function claudeError(message, code) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * One Claude call with JSON-schema structured output (output_config.format), mirroring chat() in
 * scripts/write-prompts.mjs. No forced tool choice (Opus 5.5 returns 400 on it). `content` is
 * Messages API content: a string or blocks (text and base64 image). Validates with the full schema,
 * asks once more with the problems, records every call. Throws with code CLAUDE_REFUSED, CUT_OFF
 * or INVALID_JSON.
 */
export async function callClaudeJson(args) {
  try {
    return await callClaudeJsonInner(args);
  } catch (e) {
    if (e instanceof SpendCapError || !(e instanceof Error)) throw e;
    const safe = new Error(redactKeys(e.message, [args.client?.apiKey]), { cause: e });
    if (e.code !== undefined) safe.code = e.code;
    if (e.status !== undefined) safe.status = e.status;
    if (e.name) safe.name = e.name;
    throw safe;
  }
}

async function callClaudeJsonInner({
  client,
  model,
  system,
  content,
  schema,
  ledger,
  script,
  step,
  maxTokens = 16000,
  effort = "medium",
}) {
  const messages = [{ role: "user", content }];
  const wire = toWireSchema(schema);
  const blocks = Array.isArray(content) ? content : [{ type: "text", text: String(content) }];
  // Rough pre-call estimate: ~3 chars per token, ~1500 tokens per image, 4000 output tokens.
  const estInput =
    Math.ceil(
      (String(system ?? "").length + blocks.filter((b) => b.type === "text").reduce((n, b) => n + b.text.length, 0)) /
        3,
    ) +
    1500 * blocks.filter((b) => b.type === "image").length;
  const estimate = estimateClaudeCost({ inputTokens: estInput, outputTokens: 4000, model });
  let problems = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    ledger.reserve(estimate);
    const t0 = Date.now();
    let res;
    try {
      res = await client.messages.create({
        model,
        max_tokens: maxTokens,
        system,
        messages,
        output_config: { effort, format: { type: "json_schema", schema: wire } },
      });
    } catch (e) {
      ledger.record({
        script,
        step,
        kind: "claude",
        model,
        latencyMs: Date.now() - t0,
        outcome: "error",
        ...(e.status ? { status: e.status } : {}),
        error: redactKeys(String(e.message), [client.apiKey]).slice(0, 2000),
        costUsd: estimate,
      });
      throw e;
    }
    const latencyMs = Date.now() - t0;
    const inputTokens = res.usage?.input_tokens ?? 0;
    const outputTokens = res.usage?.output_tokens ?? 0;
    const costUsd = res.usage ? estimateClaudeCost({ inputTokens, outputTokens, model }) : estimate;
    const entry = { script, step, kind: "claude", model, inputTokens, outputTokens, latencyMs, costUsd };
    if (res.stop_reason === "refusal") {
      const cat = res.stop_details?.category;
      ledger.record({ ...entry, outcome: "refused" });
      throw claudeError(`the model declined this request${cat ? ` (${cat})` : ""}`, "CLAUDE_REFUSED");
    }
    if (res.stop_reason === "max_tokens") {
      ledger.record({ ...entry, outcome: "error", error: "cut off (max_tokens)" });
      throw claudeError("the answer was cut off (max_tokens)", "CUT_OFF");
    }
    const raw = (res.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    let value;
    try {
      value = JSON.parse(raw);
      problems = validateSchema(schema, value);
    } catch {
      problems = ["the answer was not valid JSON"];
    }
    if (!problems.length) {
      ledger.record({ ...entry, outcome: "ok" });
      return value;
    }
    ledger.record({ ...entry, outcome: "invalid", error: problems.join("; ").slice(0, 2000) });
    messages.push({ role: "assistant", content: raw || "(empty)" });
    messages.push({
      role: "user",
      content: `Your answer had these problems: ${problems.join("; ")}. Answer again, fixing them.`,
    });
  }
  throw claudeError(`the model's answer was not usable (${problems.join("; ")})`, "INVALID_JSON");
}
