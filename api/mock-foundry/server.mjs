// Local stand-in for both Foundry endpoints the family-book pipeline calls, so a whole order runs with no key and no spend.
// Plain Node, no dependencies. Listens on MOCK_FOUNDRY_PORT (default 7199), 127.0.0.1 only.
//
//   POST /v1/messages                                        Claude (Anthropic Foundry SDK, baseURL = this server)
//   POST /openai/deployments/<deployment>/images/generations  image generation ("deployments" style)
//   POST /openai/deployments/<deployment>/images/edits        image edit ("deployments" style)
//   POST /openai/v1/images/generations                        image generation ("v1" style)
//   POST /openai/v1/images/edits                              image edit ("v1" style, what the sheets and pages use)
//
// Answers are made to satisfy each stage's schema (photo check, description, member plan, scene, quality check) and
// every image is a small valid PNG. One log line per call: route and status, never a body or a header.
import http from "node:http";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const HOST = "127.0.0.1";

// ---------------------------------------------------------------- PNG (no dependencies)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A w x h RGB PNG: a soft diagonal wash, so it compresses well and still looks like a picture. */
export function makePng(w, h, seed = 0) {
  const row = 1 + w * 3;
  const raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * row + 1 + x * 3;
      raw[o] = (200 + ((x + seed * 40) >> 3)) & 0xff;
      raw[o + 1] = (170 + (y >> 3)) & 0xff;
      raw[o + 2] = (120 + ((x + y) >> 4)) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- Claude answers

/** The schema's required list, wherever the stage put it (output_config.format.schema). */
const schemaOf = (body) => body?.output_config?.format?.schema ?? {};

function textOf(content) {
  if (typeof content === "string") return content;
  return (Array.isArray(content) ? content : [])
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/** The JSON object a stage puts at the head of its request text (plan and scene requests). */
function headJson(text) {
  const start = text.indexOf("{");
  if (start < 0) return null;
  for (let end = text.length; end > start; end = text.lastIndexOf("}", end - 1) + 1) {
    if (end <= start) break;
    try {
      return JSON.parse(text.slice(start, end));
    } catch {
      /* try a shorter head */
    }
  }
  return null;
}

const AGES = ["child-2-5", "child-6-9", "child-10-13", "teen", "adult", "older-adult"];

function ageFrom(text) {
  return AGES.find((a) => new RegExp(`\\b${a}\\b`).test(text)) ?? "adult";
}

/** A plan that satisfies checkPlan: every child on every page, adults taking turns up to each page's budget. */
function planAnswer(head) {
  const people = head?.people ?? [];
  const isKid = (p) => p.ageGroup?.startsWith("child-") || p.ageGroup === "teen";
  const kids = people.filter(isKid).map((p) => p.id);
  const adults = people.filter((p) => !isKid(p)).map((p) => p.id);
  let at = 0;
  const pages = (head?.pages ?? []).map((pg) => {
    const room = Math.max(0, Math.min(pg.memberBudget ?? people.length, people.length) - kids.length);
    const chosen = [...kids];
    for (let i = 0; i < room && adults.length; i++) chosen.push(adults[at++ % adults.length]);
    if (!chosen.length && adults.length) chosen.push(adults[at++ % adults.length]);
    return { number: pg.number, members: chosen };
  });
  return { pages };
}

function sceneAnswer(head) {
  const members = head?.membersToShow ?? [];
  const page = head?.page ?? {};
  // The book's own scene text for the page already passes the page's word rules (those words are allowed to stay).
  return {
    members,
    prompt: String(page.scene ?? "A warm family scene."),
    alt: `${page.title ?? "A page of the book"}, with the family.`,
  };
}

/** The JSON a stage's schema asks for; the stage is recognised by its required keys. */
export function claudeAnswer(body) {
  const schema = schemaOf(body);
  const required = schema.required ?? [];
  const msg = (body?.messages ?? [])[0]?.content;
  const text = textOf(msg);
  const has = (k) => required.includes(k);
  if (has("usable")) return { usable: true, problems: [], ageGroupGuess: ageFrom(text) };
  if (has("hair")) {
    return {
      description:
        "A friendly person with warm brown eyes and a kind smile, dark hair, wearing simple everyday clothes.",
      hair: "dark",
      eyes: "brown",
      skinTone: "medium",
      glasses: false,
      facialHair: "none",
      expression: "smiling",
      apparentAgeGroup: ageFrom(text),
    };
  }
  if (has("outline")) {
    const n = Number(/Pages: (\d+)/.exec(text)?.[1]) || 3;
    const outline = Array.from({ length: n }, (_, i) => ({
      title: `Chapter ${i + 1}`,
      summary: `What happens in part ${i + 1} of the story, told simply.`,
      references: ["Exodus 14"],
    }));
    return { outline };
  }
  if (has("text") && has("references")) {
    return {
      text: ["The people walked on together, step by step, and they were not afraid."],
      references: ["Exodus 14"],
      ...(has("questions") ? { questions: ["What did the people do?", "How did they feel?"] } : {}),
    };
  }
  if (has("imageStyle")) {
    return {
      imageStyle: "Soft watercolor pictures with warm light, gentle colors and kind, simple faces for children.",
      coloringStyle: "Clean black outlines on white with large simple shapes that children can color in easily.",
      promptRules: ["Show people only from a respectful distance."],
      cast: [
        { id: "guide", description: "A kind traveling guide with a warm smile and a long blue cloak.", main: true },
        {
          id: "family",
          description:
            "An ordinary Jewish family of that time, in long woven robes and head coverings, walking together.",
          main: false,
        },
        {
          id: "modern",
          description: "A Jewish family of today in everyday clothes, a mother, a father and two children.",
          main: false,
        },
      ],
      family: {
        setting: "a dusty valley by a calm sea in ancient times",
        clothing: "Long woven robes tied with cloth belts, sandals and simple head coverings.",
        heroes: ["guide"],
        notes: ["Travelers carry their bundles on their backs or on donkeys."],
        mouse: { name: "valley mouse", look: "A tiny brown mouse with round ears and a pale belly." },
      },
      glossary: [{ term: "sea", definition: "A very large body of salt water." }],
    };
  }
  if (has("prompt") && has("alt") && has("cast") && !has("members")) {
    const ids = [...text.matchAll(/^- ([a-z0-9-]+): /gm)].map((m) => m[1]);
    const page = Number(/Write the scene for page (\d+)/.exec(text)?.[1]);
    const lead = ids.filter((id) => id !== "family" && id !== "modern").slice(0, 1);
    // Bystanders on one page of the story (page 2), never forced on the cover.
    const family = ids.includes("family") && page === 2 ? ["family"] : [];
    return {
      alt: "People walking together by the water.",
      cast: [...lead, ...family],
      prompt:
        "A wide calm valley at sunrise. A small group of travelers walks together on a sandy path beside still blue water, carrying bundles and helping one another. Soft golden light falls over the hills behind them, and a few birds fly overhead.",
    };
  }
  if (has("writing") && has("peopleCount")) {
    return { peopleCount: 3, writing: false, lampstand: { present: false, branches: 0 }, problems: [] };
  }
  if (has("peopleCount")) {
    const ids = Object.keys(schema.properties?.likeness?.properties ?? {});
    return {
      pass: true,
      peopleCount: ids.length,
      likeness: Object.fromEntries(ids.map((id) => [id, 5])),
      problems: [],
      mouseSpot: "near the bottom left corner",
      lampstand: { present: true, branches: 7 },
    };
  }
  if (has("present") && has("branches")) return { present: true, branches: 7 };
  if (has("alt") && has("members")) return sceneAnswer(headJson(text));
  if (has("pages")) return planAnswer(headJson(text));
  return {};
}

function claudeResponse(body) {
  const answer = JSON.stringify(claudeAnswer(body));
  const inputChars = JSON.stringify(body?.messages ?? []).length + String(body?.system ?? "").length;
  return {
    id: `msg_mock_${Date.now().toString(36)}`,
    type: "message",
    role: "assistant",
    model: body?.model ?? "mock",
    content: [{ type: "text", text: answer }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(100, Math.ceil(inputChars / 4)),
      output_tokens: Math.max(20, Math.ceil(answer.length / 4)),
    },
  };
}

// ---------------------------------------------------------------- image answers

/** "size" from a JSON body or a multipart form; the picture is a quarter-size copy of it (min 64). */
function imageSize(raw, contentType) {
  let size = "1024x1536";
  if (/json/i.test(contentType)) {
    try {
      size = JSON.parse(raw.toString("utf8")).size ?? size;
    } catch {
      /* default */
    }
  } else {
    const m = raw.toString("latin1").match(/name="size"\r\n\r\n(\d+x\d+)/);
    if (m) size = m[1];
  }
  const [w, h] = /^\d+x\d+$/.test(size) ? size.split("x").map(Number) : [1024, 1536];
  return [Math.max(64, w >> 2), Math.max(64, h >> 2)];
}

let imageCount = 0;

// ---------------------------------------------------------------- server

const IMAGE_ROUTE = /^\/openai\/(?:deployments\/[^/]+|v1)\/images\/(generations|edits)$/;

export function createMockServer({ log = (line) => console.log(line) } = {}) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const route = (req.url ?? "").split("?")[0];
      const send = (status, obj) => {
        const payload = JSON.stringify(obj);
        res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
        res.end(payload);
        log(`${req.method} ${route} ${status}`);
      };
      if (req.method !== "POST") return send(405, { error: { message: "POST only" } });
      if (route === "/v1/messages") {
        let body;
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {
          return send(400, { type: "error", error: { type: "invalid_request_error", message: "bad JSON" } });
        }
        return send(200, claudeResponse(body));
      }
      const m = IMAGE_ROUTE.exec(route);
      if (m) {
        const [w, h] = imageSize(raw, String(req.headers["content-type"] ?? ""));
        const png = makePng(w, h, imageCount++ % 6);
        return send(200, { created: Math.floor(Date.now() / 1000), data: [{ b64_json: png.toString("base64") }] });
      }
      return send(404, { error: { message: "unknown route" } });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.MOCK_FOUNDRY_PORT) || 7199;
  createMockServer().listen(port, HOST, () => console.log(`mock Foundry listening on http://${HOST}:${port}`));
}
