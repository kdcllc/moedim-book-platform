// GET /api/orders/{id}/book/<path>: the hosted reader's files (stored area "orders") for the owner and admins, and the
// OrderView.readerUrl that points at them. Through the core handler over fs stores; no network.
import { afterAll, describe, expect, it } from "vitest";
import { cleanTempRoots, dec, enc, type Harness, JPG, makeHarness, PNG } from "./helpers.js";

afterAll(cleanTempRoots);

const ENV = { OWNER_EMAIL: "owner@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
const OWNER = { who: "u-owner", email: "owner@example.com" };
const CAROL = { who: "u-carol", email: "carol@example.com" };
const BOOK = '{"title":"The Dana Family Hanukkah"}';

type Who = { who: string; email: string | null };
const get = (h: Harness, w: Who | null, path: string) =>
  h.call("GET", path, w ? { who: w.who, email: w.email } : { who: null });

async function setup() {
  const h = makeHarness({ env: ENV });
  const id = await h.makeFamilyOrder(DANA.who);
  const put = (p: string, bytes: Uint8Array, type: string) => h.stores.files.put("orders", id, p, bytes, type);
  await put("book.json", enc(BOOK), "application/json");
  await put("images/p01.png", PNG, "image/png");
  await put("images/p02.jpg", JPG, "image/jpeg");
  await put("coloring/coloring-03.png", PNG, "image/png");
  return { h, id, put, url: (p: string) => `/api/orders/${id}/book/${p}` };
}

describe("GET /api/orders/{id}/book/<path>", () => {
  it("serves book.json to the owner with the JSON content type and no shared caching", async () => {
    const { h, url } = await setup();
    const r = await get(h, DANA, url("book.json"));
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/json");
    expect(r.headers["cache-control"]).toBe("private, no-cache");
    expect(JSON.parse(dec(r.body))).toEqual({ title: "The Dana Family Hanukkah" });
  });

  it("serves pictures with their own content type and the stored bytes", async () => {
    const { h, put, url } = await setup();
    await put("images/p03.webp", enc("RIFFxxxxWEBP"), "image/webp");
    const png = await get(h, DANA, url("images/p01.png"));
    expect([png.status, png.headers["content-type"]]).toEqual([200, "image/png"]);
    expect(Array.from(png.body as Uint8Array)).toEqual(Array.from(PNG));
    expect((await get(h, DANA, url("images/p02.jpg"))).headers["content-type"]).toBe("image/jpeg");
    expect((await get(h, DANA, url("images/p03.webp"))).headers["content-type"]).toBe("image/webp");
    const col = await get(h, DANA, url("coloring/coloring-03.png"));
    expect([col.status, col.headers["content-type"]]).toEqual([200, "image/png"]);
  });

  it("serves the same files to an admin (the owner, or one saved in the list), but not to another signed-in person (404)", async () => {
    const { h, url } = await setup();
    await h.call("PUT", "/api/admin/admins", {
      who: OWNER.who,
      email: OWNER.email,
      json: { admins: ["noa@example.com"] },
    });
    for (const w of [OWNER, { who: "u-noa", email: "noa@example.com" }]) {
      const r = await get(h, w, url("images/p01.png"));
      expect([r.status, r.headers["content-type"]]).toEqual([200, "image/png"]);
      expect((await get(h, w, url("book.json"))).status).toBe(200);
    }
    const other = await get(h, CAROL, url("book.json"));
    expect(other.status).toBe(404);
    expect(other.json).toEqual({ error: "unknown order" });
    expect((await get(h, CAROL, url("images/p01.png"))).status).toBe(404);
  });

  it("answers 401 when nobody is signed in", async () => {
    const { h, url } = await setup();
    const r = await get(h, null, url("book.json"));
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: "sign in first" });
  });

  it("answers 404 for an unknown order and 400 for a malformed order id", async () => {
    const { h } = await setup();
    expect((await get(h, DANA, "/api/orders/fam-00000000/book/book.json")).status).toBe(404);
    expect((await get(h, DANA, "/api/orders/BAD_ID/book/book.json")).status).toBe(400);
  });

  it("answers 400 for .., empty segments, odd characters and more than four segments", async () => {
    const { h, put, url } = await setup();
    await put("a/b/c/d.png", PNG, "image/png");
    const bad = [
      "../book.json",
      "images/../book.json",
      "%2e%2e/book.json",
      "images/%2e%2e/book.json",
      "./book.json",
      "images//p01.png",
      "a%20b.png",
      "images/p01.png%00",
      "a/b/c/d/e.png",
      "a/b/c/d/e/f.json",
      "images\\p01.png",
    ];
    for (const p of bad) expect((await get(h, DANA, url(p))).status, p).toBe(400);
    expect((await get(h, DANA, url("a/b/c/d.png"))).status).toBe(200); // four segments are fine
  });

  it("answers 404 for a file that is not stored, a type it will not serve, and the bare book path", async () => {
    const { h, id, put, url } = await setup();
    expect((await get(h, DANA, url("images/missing.png"))).status).toBe(404);
    expect((await get(h, DANA, url("nothing.json"))).status).toBe(404);
    await put("notes.txt", enc("x"), "text/plain");
    await put("noextension", enc("x"), "text/plain");
    expect((await get(h, DANA, url("notes.txt"))).status).toBe(404);
    expect((await get(h, DANA, url("noextension"))).status).toBe(404);
    expect((await get(h, DANA, `/api/orders/${id}/book`)).status).toBe(404);
  });

  it("does not serve files of the work or photos areas, or another order's files", async () => {
    const { h, id, url } = await setup();
    await h.stores.files.put("work", id, "secret.json", enc("{}"), "application/json");
    await h.stores.files.put("photos", id, "ima/1.png", PNG, "image/png");
    expect((await get(h, DANA, url("secret.json"))).status).toBe(404);
    expect((await get(h, DANA, url("ima/1.png"))).status).toBe(404);
    const other = await h.makeFamilyOrder(DANA.who);
    expect((await get(h, DANA, `/api/orders/${other}/book/book.json`)).status).toBe(404);
  });

  it("is read-only: other methods are 404", async () => {
    const { h, url } = await setup();
    for (const m of ["PUT", "POST", "DELETE"]) {
      expect(
        (
          await h.call(m, url("book.json"), {
            who: DANA.who,
            email: DANA.email,
            body: enc("{}"),
            type: "application/json",
          })
        ).status,
        m,
      ).toBe(404);
    }
    expect(
      dec(
        (await h.stores.files.get("orders", (await h.stores.orders.listByOwner(DANA.who))[0]!.id, "book.json"))!.bytes,
      ),
    ).toBe(BOOK);
  });
});

describe("OrderView.readerUrl", () => {
  it("is null until the order's book.json is stored, then /?order=<id>", async () => {
    const h = makeHarness({ env: ENV });
    const created = await h.call("POST", "/api/orders", { who: DANA.who, json: { consent: true, adult: true } });
    const id = created.json.orderId as string;
    expect(created.json.readerUrl).toBeNull();
    expect((await get(h, DANA, `/api/orders/${id}`)).json.readerUrl).toBeNull();

    await h.stores.files.put("orders", id, "images/p01.png", PNG, "image/png"); // other reader files do not count
    expect((await get(h, DANA, `/api/orders/${id}`)).json.readerUrl).toBeNull();

    await h.stores.files.put("orders", id, "book.json", enc(BOOK), "application/json");
    expect((await get(h, DANA, `/api/orders/${id}`)).json.readerUrl).toBe(`/?order=${id}`);
    expect((await get(h, OWNER, `/api/orders/${id}`)).json.readerUrl).toBe(`/?order=${id}`); // an admin sees it too
  });

  it("is also the link the admin books list gives", async () => {
    const h = makeHarness({ env: ENV });
    const id = await h.makeFamilyOrder(DANA.who);
    await h.stores.files.put("orders", id, "book.json", enc(BOOK), "application/json");
    const books = await h.call("GET", "/api/admin/people/u-dana/books", { who: OWNER.who, email: OWNER.email });
    expect(books.json.find((b: any) => b.orderId === id).readerUrl).toBe(`/?order=${id}`);
  });
});
