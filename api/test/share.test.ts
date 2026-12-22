// The read-only share link: POST/DELETE /api/orders/{id}/share (owner only), anonymous GET /api/share/{token}/book/<path>,
// and the guard that the built API entry loads. Through the core handler over fs stores; no network, invented people.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SHARE_TOKEN } from "../src/core/handler.js";
import { ConflictError, type Stores } from "../src/ports.js";
import { cleanTempRoots, dec, enc, type Harness, JPG, makeHarness, PNG, REPO } from "./helpers.js";

afterAll(cleanTempRoots);

const ENV = { OWNER_EMAIL: "owner@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
const OWNER = { who: "u-owner", email: "owner@example.com" };
const CAROL = { who: "u-carol", email: "carol@example.com" };
const ANON = { who: null };
const BOOK = '{"title":"The Dana Family Hanukkah"}';
const SECRET_PHOTO = enc("PRIVATE-PHOTO-BYTES");

async function setup(over: { wrapStores?: (s: Stores) => Stores } = {}) {
  const h = makeHarness({ env: ENV, ...over });
  const id = await h.makeFamilyOrder(DANA.who);
  const put = (area: "orders" | "photos" | "work" | "pdf", p: string, bytes: Uint8Array, type: string) =>
    h.stores.files.put(area, id, p, bytes, type);
  await put("orders", "book.json", enc(BOOK), "application/json");
  await put("orders", "images/p01.png", PNG, "image/png");
  await put("orders", "images/p02.jpg", JPG, "image/jpeg");
  await put("orders", "coloring/coloring-03.png", PNG, "image/png");
  await put("orders", "book.pdf", enc("%PDF-1.4 fake"), "application/pdf");
  await put("photos", "secret.png", SECRET_PHOTO, "image/png");
  await put("work", "w.json", enc("{}"), "application/json");
  await put("pdf", "book.pdf", enc("%PDF-1.4 fake"), "application/pdf");
  return { h, id, put };
}

const create = (h: Harness, id: string, w: { who: string; email: string } = DANA) =>
  h.call("POST", `/api/orders/${id}/share`, w);
const tokenOf = (r: { json: any }) => (r.json.url as string).slice("/?share=".length);
const anon = (h: Harness, p: string) => h.call("GET", p, ANON);
const sharePath = (token: string, p: string) => `/api/share/${token}/book/${p}`;
async function linked() {
  const s = await setup();
  const r = await create(s.h, s.id);
  expect(r.status).toBe(200);
  return { ...s, token: tokenOf(r) };
}

describe("POST /api/orders/{id}/share", () => {
  it("the owner gets a new base64url link of 32 characters and the creation time", async () => {
    const { h, id } = await setup();
    const r = await create(h, id);
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(["createdAt", "url"]);
    expect(r.json.url).toMatch(/^\/\?share=[A-Za-z0-9_-]{32}$/);
    expect(SHARE_TOKEN.test(tokenOf(r))).toBe(true);
    expect(r.json.createdAt).toBe(new Date(h.clock.t).toISOString());
    expect(h.audits.map((a) => a.action)).toContain("share.create");
  });

  it("an admin who is not the owner, and another person, get 404 and no link is made", async () => {
    const { h, id } = await setup();
    expect((await create(h, id, OWNER)).status).toBe(404);
    expect((await create(h, id, CAROL)).status).toBe(404);
    expect((await h.call("GET", `/api/orders/${id}`, DANA)).json.share).toBeNull();
    expect((await h.stores.orders.get(id))!.share ?? null).toBeNull();
  });

  it("without a finished book it is 409 and no link exists", async () => {
    const h = makeHarness({ env: ENV });
    const id = await h.makeFamilyOrder(DANA.who);
    const r = await create(h, id);
    expect(r.status).toBe(409);
    expect((await h.stores.orders.get(id))!.share ?? null).toBeNull();
  });

  it("while a run is going it is 409, and the old link keeps working", async () => {
    const { h, id } = await setup();
    const tok = tokenOf(await create(h, id));
    const rec = (await h.stores.orders.get(id))!;
    await h.stores.orders.put({
      ...rec,
      run: { ...rec.run, state: "running", startedAt: new Date(h.clock.t).toISOString(), instanceId: "inst-1" },
    });
    h.workflow.statusValue = "running";
    expect((await create(h, id)).status).toBe(409);
    expect((await anon(h, sharePath(tok, "book.json"))).status).toBe(200);
  });

  it("a signed-out caller gets 401 and an unknown order 404", async () => {
    const { h, id } = await setup();
    expect((await h.call("POST", `/api/orders/${id}/share`, ANON)).status).toBe(401);
    expect((await h.call("POST", "/api/orders/fam-nope0000/share", DANA)).status).toBe(404);
  });

  it("a new link makes the old one stop working", async () => {
    const { h, id } = await setup();
    const t1 = tokenOf(await create(h, id));
    const t2 = tokenOf(await create(h, id));
    expect(t2).not.toBe(t1);
    expect((await anon(h, sharePath(t1, "book.json"))).status).toBe(404);
    expect((await anon(h, sharePath(t2, "book.json"))).status).toBe(200);
  });

  it("a stale write is a 409 and the earlier link is unchanged", async () => {
    let failPut = false;
    const { h, id } = await setup({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          put: (o: any) => {
            if (failPut) {
              failPut = false;
              throw new ConflictError("stale");
            }
            return s.orders.put(o);
          },
        },
      }),
    });
    const t1 = tokenOf(await create(h, id));
    failPut = true;
    expect((await create(h, id)).status).toBe(409);
    expect((await anon(h, sharePath(t1, "book.json"))).status).toBe(200);
  });

  it("the token never appears in the audit trail or in errors", async () => {
    const { h, id } = await setup();
    const t1 = tokenOf(await create(h, id));
    await anon(h, sharePath(t1, "book.json"));
    await h.call("DELETE", `/api/orders/${id}/share`, DANA);
    expect(JSON.stringify(h.audits)).not.toContain(t1);
    expect(h.audits.map((a) => a.action)).toEqual(expect.arrayContaining(["share.create", "share.revoke"]));
    expect(h.errors).toEqual([]);
  });
});

describe("DELETE /api/orders/{id}/share", () => {
  it("the owner revokes: 204, the link stops working, the view shows no share; a second revoke is 204 too", async () => {
    const { h, id, token } = await linked();
    expect((await h.call("GET", `/api/orders/${id}`, DANA)).json.share).toEqual({
      url: `/?share=${token}`,
      createdAt: expect.any(String),
    });
    const r = await h.call("DELETE", `/api/orders/${id}/share`, DANA);
    expect(r.status).toBe(204);
    expect((await anon(h, sharePath(token, "book.json"))).status).toBe(404);
    expect((await h.call("GET", `/api/orders/${id}`, DANA)).json.share).toBeNull();
    expect((await h.call("DELETE", `/api/orders/${id}/share`, DANA)).status).toBe(204);
  });

  it("an admin and another person get 404 and the link keeps working", async () => {
    const { h, id, token } = await linked();
    expect((await h.call("DELETE", `/api/orders/${id}/share`, OWNER)).status).toBe(404);
    expect((await h.call("DELETE", `/api/orders/${id}/share`, CAROL)).status).toBe(404);
    expect((await anon(h, sharePath(token, "book.json"))).status).toBe(200);
  });

  it("a signed-out caller gets 401", async () => {
    const { h, id } = await linked();
    expect((await h.call("DELETE", `/api/orders/${id}/share`, ANON)).status).toBe(401);
  });
});

describe("the order view's share field", () => {
  it("is the link for the owner, null for an admin and for the owner's view of an order without one", async () => {
    const { h, id, token } = await linked();
    expect((await h.call("GET", `/api/orders/${id}`, DANA)).json.share.url).toBe(`/?share=${token}`);
    const admin = await h.call("GET", `/api/orders/${id}`, OWNER);
    expect(admin.status).toBe(200);
    expect(admin.json.share).toBeNull();
    expect(JSON.stringify(admin.json)).not.toContain(token);
    const other = await setup();
    expect((await h.call("GET", `/api/orders/${other.id}`, DANA)).status).toBe(404);
    expect((await other.h.call("GET", `/api/orders/${other.id}`, DANA)).json.share).toBeNull();
  });

  it("other writes by the owner still show the link", async () => {
    const { h, id, token } = await linked();
    const r = await h.call("PUT", `/api/orders/${id}/family`, {
      ...DANA,
      json: {
        people: [
          { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult", mode: "reference" },
          { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
        ],
        titleLine: "T",
      },
    });
    expect(r.status).toBe(200);
    expect(r.json.share.url).toBe(`/?share=${token}`);
  });
});

describe("GET /api/share/{token}/book/<path> (anonymous)", () => {
  it("serves book.json and pictures with the right type, stored bytes and the three privacy headers", async () => {
    const { h, token } = await linked();
    const b = await anon(h, sharePath(token, "book.json"));
    expect(b.status).toBe(200);
    expect(b.headers["content-type"]).toBe("application/json");
    expect(b.headers["cache-control"]).toBe("private, no-cache");
    expect(b.headers["x-robots-tag"]).toBe("noindex");
    expect(b.headers["referrer-policy"]).toBe("no-referrer");
    expect(JSON.parse(dec(b.body))).toEqual({ title: "The Dana Family Hanukkah" });
    const png = await anon(h, sharePath(token, "images/p01.png"));
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.headers["x-robots-tag"]).toBe("noindex");
    expect(Array.from(png.body as Uint8Array)).toEqual(Array.from(PNG));
    expect((await anon(h, sharePath(token, "images/p02.jpg"))).headers["content-type"]).toBe("image/jpeg");
    expect((await anon(h, sharePath(token, "coloring/coloring-03.png"))).status).toBe(200);
  });

  it("every other API route still needs a sign-in", async () => {
    const { h, id } = await linked();
    for (const p of [
      `/api/orders/${id}`,
      "/api/orders",
      `/api/orders/${id}/book/book.json`,
      `/api/orders/${id}/files/photos/x`,
      `/api/orders/${id}/pdf`,
      `/api/orders/${id}/estimate`,
      "/api/admin/me",
      "/api/shareX",
      "/api/sharex/a/book/b.json",
      `/api/orders/${id}/share`,
    ]) {
      const r = await anon(h, p);
      expect(r.status, p).toBe(401);
    }
    for (const m of ["POST", "PUT", "DELETE"])
      expect((await h.call(m, `/api/orders/${id}/share`, ANON)).status, m).toBe(401);
  });

  it("a malformed, unknown or revoked token is one and the same 404 (no way to tell them apart)", async () => {
    const { h, id, token } = await linked();
    await h.call("DELETE", `/api/orders/${id}/share`, DANA);
    const paths = [
      "/api/share/abc/book/book.json",
      `/api/share/${"A".repeat(32)}/book/book.json`,
      `/api/share/${"A".repeat(65)}/book/book.json`,
      sharePath(token, "book.json"),
      `/api/share/${token.slice(0, 10)}%2F${token.slice(10)}/book/book.json`,
      `/api/share/${token}/book/%E0%A4%A`,
      "/api/share",
      "/api/share/",
      `/api/share/${token}`,
      `/api/share/${token}/book`,
      `/api/share/${token}/files/book.json`,
      "/api/share/abc/book/a%20b.json",
      `/api/share/${"B".repeat(40)}/book/..`,
    ];
    const seen = new Set<string>();
    for (const p of paths) {
      const r = await anon(h, p);
      expect(r.status, p).toBe(404);
      seen.add(dec(r.body as string));
      expect(r.headers["x-robots-tag"] ?? "").not.toContain(token);
    }
    expect([...seen]).toHaveLength(1);
    expect(JSON.parse([...seen][0]!)).toEqual({ error: "not found" });
  });

  it("a malformed token never reaches the order store", async () => {
    let calls = 0;
    const { h } = await setup({
      wrapStores: (s) => ({
        ...s,
        orders: {
          ...s.orders,
          findByShareToken: (t: string) => {
            calls++;
            return s.orders.findByShareToken(t);
          },
        },
      }),
    });
    expect((await anon(h, "/api/share/abc/book/book.json")).status).toBe(404);
    expect(calls).toBe(0);
    expect((await anon(h, sharePath("C".repeat(40), "book.json"))).status).toBe(404);
    expect(calls).toBe(1);
  });

  it("anything but GET on a share URL is 404", async () => {
    const { h, token } = await linked();
    for (const m of ["POST", "PUT", "DELETE", "PATCH"])
      expect((await h.call(m, sharePath(token, "book.json"), ANON)).status, m).toBe(404);
  });

  it("a bad path after a valid token is 400 (traversal, odd characters, too deep, trailing slash); a missing file or unknown type is 404", async () => {
    const { h, token } = await linked();
    for (const p of [
      "a%20b.json",
      "images%2Fp01.png",
      "%2E%2E/x.json",
      "../x.json",
      "./book.json",
      "book.json/",
      "a/b/c/d/e.png",
      "images/../book.json",
      "%00.json",
    ]) {
      const r = await anon(h, sharePath(token, p));
      expect(r.status, p).toBe(400);
    }
    for (const p of [
      "x.json",
      "images/p99.png",
      "a.txt",
      "noext",
      "a.constructor",
      "a.__proto__",
      "a.toString",
      "images/x.valueOf",
    ]) {
      expect((await anon(h, sharePath(token, p))).status, p).toBe(404);
    }
  });

  it("photos, work files and the PDF are never served, whatever they are called", async () => {
    const { h, token } = await linked();
    for (const p of ["secret.png", "w.json", "photos/secret.png", "work/w.json", "pdf/book.pdf", "book.pdf"]) {
      const r = await anon(h, sharePath(token, p));
      expect(r.status, p).toBe(404);
      expect(dec(r.body as string)).not.toContain("PRIVATE-PHOTO");
    }
  });

  it("deleting the order invalidates the link", async () => {
    const { h, id, token } = await linked();
    expect((await anon(h, sharePath(token, "book.json"))).status).toBe(200);
    h.workflow.statusValue = "done";
    expect((await h.call("DELETE", `/api/orders/${id}`, DANA)).status).toBe(204);
    expect((await anon(h, sharePath(token, "book.json"))).status).toBe(404);
  });

  it("a token only opens its own order's files", async () => {
    const a = await linked();
    const idB = await a.h.makeFamilyOrder(CAROL.who);
    await a.h.stores.files.put("orders", idB, "book.json", enc('{"title":"B"}'), "application/json");
    expect(JSON.parse(dec((await anon(a.h, sharePath(a.token, "book.json"))).body as string))).toEqual({
      title: "The Dana Family Hanukkah",
    });
    const rb = await a.h.call("POST", `/api/orders/${idB}/share`, CAROL);
    expect(JSON.parse(dec((await anon(a.h, sharePath(tokenOf(rb), "book.json"))).body as string))).toEqual({
      title: "B",
    });
  });
});

describe("built API load guard", () => {
  it("SHARE_TOKEN in the API handler is the same pattern as the wizard contract's", () => {
    const src = readFileSync(path.join(REPO, "src", "create", "api-types.ts"), "utf8");
    const m = /export const SHARE_TOKEN = (\/.*\/);/.exec(src);
    expect(m, "SHARE_TOKEN not found in src/create/api-types.ts").not.toBeNull();
    expect(String(SHARE_TOKEN)).toBe(m![1]);
  });

  // `npm run api:build` runs before `npm run api:test` in test:all; on a clone that has not built yet the check is skipped, not faked.
  const entry = path.join(REPO, "api", "dist", "functions", "http.js");
  it.skipIf(!existsSync(entry))("the compiled entry api/dist/functions/http.js imports without error", () => {
    const r = spawnSync(
      process.execPath,
      [
        "-e",
        `import(${JSON.stringify(entry)}).then(m => { console.log("loaded " + Object.keys(m).length); }, e => { console.error(String(e && e.stack || e)); process.exit(1); })`,
      ],
      {
        cwd: path.join(REPO, "api"),
        encoding: "utf8",
        timeout: 60000,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      },
    );
    expect(r.stderr).not.toMatch(/Cannot find (module|package)|ERR_MODULE_NOT_FOUND/);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^loaded \d+/);
  });

  it.skipIf(!existsSync(entry))(
    "nothing http.js loads reaches into the wizard's src/ (only the pipeline's scripts/ are shared, by design)",
    () => {
      const seen = new Set<string>();
      const queue = [entry];
      while (queue.length) {
        const f = queue.pop()!;
        if (seen.has(f)) continue;
        seen.add(f);
        for (const m of readFileSync(f, "utf8").matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']*)["']/g)) {
          const target = path.resolve(path.dirname(f), m[1]!);
          expect(
            target.startsWith(path.join(REPO, "src") + path.sep),
            `${path.relative(REPO, f)} imports ${m[1]}`,
          ).toBe(false);
          if (target.endsWith(".js")) queue.push(target);
        }
      }
      expect(seen.size).toBeGreaterThan(3); // it really followed the graph (handler, adapters, ...)
    },
  );
});
