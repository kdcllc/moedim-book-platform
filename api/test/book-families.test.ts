// The "families may order a personalized version" tick (PUT /api/admin/catalog/{id}): a stored book that is not
// ready for families is refused with the reason, a risky word in the profile names its field, hanukkah without a profile counts as having one.
import { afterEach, describe, expect, it } from "vitest";
import { familyReadiness, riskyFamilyField } from "../src/core/catalog.js";
import { catalogEntry, cleanTempRoots, enc, makeHarness } from "./helpers.js";

afterEach(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.com" };
const ENV = Object.fromEntries([["OWNER_EMAIL", OWNER.email]]);
const PROFILE = {
  setting: "the royal city of Shushan in ancient Persia, about 475 BC",
  clothing: "Long woven robes tied with a cloth belt.",
  heroes: ["esther"],
  notes: ["Soldiers wear leather and bronze."],
  mouse: { name: "Persian mouse", look: "A small grey mouse." },
};

const pageOf = (n: number, cast: string[]) => ({
  number: n,
  title: `Page ${n}`,
  text: [`Words ${n}`],
  image: { file: `images/p0${n}.jpg`, cast },
});

function setup() {
  const h = makeHarness({ env: ENV, seedBaseBook: true });
  /** Stores a version of book `id` and returns the PUT body that ticks it. */
  async function store(id: string, over: Record<string, unknown>) {
    const book = { title: "Purim", version: "1.0.0", pages: [pageOf(0, []), pageOf(1, ["family"])], ...over };
    await h.stores.files.put("books", id, "v/1.0.0/book.json", enc(JSON.stringify(book)), "application/json");
    const { id: _id, updatedAt: _at, ...rest } = catalogEntry(id);
    void _id;
    void _at;
    return {
      ...rest,
      version: "1.0.0",
      personalizable: true,
      bundle: { kind: "stored", bookUrl: `/api/books/${id}/book.json` },
    };
  }
  const put = (id: string, json: unknown) =>
    h.call("PUT", `/api/admin/catalog/${id}`, { who: OWNER.who, email: OWNER.email, json });
  return { h, store, put };
}

describe("ticking personalizable on a stored book", () => {
  it("is allowed when the book has a profile and a page that shows the family", async () => {
    const { store, put } = setup();
    const r = await put("purim", await store("purim", { family: PROFILE }));
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.personalizable).toBe(true);
  });

  it("is refused with the reason when there is no profile", async () => {
    const { h, store, put } = setup();
    const r = await put("purim", await store("purim", {}));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/not ready for families.*no family profile/);
    expect(await h.stores.catalog.get("purim")).toBeNull();
  });

  it("is refused when no page names the family or modern cast id", async () => {
    const { store, put } = setup();
    const r = await put("purim", await store("purim", { family: PROFILE, pages: [pageOf(1, ["esther"])] }));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/no page shows a family/);
  });

  it("is refused when a profile field holds a risky word, naming the field", async () => {
    const { store, put } = setup();
    const r = await put(
      "purim",
      await store("purim", { family: { ...PROFILE, notes: ["Fine.", "Soldiers attack at night."] } }),
    );
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/family\.notes\[1\]/);
  });

  it("does not stop turning it off, or a book with no stored version, or hanukkah", async () => {
    const { h, store, put } = setup();
    const body = await store("purim", { family: PROFILE });
    expect((await put("purim", body)).status).toBe(200);
    // a later book.json that is not ready: unticking is still fine
    await h.stores.files.put(
      "books",
      "purim",
      "v/1.0.0/book.json",
      enc(JSON.stringify({ pages: [] })),
      "application/json",
    );
    expect((await put("purim", { ...body, personalizable: false })).status).toBe(200);
    // no stored version file: nothing to check
    const { id: _id, updatedAt: _at, ...rest } = catalogEntry("nofile");
    void _id;
    void _at;
    expect(
      (
        await put("nofile", {
          ...rest,
          personalizable: true,
          bundle: { kind: "stored", bookUrl: "/api/books/nofile/book.json" },
        })
      ).status,
    ).toBe(200);
    // hanukkah keeps its tick without a profile
    const hk = await store("hanukkah", { pages: [pageOf(1, ["family"])] });
    expect((await put("hanukkah", hk)).status).toBe(200);
  });
});

describe("the legacy rule for a stored hanukkah version", () => {
  it("ticks a version without a profile, still needs a family page, and no other book gets it", async () => {
    const { store, put } = setup();
    expect((await put("hanukkah", await store("hanukkah", {}))).status).toBe(200);
    const noPage = await put("hanukkah", await store("hanukkah", { pages: [pageOf(1, [])] }));
    expect(noPage.status).toBe(400);
    expect(noPage.json.error).toMatch(/no page shows a family/);
    const other = await put("purim", await store("purim", {}));
    expect(other.status).toBe(400);
    expect(other.json.error).toMatch(/no family profile/);
  });
});

describe("the readiness rules", () => {
  it("name the pages and the reasons", () => {
    expect(
      familyReadiness(PROFILE, [
        { number: 3, cast: ["modern"] },
        { number: 4, cast: [] },
      ]),
    ).toEqual({
      ready: true,
      pages: [3],
      reason: null,
    });
    const both = familyReadiness(null, [{ number: 1, cast: [] }]);
    expect(both.ready).toBe(false);
    expect(both.reason).toMatch(/no family profile; no page shows a family/);
  });

  it("finds the first risky field", () => {
    expect(riskyFamilyField(PROFILE)).toBeNull();
    expect(riskyFamilyField({ ...PROFILE, setting: "a dead city" })).toBe("family.setting");
    expect(riskyFamilyField({ ...PROFILE, mouse: { name: "ok", look: "Stabbed" } })).toBe("family.mouse.look");
  });
});
