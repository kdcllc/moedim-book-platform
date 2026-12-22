// Family book wizard: mounts the local API on the Vite dev server (npm run dev) and nowhere else.
// The handler and the runners are imported inside configureServer with a runtime specifier, so
// `vite build` and `vite preview` never load them (no API code, sharp or SDK in dist/).
//
//   FAMILY_UX_FAKE=1        use the fake runner (no network, no spend)
//   FAMILY_UX_ROOT=<dir>    with the fake runner: the folder that holds family-test/, orders-work/ and
//                           public/ (default: this repository); its public/orders/<id>/ is also served at /orders/<id>/

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;

export function createApiPlugin() {
  return {
    name: "family-wizard-api",
    apply: "serve",
    configureServer(server) {
      const here = dirname(fileURLToPath(import.meta.url));
      const repo = resolve(here, "..", "..");
      const fake = process.env.FAMILY_UX_FAKE === "1";
      const root = fake && process.env.FAMILY_UX_ROOT ? resolve(process.env.FAMILY_UX_ROOT) : repo;
      const load = (specifier) => import(new URL(specifier, import.meta.url).href);

      const ready = (async () => {
        const server_ = await load("./server.mjs");
        const runner = fake
          ? (await load("./fake-runner.mjs")).createFakeRunner({ repoRoot: root })
          : (await load("./runner.mjs")).createProcessRunner({ repoRoot: repo });
        return { api: server_.createApiHandler({ repoRoot: root, runner }), lib: server_ };
      })();
      ready.catch(() => {
        /* reported on the first request */
      });

      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? "";
        const isApi = url.startsWith("/api/");
        const isOrder =
          fake && Boolean(process.env.FAMILY_UX_ROOT) && req.method === "GET" && url.startsWith("/orders/");
        if (!isApi && !isOrder) return next();
        let loaded;
        try {
          loaded = await ready;
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: `the wizard API could not start: ${e?.message ?? e}` }));
          return;
        }
        if (isApi) return loaded.api(req, res, next);
        // /orders/<id>/book.json and /orders/<id>/images|coloring/<name> from the fake root
        const { isLocalRequest, serveFile, imageType, inside } = loaded.lib;
        const parts = new URL(url, "http://localhost").pathname.split("/").slice(2).map(decodeURIComponent);
        const [id, ...rest] = parts;
        const ok =
          id &&
          ORDER_ID.test(id) &&
          rest.length >= 1 &&
          rest.length <= 2 &&
          rest.every((p) => FILE_NAME.test(p) && !p.includes(".."));
        if (!ok || !isLocalRequest(req)) return next();
        const base = join(root, "public", "orders", id);
        const file = resolve(base, ...rest);
        const type =
          rest.length === 1 && rest[0] === "book.json"
            ? "application/json"
            : rest.length === 2 && ["images", "coloring"].includes(rest[0])
              ? imageType(rest[1])
              : null;
        if (!type || !inside(base, file) || !serveFile(res, file, type)) return next();
      });
    },
  };
}
