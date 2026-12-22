// The pure URL helpers behind the hosted reader (task 08): the order book and its pictures come through the API route
// on the hosted site and from /orders/<id>/ locally. No DOM, no network.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assetUrl,
  BookLoadError,
  bookUrlFor,
  loadBook,
  ORDERS_VIA_API,
  orderAssetUrl,
  orderBookUrl,
  shareAssetUrl,
  shareBookUrl,
} from "../../src/data";

const ID = "fam-1a2b3c4d";

describe("orderBookUrl", () => {
  it("hosted: through the API's book route; local: the static order folder", () => {
    expect(orderBookUrl(ID, true)).toBe(`/api/orders/${ID}/book/book.json`);
    expect(orderBookUrl(ID, false)).toBe(`/orders/${ID}/book.json`);
  });
});

describe("orderAssetUrl", () => {
  it("hosted: the order's own files are rewritten to the API route, keeping the sub-path", () => {
    expect(orderAssetUrl(`orders/${ID}/images/p01.png`, ID, true)).toBe(`/api/orders/${ID}/book/images/p01.png`);
    expect(orderAssetUrl(`/orders/${ID}/images/p01.png`, ID, true)).toBe(`/api/orders/${ID}/book/images/p01.png`);
    expect(orderAssetUrl(`orders/${ID}/book.json`, ID, true)).toBe(`/api/orders/${ID}/book/book.json`);
  });

  it("the coloring URL (coloring.ts goes through assetUrl) is the API route when hosted", () => {
    expect(orderAssetUrl(`orders/${ID}/coloring/coloring-03.png`, ID, true)).toBe(
      `/api/orders/${ID}/book/coloring/coloring-03.png`,
    );
  });

  it("local: every path stays a plain root path", () => {
    expect(orderAssetUrl(`orders/${ID}/images/p01.png`, ID, false)).toBe(`/orders/${ID}/images/p01.png`);
    expect(orderAssetUrl(`/orders/${ID}/coloring/coloring-03.png`, ID, false)).toBe(
      `/orders/${ID}/coloring/coloring-03.png`,
    );
    expect(orderAssetUrl("images/p01.jpg", ID, false)).toBe("/images/p01.jpg");
  });

  it("the foundation book's paths are never rewritten, hosted or not, with or without an open order", () => {
    for (const order of [ID, null]) {
      expect(orderAssetUrl("images/p01.jpg", order, true)).toBe("/images/p01.jpg");
      expect(orderAssetUrl("/coloring/c01.png", order, true)).toBe("/coloring/c01.png");
    }
  });

  it("another order's paths are left alone, including an id that only starts the same", () => {
    expect(orderAssetUrl("orders/fam-other000/images/p01.png", ID, true)).toBe("/orders/fam-other000/images/p01.png");
    expect(orderAssetUrl(`orders/${ID}x/images/p01.png`, ID, true)).toBe(`/orders/${ID}x/images/p01.png`);
    expect(orderAssetUrl(`orders/${ID}`, ID, true)).toBe(`/orders/${ID}`);
  });

  it("with no open order nothing is rewritten even when hosted", () => {
    expect(orderAssetUrl(`orders/${ID}/images/p01.png`, null, true)).toBe(`/orders/${ID}/images/p01.png`);
  });
});

describe("in the unit-test (not hosted production) environment", () => {
  it("the reader reads orders from the static folder and the foundation from /book/", () => {
    expect(ORDERS_VIA_API).toBe(false);
    expect(bookUrlFor(ID)).toBe(`/orders/${ID}/book.json`);
    expect(bookUrlFor(null)).toBe("/book/book.json");
    expect(assetUrl("images/p01.jpg")).toBe("/images/p01.jpg");
  });
});

describe("shared books go through the share route in every build", () => {
  const T = "aB3_-".repeat(7) + "xyz"; // 38 valid characters
  const BOOK = {
    pages: [
      {
        number: 0,
        image: { file: `orders/${ID}/images/p00.jpg` },
        coloring: { file: `orders/${ID}/coloring/c00.png` },
      },
      { number: 1, image: { file: "images/p01.jpg" } },
    ],
    glossary: [],
  };
  const fetched: string[] = [];
  const stubFetch = (res: { ok: boolean; status: number; body?: unknown; badJson?: boolean }) =>
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return {
        ok: res.ok,
        status: res.status,
        json: async () => {
          if (res.badJson) throw new SyntaxError("bad");
          return res.body;
        },
      };
    });
  afterEach(async () => {
    stubFetch({ ok: true, status: 200, body: { pages: [] } });
    await loadBook(null); // forget any open share or order
    vi.unstubAllGlobals();
    fetched.length = 0;
  });

  it("shareBookUrl and shareAssetUrl rewrite orders/<id>/<rest> to the token route and leave other paths alone", () => {
    expect(shareBookUrl(T)).toBe(`/api/share/${T}/book/book.json`);
    expect(shareAssetUrl(`orders/${ID}/images/p01.png`, T)).toBe(`/api/share/${T}/book/images/p01.png`);
    expect(shareAssetUrl(`/orders/${ID}/coloring/c.png`, T)).toBe(`/api/share/${T}/book/coloring/c.png`);
    expect(shareAssetUrl("images/p01.jpg", T)).toBe("/images/p01.jpg");
    expect(shareAssetUrl("/coloring/c.png", T)).toBe("/coloring/c.png");
  });

  it("loadBook with a token reads the share route even when an order id is also given, and routes its assets", async () => {
    stubFetch({ ok: true, status: 200, body: BOOK });
    const loaded = await loadBook(ID, T);
    expect(fetched).toEqual([`/api/share/${T}/book/book.json`]);
    expect(loaded.files).toEqual([
      `/api/share/${T}/book/book.json`,
      `/api/share/${T}/book/images/p00.jpg`,
      `/api/share/${T}/book/coloring/c00.png`,
      "/images/p01.jpg",
    ]);
    expect(assetUrl(`orders/${ID}/images/p00.jpg`)).toBe(`/api/share/${T}/book/images/p00.jpg`);
  });

  it("opening a plain order afterwards forgets the share", async () => {
    stubFetch({ ok: true, status: 200, body: BOOK });
    await loadBook(null, T);
    await loadBook(ID);
    expect(fetched[1]).toBe(`/orders/${ID}/book.json`);
    expect(assetUrl(`orders/${ID}/images/p00.jpg`)).toBe(`/orders/${ID}/images/p00.jpg`);
  });

  it("an unavailable shared book fails with the status and never puts the token into the message", async () => {
    stubFetch({ ok: false, status: 404 });
    const err = await loadBook(null, T).catch((e) => e);
    expect(err).toBeInstanceOf(BookLoadError);
    expect(err.status).toBe(404);
    expect(err.message).toBe("shared book: 404");
    expect(err.message).not.toContain(T);
  });

  it("a shared book that is not JSON fails without the token either", async () => {
    stubFetch({ ok: true, status: 200, badJson: true });
    const err = await loadBook(null, T).catch((e) => e);
    expect(err.message).toBe("shared book: book.json is not valid JSON");
    expect(err.message).not.toContain(T);
  });
});
