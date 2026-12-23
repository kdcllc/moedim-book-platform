// The dev and preview middleware for /api/books/*: answers from bookPaths, falls back to tests/fixtures/books/<id>/,
// and is never part of a build. No network; real files of this repository.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no type declarations
import { bookServerPlugin, createBookMiddleware, resolveBookFile } from "../../scripts/dev/book-server.mjs";

const root = process.cwd();
const sample = JSON.parse(readFileSync(join(root, "tests/fixtures/books/sample/book.json"), "utf8")) as {
  version: string;
};
const hanukkah = JSON.parse(readFileSync(join(root, "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
  version: string;
};

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  passed: boolean;
}

function ask(url: string, method = "GET"): Answer {
  const out: Answer = { status: 0, headers: {}, body: Buffer.alloc(0), passed: false };
  const res = {
    statusCode: 0,
    setHeader: (k: string, v: string) => {
      out.headers[k.toLowerCase()] = v;
    },
    end: (b?: string | Buffer) => {
      out.status = res.statusCode;
      out.body = Buffer.from(b ?? "");
    },
  };
  createBookMiddleware(root)({ url, method }, res, () => {
    out.passed = true;
  });
  return out;
}

describe("book-server middleware", () => {
  it("answers Hanukkah from its own folders and a fixture book from tests/fixtures/books/<id>/", () => {
    const h = ask("/api/books/hanukkah/book.json");
    expect(h.status).toBe(200);
    expect(JSON.parse(h.body.toString()).version).toBe(hanukkah.version);
    const s = ask("/api/books/sample/book.json");
    expect(s.status).toBe(200);
    expect(JSON.parse(s.body.toString()).version).toBe(sample.version);
    expect(s.headers["cache-control"]).toBe("no-cache");
    expect(s.headers["content-type"]).toContain("application/json");
    expect(s.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("serves pictures and coloring pages, immutable, from the book's folder or the fixture", () => {
    const p = ask("/api/books/sample/images/p01.jpg");
    expect(p.status).toBe(200);
    expect(p.headers["content-type"]).toBe("image/jpeg");
    expect(p.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    const c = ask("/api/books/sample/coloring/p01.png?x=1");
    expect(c.status).toBe(200);
    expect(c.headers["content-type"]).toBe("image/png");
    const page = JSON.parse(readFileSync(join(root, "tests/fixtures/books/hanukkah/book.json"), "utf8")).pages[1];
    const file = page.image.file as string;
    expect(ask(`/api/books/hanukkah/${file}`).status).toBe(200);
  });

  it("serves a version only when the folder holds that version, immutable", () => {
    const ok = ask(`/api/books/sample/v/${sample.version}/book.json`);
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(ask("/api/books/sample/v/9.9.9/book.json").status).toBe(404);
  });

  it("answers 404 for a missing book or picture, a bad name and any other path below /api/books/", () => {
    for (const url of [
      "/api/books/nope/book.json",
      "/api/books/sample/images/missing.jpg",
      "/api/books/sample/images/P01.jpg",
      "/api/books/sample/images/..%2fbook.json",
      "/api/books/sample/draft/images/p01.jpg",
      "/api/books/sample/pool/art/images/p01.jpg",
      "/api/books/sample/",
      "/api/books/",
      "/api/books/BAD/book.json",
    ]) {
      const a = ask(url);
      expect(a.status, url).toBe(404);
      expect(a.passed, url).toBe(false);
    }
  });

  it("lets everything else go on: other paths and every method but GET", () => {
    for (const [url, method] of [
      ["/api/catalog", "GET"],
      ["/api/orders/x/book/book.json", "GET"],
      ["/book/book.json", "GET"],
      ["/api/books/sample/book.json", "POST"],
      ["/api/books/sample/book.json", "DELETE"],
      ["/api/books/sample/book.json", "PUT"],
    ] as const) {
      const a = ask(url, method);
      expect(a.passed, `${method} ${url}`).toBe(true);
      expect(a.status, `${method} ${url}`).toBe(0);
    }
  });

  it("resolveBookFile never leaves the book folders", () => {
    expect(resolveBookFile(root, "/api/books/sample/images/../../../package.json")).toBeNull();
    expect(resolveBookFile(root, "/api/books/sample/book.json")).toContain("tests/fixtures/books/sample/book.json");
  });
});

describe("the middleware is not in any build, and runs before the wizard API", () => {
  const config = readFileSync(join(root, "vite.config.ts"), "utf8");
  it("vite.config.ts lists it before the wizard plugin and serves it in dev and preview", () => {
    expect(config.indexOf("bookServerPlugin()")).toBeGreaterThan(-1);
    expect(config.indexOf("bookServerPlugin()")).toBeLessThan(config.indexOf("createApiPlugin()"));
    const plugin = bookServerPlugin();
    expect(typeof plugin.configureServer).toBe("function");
    expect(typeof plugin.configurePreviewServer).toBe("function");
    expect(plugin.apply).toBeUndefined();
    // the hooks must return nothing (a returned function would run as a late hook and break the preview server)
    const used: unknown[] = [];
    const server = { middlewares: { use: (fn: unknown) => used.push(fn) } };
    expect(plugin.configureServer(server)).toBeUndefined();
    expect(plugin.configurePreviewServer(server)).toBeUndefined();
    expect(used).toHaveLength(2);
  });
  it("no source file of the app imports it", () => {
    for (const f of ["src/main.ts", "src/data.ts", "src/books.ts", "src/library/main.ts"])
      expect(readFileSync(join(root, f), "utf8"), f).not.toContain("book-server");
  });
});
