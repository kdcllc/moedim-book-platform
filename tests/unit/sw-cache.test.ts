import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { contentCacheName } from "../../src/books";

const VERSION = "9.9.9";
const source = readFileSync(join(__dirname, "../../public/sw.js"), "utf8").replace("__APP_VERSION__", VERSION);
const ORIGIN = "http://x.test";

type Handler = (e: Record<string, unknown>) => void;
type Fetch = (url: string | { url: string }, init?: { cache?: string }) => Promise<Response>;

const keyOf = (r: string | { url: string }): string => new URL(typeof r === "string" ? r : r.url, ORIGIN).pathname;
const bookJson = (version: string, ...files: string[]): string =>
  JSON.stringify({ version, pages: files.map((f, number) => ({ number, image: { file: f } })) });

/** The worker in a sandbox with in-memory caches (name -> path -> Response) and a scripted network. */
function loadWorker(
  opts: {
    stores?: Record<string, Record<string, Response>>;
    fetch?: Fetch;
    failPut?: (path: string) => boolean;
    /** Filled with what the install step precaches. */
    added?: string[];
  } = {},
) {
  const handlers: Record<string, Handler> = {};
  const stores = opts.stores ?? {};
  const opened: string[] = [];
  const deleted: string[] = [];
  const network: string[] = [];
  const cacheOf = (name: string) => {
    const store = stores[name] ?? {};
    stores[name] = store;
    return {
      put: async (r: string | { url: string }, res: Response) => {
        if (opts.failPut?.(keyOf(r))) throw new Error("QuotaExceededError");
        store[keyOf(r)] = res;
      },
      match: async (r: string | { url: string }) => store[keyOf(r)]?.clone(),
      keys: async () => Object.keys(store).map((p) => ({ url: `${ORIGIN}${p}` })),
      delete: async (r: string | { url: string }) => {
        delete store[keyOf(r)];
      },
      addAll: async (list: string[]) => {
        opts.added?.push(...list);
      },
    };
  };
  const caches = {
    keys: async () => Object.keys(stores),
    delete: async (k: string) => {
      deleted.push(k);
      delete stores[k];
    },
    open: async (name: string) => {
      opened.push(name);
      return cacheOf(name);
    },
  };
  const self = {
    skipWaiting: async () => undefined,
    addEventListener: (t: string, h: Handler) => {
      handlers[t] = h;
    },
    clients: { claim: async () => undefined, matchAll: async () => [] },
  };
  const net: Fetch = async (u, init) => {
    network.push(keyOf(u));
    return opts.fetch ? opts.fetch(u, init) : new Response("ok");
  };
  const ctx = Object.fromEntries([
    ["self", self],
    ["caches", caches],
    ["location", { origin: ORIGIN }],
    ["fetch", net],
    ["URL", URL],
    ["Response", Response],
    ["Error", Error],
    ["RegExp", RegExp],
  ]);
  vm.runInNewContext(source, ctx);
  return { handlers, opened, deleted, network, stores };
}

async function request(path: string, mode = "cors", opts: Parameters<typeof loadWorker>[0] = {}, newest = false) {
  const w = loadWorker(opts);
  let response: Promise<Response> | null = null;
  const waits: Promise<unknown>[] = [];
  w.handlers.fetch?.({
    request: {
      method: "GET",
      url: `${ORIGIN}${path}`,
      mode,
      cache: "default",
      headers: { get: (k: string) => (newest && k === "x-newest-book" ? "1" : null) },
    },
    respondWith: (p: Promise<Response>) => {
      response = p;
      void p.catch(() => undefined);
    },
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  });
  await new Promise((r) => setTimeout(r, 5));
  return { handled: response !== null, response: response as Promise<Response> | null, waits, ...w };
}

describe("service worker: book answers from /api/books/", () => {
  it("keeps a book's json and pictures in the cache name src/books.ts gives, with no app version in it", async () => {
    expect(contentCacheName("hanukkah")).toBe("book-hanukkah-content");
    for (const path of [
      "/api/books/sample/book.json",
      "/api/books/sample/v/1.2.3/book.json",
      "/api/books/sample/images/p01-85499b.jpg",
      "/api/books/sample/coloring/p01.png",
    ]) {
      const r = await request(path);
      expect(r.handled, path).toBe(true);
      expect(r.opened, path).toEqual([contentCacheName("sample")]);
      await r.response;
      expect(Object.keys(r.stores[contentCacheName("sample")] ?? {}), path).toEqual([path]);
    }
  });

  it("never touches any other /api/ path: orders, shares, admin, the catalog, drafts and odd picture names go to the network", async () => {
    const paths = [
      "/api/orders/fam-1a2b3c4d/book/book.json",
      "/api/orders/fam-1a2b3c4d/book/images/p01.png",
      `/api/share/${"a".repeat(40)}/book/book.json`,
      `/api/share/${"a".repeat(40)}/book/images/p01.png`,
      "/api/admin/projects",
      "/api/admin/projects/sample/files/draft/images/p01.png",
      "/api/catalog",
      "/api/books/sample/draft/images/p01.png",
      "/api/books/sample/pool/art/images/p01.png",
      "/api/books/sample/images/P01.jpg",
      "/api/books/sample/images/p01.gif",
      "/api/books/sample/images/a/b.jpg",
      "/api/books/BAD!/book.json",
      "/api/books/sample/v/1.2/book.json",
      "/api/books/sample/",
      "/api/me",
    ];
    for (const path of paths) {
      const r = await request(path);
      expect(r.handled, path).toBe(false);
      expect(r.opened, path).toEqual([]);
    }
  });

  it("stores only answers with status 200", async () => {
    for (const status of [404, 500, 206, 401]) {
      const r = await request("/api/books/sample/images/p01.jpg", "cors", {
        fetch: async () => new Response("no", { status }),
      });
      expect((await r.response)?.status).toBe(status);
      expect(r.stores[contentCacheName("sample")], String(status)).toEqual({});
      const j = await request("/api/books/sample/book.json", "cors", {
        fetch: async () => new Response("no", { status }),
      });
      expect((await j.response)?.status).toBe(status);
      expect(j.stores[contentCacheName("sample")], String(status)).toEqual({});
    }
  });

  it("opens a cached book.json at once while the API hangs, and a cached picture too", async () => {
    const name = contentCacheName("sample");
    const stores = {
      [name]: {
        "/api/books/sample/book.json": new Response(bookJson("1.0.0", "images/p00.jpg")),
        "/api/books/sample/images/p00.jpg": new Response("pic"),
      },
    };
    const hang: Fetch = () => new Promise(() => undefined);
    const j = await request("/api/books/sample/book.json", "cors", { stores, fetch: hang });
    expect(await (await j.response)?.text()).toContain('"1.0.0"');
    const p = await request("/api/books/sample/images/p00.jpg", "cors", { stores, fetch: hang });
    expect(await (await p.response)?.text()).toBe("pic");
    expect(p.network).toEqual([]);
  });

  it("opens a cached book.json while the API is down, and fails offline for one that was never cached", async () => {
    const down: Fetch = async () => {
      throw new TypeError("offline");
    };
    const stores = {
      [contentCacheName("sample")]: { "/api/books/sample/book.json": new Response(bookJson("1.0.0")) },
    };
    const j = await request("/api/books/sample/book.json", "cors", { stores, fetch: down });
    expect((await j.response)?.status).toBe(200);
    await Promise.all(j.waits);
    const none = await request("/api/books/other/book.json", "cors", { fetch: down });
    await expect(none.response).rejects.toThrow();
  });

  it("a newer version replaces the saved book.json only after every one of its pictures is stored", async () => {
    const name = contentCacheName("sample");
    const mk = () => ({
      [name]: {
        "/api/books/sample/book.json": new Response(bookJson("1.0.0", "images/p00.jpg")),
        "/api/books/sample/images/p00.jpg": new Response("old"),
        "/api/books/sample/.saved": new Response("1.0.0"), // the reader saved this book
      },
    });
    const next = bookJson("1.0.1", "images/p00.jpg", "images/p01.jpg");
    const serve =
      (picture: number): Fetch =>
      async (u) => {
        const path = keyOf(u);
        if (path.endsWith("book.json")) return new Response(next);
        return path.endsWith("p01.jpg") ? new Response("new", { status: picture }) : new Response("old");
      };

    // the new picture fails: the old copy stays whole
    const failed = await request("/api/books/sample/book.json", "cors", { stores: mk(), fetch: serve(503) });
    expect(await (await failed.response)?.text()).toContain('"1.0.0"');
    await Promise.all(failed.waits);
    expect(await failed.stores[name]?.["/api/books/sample/book.json"]?.text()).toContain('"1.0.0"');

    // every picture arrives: the new json is stored, and the next open shows it
    const ok = await request("/api/books/sample/book.json", "cors", { stores: mk(), fetch: serve(200) });
    expect(await (await ok.response)?.text()).toContain('"1.0.0"'); // this open still shows the old one
    await Promise.all(ok.waits);
    expect(await ok.stores[name]?.["/api/books/sample/book.json"]?.text()).toContain('"1.0.1"');
    expect(Object.keys(ok.stores[name] ?? {})).toContain("/api/books/sample/images/p01.jpg");
    expect(await ok.stores[name]?.["/api/books/sample/.saved"]?.text()).toBe("1.0.1");
  });

  it("a book that was only opened gets its new book.json at once and downloads no picture", async () => {
    const name = contentCacheName("sample");
    const stores = {
      [name]: {
        "/api/books/sample/book.json": new Response(bookJson("1.0.0", "images/p00.jpg")),
        "/api/books/sample/images/p00.jpg": new Response("old"),
      },
    };
    const next = bookJson("1.0.1", "images/p00.jpg", "images/p01.jpg", "coloring/p01.png");
    const r = await request("/api/books/sample/book.json", "cors", { stores, fetch: async () => new Response(next) });
    expect(await (await r.response)?.text()).toContain('"1.0.0"');
    await Promise.all(r.waits);
    expect(await r.stores[name]?.["/api/books/sample/book.json"]?.text()).toContain('"1.0.1"');
    expect(r.network).toEqual(["/api/books/sample/book.json"]); // no picture was asked for
    expect(Object.keys(r.stores[name] ?? {})).not.toContain("/api/books/sample/.saved");
    // the picture the new version no longer names is dropped; the ones it names stay
    expect(Object.keys(r.stores[name] ?? {})).toContain("/api/books/sample/images/p00.jpg");
  });

  it("a book that was only opened drops cached pictures its new book.json no longer names", async () => {
    const name = contentCacheName("sample");
    const stores = {
      [name]: {
        "/api/books/sample/book.json": new Response(bookJson("1.0.0", "images/p00.jpg", "images/gone.jpg")),
        "/api/books/sample/images/p00.jpg": new Response("keep"),
        "/api/books/sample/images/gone.jpg": new Response("old"),
        "/api/books/sample/coloring/gone.png": new Response("old"),
      },
    };
    const r = await request("/api/books/sample/book.json", "cors", {
      stores,
      fetch: async () => new Response(bookJson("1.0.1", "images/p00.jpg")),
    });
    await r.response;
    await Promise.all(r.waits);
    expect(Object.keys(r.stores[name] ?? {}).sort()).toEqual([
      "/api/books/sample/book.json",
      "/api/books/sample/images/p00.jpg",
    ]);
  });

  it("the same version is not downloaded again", async () => {
    const name = contentCacheName("sample");
    const stores = { [name]: { "/api/books/sample/book.json": new Response(bookJson("1.0.0", "images/p00.jpg")) } };
    const r = await request("/api/books/sample/book.json", "cors", {
      stores,
      fetch: async () => new Response(bookJson("1.0.0", "images/p00.jpg")),
    });
    await r.response;
    await Promise.all(r.waits);
    expect(r.network).toEqual(["/api/books/sample/book.json"]);
  });

  it("a request for the newest copy (header X-Newest-Book, sent by save for offline) goes to the network and is not stored by the worker", async () => {
    const r = await request(
      "/api/books/sample/book.json",
      "cors",
      { fetch: async () => new Response(bookJson("2.0.0")) },
      true,
    );
    expect(await (await r.response)?.text()).toContain('"2.0.0"');
    expect(r.stores[contentCacheName("sample")]).toEqual({});
  });

  it("a page reload (cache mode reload) still opens the cached copy at once: only the header asks for the newest", async () => {
    const stores = { [contentCacheName("sample")]: { "/api/books/sample/book.json": new Response(bookJson("1.0.0")) } };
    const w = loadWorker({ stores, fetch: () => new Promise(() => undefined) });
    let response: Promise<Response> | null = null;
    w.handlers.fetch?.({
      request: {
        method: "GET",
        url: `${ORIGIN}/api/books/sample/book.json`,
        mode: "cors",
        cache: "reload",
        headers: { get: () => null },
      },
      respondWith: (p: Promise<Response>) => {
        response = p;
      },
      waitUntil: () => undefined,
    });
    expect(await (await (response as unknown as Promise<Response>)).text()).toContain('"1.0.0"');
  });
});

describe("service worker: the rest", () => {
  it("precaches /theme-init.js with the shell", async () => {
    const added: string[] = [];
    const w = loadWorker({ added });
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.install?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    expect(added).toContain("/theme-init.js");
  });

  it("answers /theme-init.js cache-first from the shell cache, and fetches it when it is not there", async () => {
    const name = `maccabees-shell-${VERSION}`;
    const stores = { [name]: { "/theme-init.js": new Response("saved") } };
    const hit = await request("/theme-init.js", "no-cors", { stores, fetch: () => new Promise(() => undefined) });
    expect(await (await hit.response)?.text()).toBe("saved");
    expect(hit.network).toEqual([]);
    const miss = await request("/theme-init.js", "no-cors", { fetch: async () => new Response("net") });
    expect(await (await miss.response)?.text()).toBe("net");
    expect(miss.opened).toContain(name);
    expect(Object.keys(miss.stores[name] ?? {})).toEqual(["/theme-init.js"]);
  });

  it("serves /library.html network-first through the shell cache", async () => {
    const name = `maccabees-shell-${VERSION}`;
    const r = await request("/library.html", "navigate", {
      stores: { [name]: { "/index.html": new Response("shell") } },
      fetch: async () => {
        throw new TypeError("offline");
      },
    });
    expect(r.handled).toBe(true);
    expect(r.opened).toEqual([`maccabees-shell-${VERSION}`]);
    // offline with no cached copy of the page: it must not fall back to the shell's /index.html
    await expect(r.response as Promise<Response>).rejects.toThrow("offline and not cached");
    // online: the network answer wins over the cached copy and replaces it under the page's own address
    const online = await request("/library.html", "navigate", {
      stores: { [name]: { "/library.html": new Response("saved"), "/index.html": new Response("shell") } },
      fetch: async () => new Response("net"),
    });
    expect(await (await online.response)?.text()).toBe("net");
    expect(await online.stores[name]?.["/library.html"]?.text()).toBe("net");
    expect(await online.stores[name]?.["/index.html"]?.text()).toBe("shell");
  });

  it("serves /waitlist.html network-first through the shell cache", async () => {
    const stores = { [`maccabees-shell-${VERSION}`]: { "/index.html": new Response("shell") } };
    const r = await request("/waitlist.html", "navigate", {
      stores,
      fetch: async () => {
        throw new TypeError("offline");
      },
    });
    await expect(r.response as Promise<Response>).rejects.toThrow("offline and not cached");
    expect(r.opened).toEqual([`maccabees-shell-${VERSION}`]);
  });

  it("leaves /books/<id>, /sitemap.xml and /robots.txt to the network: nothing opened, nothing cached, even for a navigation", async () => {
    for (const [path, mode] of [
      ["/books/purim", "navigate"],
      ["/books/purim", "cors"],
      ["/sitemap.xml", "cors"],
      ["/robots.txt", "cors"],
    ] as const) {
      const r = await request(path, mode);
      expect(r.handled, path).toBe(false);
      expect(r.opened, path).toEqual([]);
    }
  });

  it("leaves the old static /book/ and /books/<id>/ paths to the network: no book is read from there any more", async () => {
    for (const path of ["/books/sample/book.json", "/books/sample/images/p01.jpg"]) {
      const r = await request(path);
      expect(
        r.opened.some((n) => n.startsWith("book-")),
        path,
      ).toBe(false);
    }
  });

  it("answers an old page's /book/book.json, /images/<name> and /coloring/<name> from /api/books/hanukkah/, never storing them under the old address", async () => {
    const name = contentCacheName("hanukkah");
    const html: Fetch = async () =>
      new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
    const net: Fetch = async (u) =>
      keyOf(u).startsWith("/api/") ? new Response("from-api", { status: 200 }) : html(u);
    for (const [old, now] of [
      ["/book/book.json", "/api/books/hanukkah/book.json"],
      ["/images/p01-85499b.jpg", "/api/books/hanukkah/images/p01-85499b.jpg"],
      ["/coloring/p01.png", "/api/books/hanukkah/coloring/p01.png"],
    ] as const) {
      const r = await request(old, "cors", { fetch: net });
      expect(r.handled, old).toBe(true);
      expect(await (await r.response)?.text(), old).toBe("from-api");
      expect(r.network, old).toEqual([now]);
      expect(Object.keys(r.stores[name] ?? {}), old).toEqual([now]);
      expect(r.stores[`maccabees-content-${VERSION}`], old).toBeUndefined();
      // a copy already saved opens at once, without the network
      const hit = { [name]: { [now]: new Response("saved") } };
      const c = await request(old, "cors", { stores: hit, fetch: () => new Promise(() => undefined) });
      expect(await (await c.response)?.text(), old).toBe("saved");
    }
  });

  it("never stores an HTML answer at a json or picture address, whatever the name", async () => {
    const html: Fetch = async () =>
      new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
    for (const path of [
      "/books/sample/book.json",
      "/other.json",
      "/pic.png",
      "/api/books/sample/images/p01.jpg",
      "/api/books/sample/book.json",
    ]) {
      const r = await request(path, "cors", { fetch: html });
      await r.response;
      await new Promise((x) => setTimeout(x, 5));
      for (const [store, files] of Object.entries(r.stores)) expect(files, `${path} in ${store}`).toEqual({});
    }
  });

  it("activate keeps the current caches and the books' caches, and deletes older maccabees-* and versioned book caches", async () => {
    const keep = [
      `maccabees-shell-${VERSION}`,
      `maccabees-content-${VERSION}`,
      contentCacheName("hanukkah"),
      contentCacheName("sample"),
      "book-x-content-y-content", // a book whose id contains "-content-" is not an old cache
      "unrelated-cache",
    ];
    const drop = ["maccabees-shell-1.0.0", "maccabees-content-1.0.0", "book-sample-content-1.0.0"];
    const stores = Object.fromEntries([...keep, ...drop].map((k) => [k, {}]));
    const w = loadWorker({ stores });
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.activate?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    expect(w.deleted.sort()).toEqual([...drop].sort());
  });

  it("activate moves the old site's offline copy to the new addresses before deleting it", async () => {
    const stores: Record<string, Record<string, Response>> = {
      "maccabees-content-1.3.16": {
        "/book/book.json": new Response(bookJson("1.3.16", "images/p01-85499b.jpg")),
        "/images/p01-85499b.jpg": new Response("pic"),
        "/coloring/p01.png": new Response("col"),
        "/icons/icon-192.png": new Response("icon"),
        "/orders/x/book.json": new Response("private"),
      },
      "book-sample-content-1.3.16": {
        "/books/sample/book.json": new Response(bookJson("1.0.0")),
        "/books/sample/images/p00.jpg": new Response("s"),
      },
    };
    const w = loadWorker({ stores });
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.activate?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    expect(w.deleted.sort()).toEqual(["book-sample-content-1.3.16", "maccabees-content-1.3.16"]);
    expect(Object.keys(stores["book-hanukkah-content"] ?? {}).sort()).toEqual([
      "/api/books/hanukkah/.saved",
      "/api/books/hanukkah/book.json",
      "/api/books/hanukkah/coloring/p01.png",
      "/api/books/hanukkah/images/p01-85499b.jpg",
    ]);
    expect(await stores["book-hanukkah-content"]?.["/api/books/hanukkah/images/p01-85499b.jpg"]?.text()).toBe("pic");
    expect(Object.keys(stores["book-sample-content"] ?? {}).sort()).toEqual([
      "/api/books/sample/.saved",
      "/api/books/sample/book.json",
      "/api/books/sample/images/p00.jpg",
    ]);
  });

  const activate = async (w: ReturnType<typeof loadWorker>) => {
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.activate?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
  };

  it("an old copy missing a picture its book.json names is moved but not marked as saved", async () => {
    const stores: Record<string, Record<string, Response>> = {
      "maccabees-content-1.3.16": {
        "/book/book.json": new Response(bookJson("1.3.16", "images/p01.jpg", "images/p02.jpg")),
        "/images/p01.jpg": new Response("pic"),
      },
    };
    const w = loadWorker({ stores });
    await activate(w);
    const keys = Object.keys(stores["book-hanukkah-content"] ?? {}).sort();
    expect(keys).toEqual(["/api/books/hanukkah/book.json", "/api/books/hanukkah/images/p01.jpg"]);
  });

  it("moves the old copy even when the app version was not raised (same cache name), and keeps that cache", async () => {
    const stores: Record<string, Record<string, Response>> = {
      [`maccabees-content-${VERSION}`]: {
        "/book/book.json": new Response(bookJson("1.0.0", "images/p01.jpg")),
        "/images/p01.jpg": new Response("pic"),
        "/icons/icon-192.png": new Response("icon"),
      },
    };
    const w = loadWorker({ stores });
    await activate(w);
    expect(Object.keys(stores["book-hanukkah-content"] ?? {}).sort()).toEqual([
      "/api/books/hanukkah/.saved",
      "/api/books/hanukkah/book.json",
      "/api/books/hanukkah/images/p01.jpg",
    ]);
    expect(w.deleted).toEqual([]);
    expect(Object.keys(stores[`maccabees-content-${VERSION}`] ?? {})).toHaveLength(3);
  });

  it("never deletes an old cache whose move failed (storage full), and moves it at the next activate", async () => {
    const stores: Record<string, Record<string, Response>> = {
      "maccabees-content-1.3.16": {
        "/book/book.json": new Response(bookJson("1.3.16", "images/p01.jpg")),
        "/images/p01.jpg": new Response("pic"),
      },
      "maccabees-shell-1.3.16": {},
    };
    let full = true;
    const w = loadWorker({ stores, failPut: (p) => full && p.endsWith("p01.jpg") });
    await activate(w);
    expect(w.deleted).toEqual(["maccabees-shell-1.3.16"]); // the shell cache goes, the old copy stays
    expect(Object.keys(stores["maccabees-content-1.3.16"] ?? {})).toHaveLength(2);
    expect(Object.keys(stores["book-hanukkah-content"] ?? {})).not.toContain("/api/books/hanukkah/.saved");
    full = false;
    await activate(w);
    expect(w.deleted).toContain("maccabees-content-1.3.16");
    expect(Object.keys(stores["book-hanukkah-content"] ?? {})).toContain("/api/books/hanukkah/.saved");
  });
});
