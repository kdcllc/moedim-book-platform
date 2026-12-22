import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { contentCacheName } from "../../src/books";

const VERSION = "9.9.9";
const source = readFileSync(join(__dirname, "../../public/sw.js"), "utf8").replace("__APP_VERSION__", VERSION);

type Handler = (e: Record<string, unknown>) => void;

function loadWorker(existingKeys: string[] = []) {
  const handlers: Record<string, Handler> = {};
  const opened: string[] = [];
  const deleted: string[] = [];
  const caches = {
    keys: async () => existingKeys,
    delete: async (k: string) => void deleted.push(k),
    open: async (name: string) => {
      opened.push(name);
      return { put: async () => undefined, match: async () => undefined, addAll: async () => undefined };
    },
  };
  const self = {
    addEventListener: (t: string, h: Handler) => {
      handlers[t] = h;
    },
    clients: { claim: async () => undefined, matchAll: async () => [] },
  };
  const ctx = Object.fromEntries([
    ["self", self],
    ["caches", caches],
    ["location", { origin: "http://x.test" }],
    ["fetch", async () => new Response("ok")],
    ["URL", URL],
    ["Response", Response],
    ["Error", Error],
  ]);
  vm.runInNewContext(source, ctx);
  return { handlers, opened, deleted };
}

async function request(path: string, mode = "cors") {
  const w = loadWorker();
  let handled = false;
  w.handlers.fetch?.({
    request: { method: "GET", url: `http://x.test${path}`, mode },
    respondWith: (p: Promise<unknown>) => {
      handled = true;
      void p.catch(() => undefined);
    },
  });
  await new Promise((r) => setTimeout(r, 5));
  return { handled, opened: w.opened };
}

describe("service worker caches", () => {
  it("caches a catalog book's json and pictures in the cache name src/books.ts gives", async () => {
    for (const path of ["/books/sample/book.json", "/books/sample/images/p01.jpg", "/books/sample/coloring/p01.png"]) {
      const r = await request(path);
      expect(r.handled, path).toBe(true);
      expect(r.opened, path).toEqual([contentCacheName("sample", VERSION)]);
    }
  });

  it("keeps the foundation book's cache name and ignores ids that do not match", async () => {
    expect(contentCacheName("hanukkah", VERSION)).toBe(`maccabees-content-${VERSION}`);
    expect((await request("/book/book.json")).opened).toEqual([`maccabees-content-${VERSION}`]);
    // a bad id is not a catalog book: it behaves like any other request (the general content cache), never a book-* cache
    expect((await request("/books/BAD!/book.json")).opened).toEqual([`maccabees-content-${VERSION}`]);
    expect((await request("/books/-x/images/a.jpg")).opened).toEqual([`maccabees-content-${VERSION}`]);
  });

  it("serves /library.html network-first through the shell cache", async () => {
    const r = await request("/library.html", "navigate");
    expect(r.handled).toBe(true);
    expect(r.opened).toEqual([`maccabees-shell-${VERSION}`]);
  });

  it("activate keeps the current caches and deletes older maccabees-* and book-*-content-* ones", async () => {
    const keep = [
      `maccabees-shell-${VERSION}`,
      contentCacheName("hanukkah", VERSION),
      contentCacheName("sample", VERSION),
      "unrelated-cache",
    ];
    const drop = ["maccabees-shell-1.0.0", "maccabees-content-1.0.0", "book-sample-content-1.0.0"];
    const w = loadWorker([...keep, ...drop]);
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.activate?.({
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    expect(w.deleted.sort()).toEqual([...drop].sort());
  });
});
