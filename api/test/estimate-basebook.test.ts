// The hosted estimate prices the order's own base book: its family profile decides the heroes, so the member budgets.
import { afterAll, describe, expect, it } from "vitest";
import { estimateRun } from "../../scripts/family/book.mjs";
import { cleanTempRoots, enc, FOUNDATION_VERSION, makeHarness, seedOrder } from "./helpers.js";

afterAll(cleanTempRoots);

const PROFILE = {
  setting: "the walled river town of Reedford in a made-up kingdom",
  clothing: "plain linen tunics and straw hats",
  heroes: ["reeve", "miller"],
  notes: [],
  mouse: { name: "reed mouse", look: "a little mouse in a straw hat" },
};
const book = (withProfile: boolean) => ({
  title: "The Story of Reedford",
  version: "1.0.0",
  language: "en",
  imageStyle: "Soft watercolor.",
  coloringStyle: "Clean outlines.",
  cast: { reeve: "The reeve.", miller: "The miller.", family: "A family." },
  ...(withProfile ? { family: PROFILE } : {}),
  pages: [
    {
      number: 0,
      title: "Cover",
      text: [],
      image: {
        file: "images/p00.jpg",
        alt: "a",
        prompt: "The reeve and the miller greet the family.",
        cast: ["reeve", "miller", "family"],
      },
    },
  ],
});
// five people: two adults and three children
const PEOPLE = [
  { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult", mode: "described" },
  { id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "described" },
  { id: "k1", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
  { id: "k2", name: "Noa", role: "child", ageGroup: "child-6-9", mode: "described" },
  { id: "k3", name: "Eli", role: "child", ageGroup: "child-2-5", mode: "described" },
];

async function orderOn(h: ReturnType<typeof makeHarness>, id: string, baseBook: string, withProfile: boolean) {
  await h.stores.files.put(
    "books",
    baseBook,
    "v/1.0.0/book.json",
    enc(JSON.stringify(book(withProfile))),
    "application/json",
  );
  await seedOrder(h.stores, { id, baseBook, baseBookVersion: "1.0.0", family: { people: PEOPLE } });
}
const MODEL = "claude-opus-5-5-fast";
const price = (b: unknown, baseBook: string) =>
  estimateRun({ family: { people: PEOPLE }, photos: {}, foundation: b, quality: "high", model: MODEL, baseBook });

describe("the estimate of an order's own base book", () => {
  it("a non-Hanukkah order is priced with its book's heroes, not Hanukkah's", async () => {
    const h = makeHarness();
    await orderOn(h, "fam-00000011", "reedtown", true);
    const r = await h.call("GET", "/api/orders/fam-00000011/estimate");
    expect(r.status).toBe(200);
    const own = price(book(true), "reedtown");
    expect(r.json.expectedUsd).toBe(own.expected);
    expect(r.json.worstUsd).toBe(own.worst);
    // with Hanukkah's heroes (a copy with no profile of its own) the cover would have more places, and cost more
    expect(price(book(false), "hanukkah").expected).not.toBe(own.expected);
  });

  it("a Hanukkah order is priced as before", async () => {
    const h = makeHarness();
    const id = await h.makeFamilyOrder();
    const r = await h.call("GET", `/api/orders/${id}/estimate`);
    expect(r.status).toBe(200);
    const stored = JSON.parse(
      new TextDecoder().decode(
        (await h.stores.files.get("books", "hanukkah", `v/${FOUNDATION_VERSION}/book.json`))?.bytes,
      ),
    );
    const people = (await h.stores.orders.get(id))?.family?.people as unknown[];
    const want = estimateRun({
      family: { people },
      photos: {},
      foundation: stored,
      quality: "high",
      model: MODEL,
      baseBook: "hanukkah",
    });
    expect(r.json.expectedUsd).toBe(want.expected);
  });

  it("a book that is not ready for families answers 400 with the reason, not 500", async () => {
    const h = makeHarness();
    await orderOn(h, "fam-00000012", "plainbook", false);
    const r = await h.call("GET", "/api/orders/fam-00000012/estimate");
    expect(r.status).toBe(400);
    expect(r.json.error).toContain('the book "plainbook" is not ready for families');
  });
});
