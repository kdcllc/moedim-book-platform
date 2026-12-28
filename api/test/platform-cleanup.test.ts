// Cross-task outcomes of the platform cleanup: Hanukkah is an ordinary book from setup through publish.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogRecord } from "../src/ports.js";
import { catalogEntry, cleanTempRoots, dec, enc, foundation, makeHarness, PNG, REPO } from "./helpers.js";

afterEach(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.com" };
const ENV = Object.fromEntries([["OWNER_EMAIL", OWNER.email]]);
const PROFILE = {
  setting: "the walled river town of Reedford in a made-up kingdom",
  clothing: "plain linen tunics with a rope belt",
  heroes: [] as string[],
  notes: ["Town guards wear grey cloaks."],
  mouse: { name: "reed mouse", look: "a little mouse in a straw hat" },
};

type Harness = ReturnType<typeof makeHarness>;
// biome-ignore lint/suspicious/noExplicitAny: a plain .mjs module has no types
type Mjs = Record<string, any>;

/** Puts a placeholder file in the pool for every picture and coloring page of the fixture, under book `id`. */
async function poolPictures(h: Harness, id: string) {
  for (const p of foundation.pages)
    for (const file of [p.image.file, p.coloring?.file])
      if (file) await h.stores.files.put("books", id, `pool/${file}`, PNG, "image/png");
}

/** Stores the fixture as the published version of `id` and lists it, not personalizable. */
async function storeBook(h: Harness, id: string) {
  const v = foundation.version;
  await h.stores.files.put("books", id, `v/${v}/book.json`, enc(JSON.stringify(foundation)), "application/json");
  await h.stores.catalog.create({
    ...catalogEntry(id),
    version: v,
    personalizable: false,
    bundle: { kind: "stored", bookUrl: `/api/books/${id}/book.json` },
  });
  await poolPictures(h, id);
}

/** from-published, then PUT setup with `extra`, then publish; returns the book.json readers get. */
async function republish(h: Harness, id: string, extra: Record<string, unknown>) {
  const at = `/api/admin/projects/${id}`;
  const made = await h.call("POST", `${at}/from-published`, OWNER);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const setup = await h.call("PUT", `${at}/setup`, {
    ...OWNER,
    json: {
      style: {
        imageStyle: foundation.imageStyle,
        coloringStyle: foundation.coloringStyle,
        promptRules: foundation.promptRules ?? [],
      },
      cast: made.json.cast.map((c: { id: string; description: string; main: boolean }) => ({
        id: c.id,
        description: c.description,
        main: c.main,
      })),
      glossary: made.json.glossary,
      ...extra,
    },
  });
  expect(setup.status, JSON.stringify(setup.json)).toBe(200);
  const out = await h.call("POST", `${at}/publish`, { ...OWNER, json: {} });
  expect(out.status, JSON.stringify(out.json)).toBe(200);
  const read = await h.call("GET", `/api/books/${id}/book.json`, { who: null });
  expect(read.status).toBe(200);
  return JSON.parse(typeof read.body === "string" ? read.body : dec(read.body as Uint8Array));
}

describe("publishing a book's own family profile and lampstand box", () => {
  it("a hanukkah project publishes both, and the family prompts are built from them", async () => {
    const h = makeHarness({ env: ENV });
    await poolPictures(h, "hanukkah");
    const book = await republish(h, "hanukkah", { family: PROFILE, checks: { lampstand: true } });
    expect(book.version).not.toBe(foundation.version);
    expect(book.family).toEqual(PROFILE);
    expect(book.checks).toEqual({ lampstand: true });

    // @ts-expect-error plain .mjs script, no type declarations
    const mod = (await import("../../scripts/family/profile.mjs")) as Mjs;
    const profile = mod.familyProfile(book, "hanukkah");
    expect(profile).toEqual({ ...PROFILE, lampstand: true });
    const scene = mod.renderPrompt(
      readFileSync(path.join(REPO, "prompts", "family", "page-scene.md"), "utf8"),
      profile,
    );
    expect(scene).toContain(PROFILE.setting);
    expect(scene).toContain("seven lamps on seven branches");
  });

  it("a second book without the box publishes without checks", async () => {
    const h = makeHarness({ env: ENV });
    await storeBook(h, "reedford");
    const book = await republish(h, "reedford", { family: PROFILE });
    expect(book.version).not.toBe(foundation.version);
    expect(book.family).toEqual(PROFILE);
    expect(book).not.toHaveProperty("checks");
  });
});

describe("personalizable on a stored version without a family profile", () => {
  it("succeeds for hanukkah and is 400 for another id with the same book", async () => {
    expect(foundation.family).toBeUndefined();
    const h = makeHarness({ env: ENV });
    await storeBook(h, "ruth");
    const tick = async (id: string) => {
      const { id: _id, updatedAt: _at, etag: _etag, ...rest } = (await h.stores.catalog.get(id)) as CatalogRecord;
      return h.call("PUT", `/api/admin/catalog/${id}`, { ...OWNER, json: { ...rest, personalizable: true } });
    };
    const hanukkah = await tick("hanukkah");
    expect(hanukkah.status, JSON.stringify(hanukkah.json)).toBe(200);
    expect(hanukkah.json.personalizable).toBe(true);
    const ruth = await tick("ruth");
    expect(ruth.status).toBe(400);
    expect(ruth.json.error).toMatch(/no family profile/);
    expect((await h.stores.catalog.get("ruth"))?.personalizable).toBe(false);
  });
});
