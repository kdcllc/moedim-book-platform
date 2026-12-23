// Dev and preview servers only: answers the anonymous GET routes of the books API (`/api/books/<id>/...`) from the
// book folders of this repository, so the reader works without the Functions host. Imported by vite.config.ts at
// config time; it is not part of any build (tests/unit/book-server.test.ts and the dist check pin that).
//
// A book is read from `bookPaths(repoRoot, id)` (Hanukkah: public/book, public/images, public/coloring) and, when
// that has no such file, from `tests/fixtures/books/<id>/`.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bookPaths } from "../book-paths.mjs";

const ROUTE =
  /^\/api\/books\/([a-z0-9][a-z0-9-]{0,39})\/(?:(book\.json)|v\/(\d+\.\d+\.\d+)\/book\.json|(images|coloring)\/([a-z0-9][a-z0-9-]{0,63}\.(?:jpg|png)))$/;
const TYPES = { ".json": "application/json; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png" };

function firstFile(candidates) {
  return candidates.find((f) => existsSync(f)) ?? null;
}

/** The file that answers `pathname` (a path without query), or null. */
export function resolveBookFile(repoRoot, pathname) {
  const m = ROUTE.exec(pathname);
  if (!m) return null;
  const [, id, current, version, folder, name] = m;
  const paths = bookPaths(repoRoot, id);
  const fixture = join(repoRoot, "tests", "fixtures", "books", id);
  if (current) return firstFile([paths.bookFile, join(fixture, "book.json")]);
  if (version) {
    // Only the version the folder holds exists: a stored version is immutable, so other numbers are 404.
    const file = firstFile([paths.bookFile, join(fixture, "book.json")].filter((f) => bookVersion(f) === version));
    return file;
  }
  const dir = folder === "images" ? paths.imagesDir : paths.coloringDir;
  return firstFile([join(dir, name), join(fixture, folder, name)]);
}

function bookVersion(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** A connect middleware: GET `/api/books/*` is answered here (404 when unknown), everything else goes on. */
export function createBookMiddleware(repoRoot) {
  return (req, res, next) => {
    const url = req.url ?? "";
    if (!url.startsWith("/api/books/")) return next();
    if (req.method !== "GET") return next();
    const pathname = url.split("?")[0] ?? url;
    const file = resolveBookFile(repoRoot, pathname);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!file) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("not found");
      return;
    }
    const ext = file.slice(file.lastIndexOf("."));
    res.statusCode = 200;
    res.setHeader("Content-Type", TYPES[ext] ?? "application/octet-stream");
    res.setHeader(
      "Cache-Control",
      pathname.endsWith("/book.json") && !pathname.includes("/v/") ? "no-cache" : "public, max-age=31536000, immutable",
    );
    res.end(readFileSync(file));
  };
}

/** The Vite plugin: serve and preview, placed before the wizard's API plugin. */
export function bookServerPlugin() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // Nothing is returned: a function returned from these hooks would be run again after the other middlewares.
  const mount = (server) => {
    server.middlewares.use(createBookMiddleware(repoRoot));
  };
  return { name: "book-api-files", configureServer: mount, configurePreviewServer: mount };
}
