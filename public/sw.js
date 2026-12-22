/* Service worker: makes the book installable and readable offline.
   Vite gives app code hashed names under /assets/, so those are cached as they load.
   VERSION is "version" from package.json, written in by the build (vite.config.ts).
   To make every device drop its saved copy and fetch the book again, raise that version
   (npm version patch; CI does it on every pull request that has not raised it) and deploy.
   Open pages notice the new worker, offer a reload, and re-save the book if it was saved offline. Do this when you replace a picture or coloring page that keeps
   its file name, or change index.html, the icons or this file. */
const VERSION = "__APP_VERSION__";
const SHELL_CACHE = `maccabees-shell-${VERSION}`;
const CONTENT_CACHE = `maccabees-content-${VERSION}`; // same name as contentCacheName("hanukkah", ...) in src/books.ts ("Save the whole book")
// Catalog books live under /books/<id>/ and keep their own content cache, book-<id>-content-<VERSION>
// (contentCacheName in src/books.ts; tests/unit/sw-cache.test.ts pins the two together).
const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BOOK_CACHE_PART = /^book-[a-z0-9][a-z0-9-]{0,39}-content-/;
const bookPath = pathname => {
  const m = /^\/books\/([^/]+)\//.exec(pathname);
  return m && BOOK_ID.test(m[1]) ? m[1] : null;
};

const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(k => (k.startsWith("maccabees-") && k !== SHELL_CACHE && k !== CONTENT_CACHE)
          || (BOOK_CACHE_PART.test(k) && !k.endsWith(`-content-${VERSION}`)))
        .map(k => caches.delete(k))))
      .then(() => self.clients.claim())
      // Tell open pages which version now serves them, so they can offer a reload.
      .then(() => self.clients.matchAll({ type: "window" }))
      .then(list => list.forEach(c => c.postMessage({ type: "activated", version: VERSION })))
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Order pictures can be redrawn under the same name, and orders are private and not saved offline: leave them to the network.
  if (url.pathname.startsWith("/orders/")) return;
  // The wizard, the API and the sign-in paths are private, change under the same name and are not the offline shell: leave them to the network.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/.auth/") || url.pathname === "/create.html" || url.pathname === "/create" || url.pathname === "/signed-out.html" || url.pathname === "/sign-in.html" || url.pathname === "/admin.html" || url.pathname === "/admin") return;

  const bookId = bookPath(url.pathname);
  if (url.pathname === "/library.html") {
    event.respondWith(networkFirst(req, SHELL_CACHE)); // the catalog page: network first, the cached copy offline
  } else if (bookId && url.pathname.endsWith(".json")) {
    event.respondWith(networkFirst(req, `book-${bookId}-content-${VERSION}`));
  } else if (bookId && /\.(webp|png|jpe?g|avif|svg)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(req, `book-${bookId}-content-${VERSION}`));
  } else if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, SHELL_CACHE, "/index.html"));
  } else if (url.pathname.endsWith(".json")) {
    event.respondWith(networkFirst(req, CONTENT_CACHE));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(req, SHELL_CACHE)); // hashed names never change
  } else if (/\.(webp|png|jpe?g|avif|svg)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(req, CONTENT_CACHE));
  }
});

async function networkFirst(req, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok) cache.put(fallbackUrl || req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(fallbackUrl || req, { ignoreSearch: true });
    if (hit) return hit;
    throw new Error("offline and not cached");
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
