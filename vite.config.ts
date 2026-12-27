import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { createApiPlugin } from "./scripts/create-api/vite-plugin.mjs";
// @ts-expect-error plain .mjs dev script, no type declarations (its file is not in any build)
import { bookServerPlugin } from "./scripts/dev/book-server.mjs";

// The one version of the app: "version" in package.json. It names the offline caches, so raising it
// (npm version patch) makes every device drop its saved copy and fetch the book again.
const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;

/** public/sw.js is copied as-is, so the version is written into the built copy afterwards. */
function serviceWorkerVersion(): Plugin {
  let outDir = "dist";
  return {
    name: "service-worker-version",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const file = join(outDir, "sw.js");
      const text = readFileSync(file, "utf8");
      if (!text.includes("__APP_VERSION__")) throw new Error("public/sw.js has no __APP_VERSION__ placeholder");
      writeFileSync(file, text.replaceAll("__APP_VERSION__", version));
      // Orders are private to one family: a build never publishes them, even if public/orders/ exists locally.
      rmSync(join(outDir, "orders"), { recursive: true, force: true });
    },
  };
}

// Everything in public/ (book text, pictures, coloring pages, icons, service worker,
// Azure config) is copied to dist/ as-is. src/ is bundled with hashed file names.
export default defineConfig({
  base: "/",
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  // bookServerPlugin answers /api/books/* from the repository (dev and preview only, imported here, never bundled); it comes before the wizard API.
  plugins: [serviceWorkerVersion(), bookServerPlugin(), createApiPlugin()],
  build: {
    outDir: "dist",
    target: "es2022",
    assetsInlineLimit: 0,
    // VITE_CREATE=1 (the dev site only) also builds the family-book wizard page.
    ...(process.env.VITE_CREATE === "1"
      ? {
          rollupOptions: {
            input: {
              main: "index.html",
              create: "create.html",
              signedOut: "signed-out.html",
              signIn: "sign-in.html",
              admin: "admin.html",
              library: "library.html",
              waitlist: "waitlist.html",
            },
          },
        }
      : {}),
  },
  server: {
    port: 5173,
  },
});
