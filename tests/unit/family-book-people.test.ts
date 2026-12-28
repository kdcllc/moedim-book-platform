import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../scripts/book-utils.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadDotEnv: () => {},
}));

// @ts-expect-error plain .mjs script, no type declarations
const mod = (await import("../../scripts/family/book-people.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const { createLedger, SpendCapError } = (await import("../../scripts/family/lib.mjs")) as Record<string, any>;
const { checkPhotos, describePeople, chooseMode } = mod;
// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<string, any>;
const makeSheets = (args: Record<string, any>) => mod.makeSheets({ profile: LEGACY_HANUKKAH_PROFILE, ...args });

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_C = "claude-key-123456";
const KEY_I = "image-key-123456";
const PHOTO_MARK = "PHOTO-BYTES-MARKER";
const res = (status: number, body: unknown) => ({
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const REFUSED = '{"error":{"code":"content_policy_violation","message":"rejected by the safety system"}}';
const BOOK = { imageStyle: "WATERCOLOR-STYLE-X" };

let dir: string;
let paths: any;
let logs: string[];
let claudeCalls: any[];
let fetchCalls: { url: string; body: any }[];

const config = (extra: Record<string, unknown> = {}) => ({
  claude: { apiKey: KEY_C, resource: "r", deployment: "claude-test" },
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

const family = {
  consent: true,
  people: [
    { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult" },
    { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
  ],
};

function makePhotos() {
  const photos: Record<string, string[]> = {};
  for (const id of ["ima", "ava"]) {
    const f = join(dir, "photos", id, "one.jpg");
    mkdirSync(join(dir, "photos", id), { recursive: true });
    writeFileSync(f, Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`${PHOTO_MARK}-${id}`)]));
    photos[id] = [f];
  }
  return photos;
}

// Claude mock: answers by system prompt (photo check vs appearance).
function makeClient(opts: { descriptions?: string[]; usable?: boolean } = {}) {
  const descs = [...(opts.descriptions ?? ["A warm woman with dark curly hair and brown eyes."])];
  return {
    apiKey: KEY_C,
    messages: {
      create: async (req: any) => {
        claudeCalls.push(req);
        const isCheck = /check one picture/i.test(String(req.system));
        const payload = isCheck
          ? { usable: opts.usable ?? true, problems: opts.usable === false ? ["blurry"] : [], ageGroupGuess: "adult" }
          : {
              description: descs.length > 1 ? descs.shift() : descs[0],
              hair: "dark",
              eyes: "brown",
              skinTone: "olive",
              glasses: false,
              facialHair: "none",
              expression: "warm smile",
              apparentAgeGroup: "adult",
            };
        return {
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify(payload) }],
          usage: { input_tokens: 100, output_tokens: 50 },
        };
      },
    },
  };
}

function makeFetch(responses: any[] = []) {
  const queue = [...responses];
  return async (url: string, init: any) => {
    fetchCalls.push({ url, body: init.body });
    return queue.length > 1 ? queue.shift() : (queue[0] ?? res(200, { data: [{ b64_json: PNG_B64 }] }));
  };
}

function deps(extra: Record<string, unknown> = {}) {
  return {
    config: config(),
    client: makeClient(),
    fetchImpl: makeFetch(),
    ledger: createLedger({ dir: join(dir, "ledger"), capUsd: 100 }),
    pacer: { wait: async () => {} },
    sleep: async () => {},
    log: (m: string) => logs.push(m),
    ...extra,
  };
}

const checksFor = (photos: Record<string, string[]>, usable: Record<string, boolean> = {}) =>
  Object.fromEntries(
    Object.entries(photos).map(([id, files]) => [
      id,
      files.map((file) => ({ file, usable: usable[id] ?? true, problems: [], ageGroupGuess: "adult" })),
    ]),
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "book-people-"));
  const workDir = join(dir, "work");
  paths = { workDir, descriptionsFile: join(workDir, "descriptions.json"), sheetsDir: join(workDir, "sheets") };
  logs = [];
  claudeCalls = [];
  fetchCalls = [];
});

describe("chooseMode", () => {
  it("is reference only with a usable photo and no described override", () => {
    const usable = [{ file: "a", usable: true }];
    const none = [{ file: "a", usable: false }];
    expect(chooseMode({ id: "x" }, usable)).toBe("reference");
    expect(chooseMode({ id: "x", mode: "reference" }, usable)).toBe("reference");
    expect(chooseMode({ id: "x", mode: "described" }, usable)).toBe("described");
    expect(chooseMode({ id: "x" }, none)).toBe("described");
    expect(chooseMode({ id: "x" }, [])).toBe("described");
  });
});

describe("checkPhotos", () => {
  it("sends each photo with its own media type, logs step A with the person, and reuses entries", async () => {
    const photos = makePhotos();
    const d = deps();
    const out = await checkPhotos({ family, photos, paths, deps: d });
    expect(out.ima[0]).toMatchObject({ file: photos.ima![0], usable: true, ageGroupGuess: "adult" });
    expect(claudeCalls).toHaveLength(2);
    expect(claudeCalls[0].messages[0].content[0].source.media_type).toBe("image/jpeg");
    const lines = readFileSync(join(dir, "ledger", "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.step, l.person])).toEqual([
      ["A", "ima"],
      ["A", "ava"],
    ]);
    expect(existsSync(join(paths.workDir, "photo-checks.json"))).toBe(true);

    await checkPhotos({ family, photos, paths, deps: d });
    expect(claudeCalls).toHaveLength(2); // reused
    await checkPhotos({ family, photos, paths, deps: d, redo: true });
    expect(claudeCalls).toHaveLength(4); // redo asks again
  });

  it("reports a person with no usable photo and continues", async () => {
    const photos = makePhotos();
    const out = await checkPhotos({ family, photos, paths, deps: deps({ client: makeClient({ usable: false }) }) });
    expect(out.ima[0].usable).toBe(false);
    expect(logs.some((l) => l.includes("ima") && /no usable photo/.test(l))).toBe(true);
  });

  it("throws naming the id, before any call, when a person has no photo at all", async () => {
    const photos = { ...makePhotos(), ava: [] };
    await expect(checkPhotos({ family, photos, paths, deps: deps() })).rejects.toThrow(/ava/);
    expect(claudeCalls).toHaveLength(0);
  });

  it("stops with the spend cap error", async () => {
    const photos = makePhotos();
    const ledger = createLedger({ dir: join(dir, "ledger"), capUsd: 0.0001 });
    await expect(checkPhotos({ family, photos, paths, deps: deps({ ledger }) })).rejects.toBeInstanceOf(SpendCapError);
    expect(claudeCalls).toHaveLength(0);
  });
});

describe("pacing", () => {
  it("waits on the pacer once per Claude call in steps A and B", async () => {
    const photos = makePhotos();
    let waits = 0;
    const d = deps({
      pacer: {
        wait: async () => {
          waits++;
        },
      },
    });
    await checkPhotos({ family, photos, paths, deps: d });
    expect(waits).toBe(claudeCalls.length);
    expect(waits).toBe(2);
    await describePeople({ family, photos, checks: checksFor(photos), paths, deps: d });
    expect(waits).toBe(claudeCalls.length);
    expect(waits).toBe(4);
  });
  it("step B asks with role and age group, not the name", async () => {
    const photos = makePhotos();
    await describePeople({
      family: { people: [family.people[0]] },
      photos,
      checks: checksFor(photos),
      paths,
      deps: deps(),
    });
    const text = claudeCalls[0].messages[0].content.at(-1).text;
    expect(text).not.toContain("Miriam");
    expect(text).toContain("ima");
  });
});

describe("describePeople", () => {
  it("keeps an edited description on a re-run without redo, and replaces it with redo", async () => {
    const photos = makePhotos();
    const checks = checksFor(photos);
    const d = deps();
    const first = await describePeople({ family, photos, checks, paths, deps: d });
    expect(first.ima).toMatch(/dark curly hair/);
    const saved = JSON.parse(readFileSync(paths.descriptionsFile, "utf8"));
    expect(saved.ima).toEqual({ description: first.ima, edited: false });

    saved.ima = { description: "Tall, with a gray braid and green eyes.", edited: true };
    writeFileSync(paths.descriptionsFile, JSON.stringify(saved));
    const n = claudeCalls.length;
    const again = await describePeople({ family, photos, checks, paths, deps: d });
    expect(again.ima).toBe("Tall, with a gray braid and green eyes.");
    expect(claudeCalls).toHaveLength(n); // no call at all

    const redone = await describePeople({ family, photos, checks, paths, deps: d, redo: true });
    expect(redone.ima).toMatch(/dark curly hair/);
  });

  it("re-asks once with the problem named when the description has a risky word, then throws naming the id", async () => {
    const photos = makePhotos();
    const checks = checksFor(photos);
    const good = deps({
      client: makeClient({ descriptions: ["She looks like she could attack a hill.", "A calm woman with dark hair."] }),
    });
    const out = await describePeople({ family: { people: [family.people[0]] }, photos, checks, paths, deps: good });
    expect(out.ima).toBe("A calm woman with dark hair.");
    expect(claudeCalls).toHaveLength(2);
    const retry = claudeCalls[1].messages[0].content.at(-1).text;
    expect(retry).toMatch(/risky words: attack/);

    claudeCalls = [];
    const bad = deps({ client: makeClient({ descriptions: ["He will attack."] }) });
    await expect(
      describePeople({ family: { people: [family.people[1]] }, photos, checks, paths, deps: bad }),
    ).rejects.toThrow(/ava/);
    expect(claudeCalls).toHaveLength(2);
  });
});

describe("makeSheets", () => {
  const sheetArgs = (photos: Record<string, string[]>, extra: Record<string, unknown> = {}) => ({
    family: { people: [family.people[0]] },
    photos,
    checks: checksFor(photos),
    descriptions: { ima: "A warm woman with dark hair." },
    book: BOOK,
    paths,
    ...extra,
  });

  it("draws a REFERENCE sheet with the edits endpoint and the photo, and records the inputs", async () => {
    const photos = makePhotos();
    const out = await makeSheets({ ...sheetArgs(photos), deps: deps() });
    expect(out.ima).toEqual({ file: join(paths.sheetsDir, "ima.png"), mode: "reference" });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toBe("https://img.example.test/openai/v1/images/edits");
    const form = fetchCalls[0]!.body as FormData;
    expect(String(form.get("prompt"))).toMatch(/WATERCOLOR-STYLE-X/);
    expect(form.has("input_fidelity")).toBe(false);
    const meta = JSON.parse(readFileSync(join(paths.sheetsDir, "ima.json"), "utf8"));
    expect(meta).toMatchObject({ mode: "reference", requestedMode: "reference" });
    expect(meta.sheetSha).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.photoShas).toHaveLength(1);
  });

  it("falls back to ONE text-only generation when the reference edit is refused, and never re-sends it", async () => {
    const photos = makePhotos();
    const fetchImpl = async (url: string, init: any) => {
      fetchCalls.push({ url, body: init.body });
      return url.endsWith("/edits") ? res(400, REFUSED) : res(200, { data: [{ b64_json: PNG_B64 }] });
    };
    const out = await makeSheets({ ...sheetArgs(photos), deps: deps({ fetchImpl }) });
    expect(fetchCalls.filter((c) => c.url.endsWith("/edits"))).toHaveLength(1);
    expect(fetchCalls.filter((c) => c.url.includes("/generations"))).toHaveLength(1);
    expect(out.ima).toMatchObject({ mode: "described", fallback: "refused" });
    expect(existsSync(join(paths.sheetsDir, "ima.png"))).toBe(true);

    // a re-run reuses the fallback sheet: the refused edit is not tried again
    await makeSheets({ ...sheetArgs(photos), deps: deps({ fetchImpl }) });
    expect(fetchCalls).toHaveLength(2);
  });

  it("does not re-send a refused edit when the fallback sheet is redrawn (deleted png or redo)", async () => {
    const photos = makePhotos();
    const fetchImpl = async (url: string, init: any) => {
      fetchCalls.push({ url, body: init.body });
      return url.endsWith("/edits") ? res(400, REFUSED) : res(200, { data: [{ b64_json: PNG_B64 }] });
    };
    await makeSheets({ ...sheetArgs(photos), deps: deps({ fetchImpl }) });
    (await import("node:fs")).rmSync(join(paths.sheetsDir, "ima.png"));
    const again = await makeSheets({ ...sheetArgs(photos), deps: deps({ fetchImpl }) });
    expect(again.ima).toMatchObject({ mode: "described", fallback: "refused" });
    const redone = await makeSheets({ ...sheetArgs(photos), deps: deps({ fetchImpl }), redo: ["ima"] });
    expect(redone.ima).toMatchObject({ mode: "described", fallback: "refused" });
    expect(fetchCalls.filter((c) => c.url.endsWith("/edits"))).toHaveLength(1);
    expect(fetchCalls.filter((c) => c.url.includes("/generations"))).toHaveLength(3);
  });

  it("names the person when a hand-edited description has a risky word", async () => {
    const photos = makePhotos();
    await expect(
      makeSheets({ ...sheetArgs(photos, { descriptions: { ima: "She will attack." } }), deps: deps() }),
    ).rejects.toThrow(/ima.*attack/);
    expect(fetchCalls).toHaveLength(0);
  });

  it("DESCRIBED mode sends no photo bytes to the image endpoint", async () => {
    const photos = makePhotos();
    const args = {
      ...sheetArgs(photos),
      family: { people: [family.people[1]] },
      descriptions: { ava: "A girl with a bright smile." },
    };
    const out = await makeSheets({ ...args, deps: deps() });
    expect(out.ava.mode).toBe("described");
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toContain("/images/generations");
    expect(typeof fetchCalls[0]!.body).toBe("string");
    const body = String(fetchCalls[0]?.body);
    expect(body).not.toContain(PHOTO_MARK);
    expect(body).not.toContain(readFileSync(photos.ava![0]!).toString("base64").slice(0, 40));
    expect(body).toContain("A girl with a bright smile.");
  });

  it("reuses a sheet until its description changes, the sheet is deleted, or redo is given", async () => {
    const photos = makePhotos();
    const d = deps();
    await makeSheets({ ...sheetArgs(photos), deps: d });
    await makeSheets({ ...sheetArgs(photos), deps: d });
    expect(fetchCalls).toHaveLength(1);
    await makeSheets({ ...sheetArgs(photos, { descriptions: { ima: "Now with a gray braid." } }), deps: d });
    expect(fetchCalls).toHaveLength(2);
    await makeSheets({
      ...sheetArgs(photos, { descriptions: { ima: "Now with a gray braid." } }),
      deps: d,
      redo: ["ima"],
    });
    expect(fetchCalls).toHaveLength(3);
    writeFileSync(join(paths.sheetsDir, "ima.png"), "x");
    // present file, same inputs: kept; a deleted file is redrawn
    await makeSheets({ ...sheetArgs(photos, { descriptions: { ima: "Now with a gray braid." } }), deps: d });
    expect(fetchCalls).toHaveLength(3);
    (await import("node:fs")).rmSync(join(paths.sheetsDir, "ima.png"));
    await makeSheets({ ...sheetArgs(photos, { descriptions: { ima: "Now with a gray braid." } }), deps: d });
    expect(fetchCalls).toHaveLength(4);
  });

  it("stops with the spend cap error before an image call", async () => {
    const photos = makePhotos();
    const ledger = createLedger({ dir: join(dir, "ledger"), capUsd: 0.001 });
    await expect(makeSheets({ ...sheetArgs(photos), deps: deps({ ledger }) })).rejects.toBeInstanceOf(SpendCapError);
    expect(fetchCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- resume never re-sends a refused request

const claudeRefusal = {
  stop_reason: "refusal",
  stop_details: { category: "test" },
  content: [],
  usage: { input_tokens: 100, output_tokens: 0 },
};
/** A client that refuses requests whose system prompt matches `re`, and answers the others like makeClient. */
function refusingClient(re: RegExp) {
  const inner = makeClient();
  return {
    apiKey: KEY_C,
    messages: {
      create: async (req: any) => {
        if (re.test(String(req.system))) {
          claudeCalls.push(req);
          return claudeRefusal;
        }
        return inner.messages.create(req);
      },
    },
  };
}
/** A ledger that stops (spend cap) at the (n+1)th reservation, counting from creation. */
function capAfter(n: number) {
  const real = createLedger({ dir: join(dir, "ledger"), capUsd: 100 });
  let count = 0;
  return {
    ...real,
    reserve: (x: number) => {
      if (++count > n) throw new SpendCapError("spend cap reached (test)");
      return real.reserve(x);
    },
  };
}

describe("resume never re-sends a refused request (steps A, B, C)", () => {
  it("(a) a declined photo check is sent once even when its photo-checks entry is dropped (as --redo photos does)", async () => {
    const photos = makePhotos();
    const one = { people: [family.people[0]] };
    const d = deps({ client: refusingClient(/check one picture/i) });
    await expect(checkPhotos({ family: one, photos, paths, deps: d })).rejects.toThrow(/declin/i);
    expect(claudeCalls).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(paths.workDir, "refusals.json"), "utf8")).requests).toBeTruthy();
    writeFileSync(join(paths.workDir, "photo-checks.json"), "{}");
    const out = await checkPhotos({ family: one, photos, paths, deps: d });
    expect(claudeCalls).toHaveLength(1);
    expect(out.ima[0]).toMatchObject({ usable: false, problems: ["declined"] });
    writeFileSync(join(paths.workDir, "photo-checks.json"), "{}");
    await checkPhotos({ family: one, photos, paths, deps: d, redo: true });
    expect(claudeCalls).toHaveLength(1);
    // a changed photo is a different request and is sent
    writeFileSync(photos.ima![0]!, "different photo bytes");
    writeFileSync(join(paths.workDir, "photo-checks.json"), "{}");
    await expect(checkPhotos({ family: one, photos, paths, deps: d })).rejects.toThrow(/declin/i);
    expect(claudeCalls).toHaveLength(2);
  });

  it("(b) a declined appearance request is sent once; both errors name the person", async () => {
    const photos = makePhotos();
    const one = { people: [family.people[0]] };
    const d = deps({ client: refusingClient(/appearance|describe/i) });
    const run = () => describePeople({ family: one, photos, checks: checksFor(photos), paths, deps: d });
    await expect(run()).rejects.toThrow(/ima.*declin/);
    expect(claudeCalls).toHaveLength(1);
    await expect(run()).rejects.toThrow(/ima.*change the person's photos, role or age group/);
    await expect(
      describePeople({ family: one, photos, checks: checksFor(photos), paths, deps: d, redo: true }),
    ).rejects.toThrow(/ima/);
    expect(claudeCalls).toHaveLength(1);
    expect(existsSync(paths.descriptionsFile)).toBe(false);
    // a different age group is a different request
    await expect(
      describePeople({
        family: { people: [{ ...one.people[0], ageGroup: "teen" }] },
        photos,
        checks: checksFor(photos),
        paths,
        deps: d,
      }),
    ).rejects.toThrow(/ima/);
    expect(claudeCalls).toHaveLength(2);
  });

  const sheetArgs2 = (photos: Record<string, string[]>, id: "ima" | "ava") => ({
    family: { people: [family.people.find((p) => p.id === id)] },
    photos,
    checks: checksFor(photos),
    descriptions: { [id]: "A warm person with dark hair." },
    book: BOOK,
    paths,
  });
  const allRefused = (url: string, init: any) => {
    fetchCalls.push({ url, body: init.body });
    return Promise.resolve(res(400, REFUSED));
  };

  it("(c) a refused reference edit and a refused text-only fallback are recorded: two image calls over two runs", async () => {
    const photos = makePhotos();
    const d = deps({ fetchImpl: allRefused });
    await expect(makeSheets({ ...sheetArgs2(photos, "ima"), deps: d })).rejects.toThrow(/ima/);
    expect(fetchCalls).toHaveLength(2);
    const meta = JSON.parse(readFileSync(join(paths.sheetsDir, "ima.json"), "utf8"));
    expect(meta).toMatchObject({ requestedMode: "reference", fallback: "refused" });
    await expect(makeSheets({ ...sheetArgs2(photos, "ima"), deps: d })).rejects.toThrow(/ima.*not sent again/);
    await expect(makeSheets({ ...sheetArgs2(photos, "ima"), deps: d, redo: ["ima"] })).rejects.toThrow(/ima/);
    expect(fetchCalls).toHaveLength(2);
  });

  it("(c) a refused reference edit is recorded before the fallback even when the fallback fails otherwise", async () => {
    const photos = makePhotos();
    const fetchImpl = async (url: string, init: any) => {
      fetchCalls.push({ url, body: init.body });
      return url.endsWith("/edits") ? res(400, REFUSED) : res(500, "boom");
    };
    await expect(makeSheets({ ...sheetArgs2(photos, "ima"), deps: deps({ fetchImpl }) })).rejects.toThrow(/ima/);
    expect(JSON.parse(readFileSync(join(paths.sheetsDir, "ima.json"), "utf8"))).toMatchObject({ fallback: "refused" });
    await expect(makeSheets({ ...sheetArgs2(photos, "ima"), deps: deps({ fetchImpl }) })).rejects.toThrow(/ima/);
    expect(fetchCalls.filter((c) => c.url.endsWith("/edits"))).toHaveLength(1);
  });

  it("(c2) a described-mode person whose generation is refused: one image call over two runs", async () => {
    const photos = makePhotos();
    const d = deps({ fetchImpl: allRefused });
    await expect(makeSheets({ ...sheetArgs2(photos, "ava"), deps: d })).rejects.toThrow(/ava/);
    expect(fetchCalls).toHaveLength(1);
    await expect(makeSheets({ ...sheetArgs2(photos, "ava"), deps: d })).rejects.toThrow(/ava.*not sent again/);
    expect(fetchCalls).toHaveLength(1);
    // a new description is a new request
    await expect(
      makeSheets({ ...sheetArgs2(photos, "ava"), descriptions: { ava: "A new description." }, deps: d }),
    ).rejects.toThrow(/ava/);
    expect(fetchCalls).toHaveLength(2);
  });

  it("(c3) a refused text-only prompt stays recorded when a later run's reference edit is refused: one generation in total", async () => {
    const photos = makePhotos();
    const d = deps({ fetchImpl: allRefused });
    const ava = family.people[1]!;
    const args = (person: any) => ({ ...sheetArgs2(photos, "ava"), family: { people: [person] } });
    await expect(makeSheets({ ...args(ava), deps: d })).rejects.toThrow(/ava/); // described mode, refused
    const { mode: _mode, ...reference } = ava;
    await expect(makeSheets({ ...args(reference), deps: d })).rejects.toThrow(/ava/); // reference edit refused, text-only not re-sent
    await expect(makeSheets({ ...args(reference), deps: d })).rejects.toThrow(/ava.*not sent again/); // unchanged inputs
    expect(fetchCalls.filter((c) => c.url.includes("/generations"))).toHaveLength(1);
    expect(fetchCalls.filter((c) => c.url.endsWith("/edits"))).toHaveLength(1);
  });

  it("(c4) a refused described prompt stays recorded after a later reference success: one generation in total", async () => {
    const photos = makePhotos();
    // the reference edit succeeds; the text-only generation is refused
    const fetchImpl = async (url: string, init: any) => {
      fetchCalls.push({ url, body: init.body });
      return url.endsWith("/edits") ? res(200, { data: [{ b64_json: PNG_B64 }] }) : res(400, REFUSED);
    };
    const d = deps({ fetchImpl });
    const ava = family.people[1]!;
    const args = (person: any) => ({ ...sheetArgs2(photos, "ava"), family: { people: [person] } });
    await expect(makeSheets({ ...args(ava), deps: d })).rejects.toThrow(/ava/); // run 1: described mode, refused
    const { mode: _mode, ...reference } = ava;
    await makeSheets({ ...args(reference), deps: d }); // run 2: reference edit succeeds
    await expect(makeSheets({ ...args(ava), deps: d })).rejects.toThrow(/ava.*not sent again/); // run 3: described again, same description
    expect(fetchCalls.filter((c) => c.url.includes("/generations"))).toHaveLength(1);
  });

  it("(e) a cap stop between two photos of one person keeps the first check; the resume checks only the second", async () => {
    const photos = makePhotos();
    const second = join(dir, "photos", "ima", "two.jpg");
    writeFileSync(second, Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("SECOND-PHOTO")]));
    const two = { ima: [photos.ima![0]!, second] };
    const one = { people: [family.people[0]] };
    await expect(
      checkPhotos({ family: one, photos: two, paths, deps: deps({ ledger: capAfter(1) }) }),
    ).rejects.toBeInstanceOf(SpendCapError);
    expect(claudeCalls).toHaveLength(1);
    const saved = JSON.parse(readFileSync(join(paths.workDir, "photo-checks.json"), "utf8"));
    expect(saved.ima.map((e: any) => e.file)).toEqual([photos.ima![0]]);
    const out = await checkPhotos({ family: one, photos: two, paths, deps: deps() });
    expect(claudeCalls).toHaveLength(2);
    expect(out.ima).toHaveLength(2);
  });
});
