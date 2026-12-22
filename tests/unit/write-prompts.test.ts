import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Foundry client is replaced: no network, and every request is recorded.
const calls: { options: Record<string, unknown>; body: Record<string, any> }[] = [];
let replies: Record<string, unknown>[] = [];

vi.mock("@anthropic-ai/foundry-sdk", () => {
  class APIError extends Error {
    status = 0;
  }
  class RateLimitError extends APIError {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class NotFoundError extends APIError {}
  class APIConnectionError extends Error {}
  class AnthropicFoundry {
    static APIError = APIError;
    static RateLimitError = RateLimitError;
    static AuthenticationError = AuthenticationError;
    static PermissionDeniedError = PermissionDeniedError;
    static NotFoundError = NotFoundError;
    static APIConnectionError = APIConnectionError;
    messages: { create: (body: Record<string, any>) => Promise<unknown> };
    constructor(options: Record<string, unknown>) {
      this.messages = {
        create: async (body) => {
          calls.push({ options, body });
          const next = replies.shift();
          if (!next) throw new Error("no reply queued");
          return next;
        },
      };
    }
  }
  return { default: AnthropicFoundry };
});

// loadDotEnv would read the developer's real .env (keys, deployments) and change what these tests see.
// Only it is replaced; every other book-utils export stays real.
vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const { writePrompts } = await import("../../scripts/write-prompts.mjs");

const scene =
  "Judah stands on a hill above the Temple at dawn, looking toward Jerusalem while the light turns gold over the stone walls, and his brothers gather around him with worried but hopeful faces.";
const answer = (extra: Record<string, unknown> = {}) => ({
  stop_reason: "end_turn",
  content: [
    { type: "thinking", thinking: "" },
    {
      type: "text",
      text: JSON.stringify({
        fits: false,
        title: "Dawn Over Jerusalem",
        alt: "Judah looks toward Jerusalem at dawn.",
        cast: ["judah"],
        prompt: scene,
        reason: "matches",
        ...extra,
      }),
    },
  ],
});

function makeBook(): string {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  mkdirSync(join(dir, "book"));
  const file = join(dir, "book", "book.json");
  writeFileSync(
    file,
    JSON.stringify({
      title: "Test Book",
      cast: { judah: "Judah, a young man" },
      promptRules: ["Keep it gentle."],
      pages: [
        { number: 0, title: "Cover", text: [], image: { file: "images/p00.jpg", alt: "", prompt: "cover" } },
        {
          number: 1,
          title: "Long ago…",
          text: ["Judah looked at the city."],
          image: { file: "images/p01.jpg", alt: "", cast: [], prompt: "" },
          coloring: { file: "coloring/p01.png" },
        },
      ],
    }),
  );
  return file;
}

const ENV = [
  "ANTHROPIC_FOUNDRY_API_KEY",
  "AZURE_IMAGE_API_KEY",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "AZURE_CHAT_DEPLOYMENT",
  "AZURE_CHAT_FALLBACK_DEPLOYMENT",
];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.ANTHROPIC_FOUNDRY_API_KEY = "test-key";
  process.env.ANTHROPIC_FOUNDRY_RESOURCE = "test-resource";
  calls.length = 0;
  replies = [];
});
afterEach(() => {
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

describe("writePrompts on Foundry", () => {
  it("calls the fast Claude deployment with a system prompt and a JSON schema, and saves the scene", async () => {
    const file = makeBook();
    replies = [answer()];
    const r = await writePrompts({ book: file, log: () => {} });

    expect(r).toEqual({ changed: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    const { options, body } = calls[0]!;
    expect(options).toMatchObject({ apiKey: "test-key", resource: "test-resource" });
    expect(options).not.toHaveProperty("baseURL");
    expect(body.model).toBe("claude-opus-5-5-fast");
    expect(body).not.toHaveProperty("speed");
    expect(body).not.toHaveProperty("thinking");
    expect(body.system).toContain("Keep it gentle.");
    expect(body.messages).toEqual([{ role: "user", content: expect.stringContaining("Judah looked at the city.") }]);
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.output_config.format.schema.properties.cast.items.enum).toEqual(["judah"]);

    const page = JSON.parse(readFileSync(file, "utf8")).pages[1];
    expect(page.title).toBe("Dawn Over Jerusalem");
    expect(page.image.prompt).toBe(scene);
    expect(page.image.cast).toEqual(["judah"]);
  });

  it("uses the base URL instead of the resource when one is set", async () => {
    process.env.ANTHROPIC_FOUNDRY_BASE_URL = "https://example.services.ai.azure.com/anthropic/";
    replies = [answer()];
    await writePrompts({ book: makeBook(), log: () => {} });
    expect(calls[0]!.options).toMatchObject({ baseURL: "https://example.services.ai.azure.com/anthropic/" });
    expect(calls[0]!.options).not.toHaveProperty("resource");
  });

  it("stops before any call and names the missing setting when there is neither a resource nor a base URL", async () => {
    delete process.env.ANTHROPIC_FOUNDRY_RESOURCE;
    const lines: string[] = [];
    const r = await writePrompts({ book: makeBook(), log: (l: string) => lines.push(l) });
    expect(r).toMatchObject({ changed: 0, failed: 0, skippedReason: "not configured" });
    expect(calls).toHaveLength(0);
    expect(lines.join("\n")).toContain("ANTHROPIC_FOUNDRY_RESOURCE");
  });

  it("retries a declined page on the fallback deployment", async () => {
    process.env.AZURE_CHAT_FALLBACK_DEPLOYMENT = "claude-opus-4-8";
    replies = [{ stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }, answer()];
    const r = await writePrompts({ book: makeBook(), log: () => {} });
    expect(r.failed).toBe(0);
    expect(calls.map((c) => c.body.model)).toEqual(["claude-opus-5-5-fast", "claude-opus-4-8"]);
  });

  it("reports a declined page as failed when there is no fallback, and leaves the page alone", async () => {
    const file = makeBook();
    replies = [{ stop_reason: "refusal", stop_details: { category: null }, content: [] }];
    const lines: string[] = [];
    const r = await writePrompts({ book: file, log: (l: string) => lines.push(l) });
    expect(r.failed).toBe(1);
    expect(lines.join("\n")).toContain("declined");
    expect(JSON.parse(readFileSync(file, "utf8")).pages[1].image.prompt).toBe("");
  });

  it("asks again once when the answer breaks the rules", async () => {
    replies = [answer({ prompt: "too short" }), answer()];
    const r = await writePrompts({ book: makeBook(), log: () => {} });
    expect(r.changed).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.messages.at(-1)).toMatchObject({
      role: "user",
      content: expect.stringContaining("too short"),
    });
  });

  it("does not call the model without a key", async () => {
    delete process.env.ANTHROPIC_FOUNDRY_API_KEY;
    const r = await writePrompts({ book: makeBook(), log: () => {} });
    expect(r.skippedReason).toBe("not configured");
    expect(calls).toHaveLength(0);
  });

  it("ignores the old AZURE_API_KEY name (only AZURE_IMAGE_API_KEY counts)", async () => {
    delete process.env.ANTHROPIC_FOUNDRY_API_KEY;
    const before = process.env.AZURE_API_KEY; // old name; AZURE_IMAGE_API_KEY is the one that counts
    process.env.AZURE_API_KEY = "old-name-key"; // old name; AZURE_IMAGE_API_KEY is the one that counts
    try {
      const r = await writePrompts({ book: makeBook(), log: () => {} });
      expect(r.skippedReason).toBe("not configured");
      expect(calls).toHaveLength(0);
    } finally {
      if (before === undefined) delete process.env.AZURE_API_KEY;
      else process.env.AZURE_API_KEY = before; // restore old name, not AZURE_IMAGE_API_KEY
    }
  });
});
