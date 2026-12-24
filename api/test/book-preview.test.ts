// GET /api/admin/projects/{id}/preview/book.json through the handler: the draft as a reader book, admins only.
import { afterEach, describe, expect, it } from "vitest";
import type { BookPageDraft } from "../src/ports.js";
import { bookRecord, cleanTempRoots, makeHarness } from "./helpers.js";

afterEach(cleanTempRoots);

const OWNER_ENV = Object.fromEntries([["OWNER_EMAIL", "owner@example.com"]]);
const OWNER = { who: "u-owner", email: "owner@example.com" };
const URL = "/api/admin/projects/purim/preview/book.json";

const page = (n: number, over: Partial<BookPageDraft> = {}): BookPageDraft => ({
  number: n,
  title: `Page ${n}`,
  text: [`Words of page ${n}.`],
  references: [],
  source: "admin",
  approved: false,
  approvedHash: null,
  scene: null,
  image: null,
  coloring: null,
  ...over,
});
const image = (file: string) => ({ file, accepted: false, previous: null, forText: "" });

describe("the draft preview", () => {
  it("builds the reader book from the draft, with empty names for missing pictures", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    await h.stores.books.create(
      bookRecord("purim", {
        pages: [
          page(0, { image: image("p00-aa.jpg") }),
          page(1, { image: image("p01-aa.jpg"), coloring: { file: "p01-aa.png", previous: null, forImage: "" } }),
          page(2, { coloring: { file: "p02-aa.png", previous: null, forImage: "" } }),
        ],
      }),
    );
    const r = await h.call("GET", URL, OWNER);
    expect(r.status).toBe(200);
    expect(r.headers).toMatchObject({
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
      "content-type": "application/json; charset=utf-8",
    });
    expect(r.json.version).toBe("draft");
    expect(r.json.pages.map((p: { image: { file: string } }) => p.image.file)).toEqual([
      "images/p00-aa.jpg",
      "images/p01-aa.jpg",
      "",
    ]);
    expect(r.json.pages[1].coloring).toEqual({ file: "coloring/p01-aa.png" });
    expect(r.json.pages[2]).not.toHaveProperty("coloring");
  });

  it("carries the live version of a published book", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    await h.stores.books.create(bookRecord("purim", { published: { version: "1.0.2", at: "2026-12-01T12:00:00Z" } }));
    expect((await h.call("GET", URL, OWNER)).json.version).toBe("1.0.2");
  });

  it("answers no pages for an empty project and 404 for an unknown one", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    await h.stores.books.create(bookRecord("purim"));
    const r = await h.call("GET", URL, OWNER);
    expect(r.status).toBe(200);
    expect(r.json.pages).toEqual([]);
    expect((await h.call("GET", "/api/admin/projects/nobody/preview/book.json", OWNER)).status).toBe(404);
  });

  it("is 401 signed out and 404 for a signed-in non-admin", async () => {
    const h = makeHarness({ env: OWNER_ENV });
    await h.stores.books.create(bookRecord("purim"));
    expect((await h.call("GET", URL, { who: null })).status).toBe(401);
    expect((await h.call("GET", URL, { who: "u-dana", email: "dana@example.com" })).status).toBe(404);
  });
});
