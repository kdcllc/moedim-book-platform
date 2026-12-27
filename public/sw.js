/* Service worker: makes the book installable and readable offline.
   Vite gives app code hashed names under /assets/, so those are cached as they load.
   VERSION is "version" from package.json, written in by the build (vite.config.ts).
   To make every device drop its saved copy and fetch the book again, raise that version
   (npm version patch; CI does it on every pull request that has not raised it) and deploy.
   Open pages notice the new worker, offer a reload, and re-save the book if it was saved offline. Do this when you replace a picture or coloring page that keeps
   its file name, or change index.html, the icons or this file. */
const VERSION = "__APP_VERSION__";
const SHELL_CACHE = `maccabees-shell-${VERSION}`;
const CONTENT_CACHE = `maccabees-content-${VERSION}`; // icons and other small files of the app itself
// Every book is read from /api/books/<id>/ and keeps one cache, book-<id>-content (contentCacheName in src/books.ts;
// tests/unit/sw-cache.test.ts pins the two together). It has no app version in its name: pool pictures never change
// under a name, and a saved book is refreshed when the book's own version changes, not the app's.
const BOOK_ID = "[a-z0-9][a-z0-9-]{0,39}";
const PICTURE = "[a-z0-9][a-z0-9-]{0,63}\\.(?:jpg|png)";
// The only /api/ paths that are ever cached: anonymous book answers. Orders, shares, admin and sign-in are never matched.
const API_BOOK = new RegExp(`^/api/books/(${BOOK_ID})/(?:book\\.json|v/\\d+\\.\\d+\\.\\d+/book\\.json|(?:images|coloring)/${PICTURE})$`);
const OLD_BOOK_CACHE = new RegExp(`^book-(${BOOK_ID})-content-\\d+\\.\\d+\\.\\d+$`);
const PICTURE_FILE = new RegExp(`^(?:images|coloring)/${PICTURE}$`);
const bookCache = id => `book-${id}-content`;
// A book the reader saved ("Save for offline") has this entry in its cache, written last: only such a copy is kept whole
// (pictures included) when a new version comes out. A book that was only opened keeps nothing but its book.json.
const savedMarker = id => `/api/books/${id}/.saved`;

const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/theme-init.js"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    migrateOldCopies()
      .catch(() => []) // nothing could be moved: every old copy stays, and the next activate tries again
      .then(moved => caches.keys().then(keys => Promise.all(keys
        .filter(k => isOldCopy(k) ? moved.includes(k) : k.startsWith("maccabees-") && k !== SHELL_CACHE && k !== CONTENT_CACHE)
        .map(k => caches.delete(k)))))
      .then(() => self.clients.claim())
      // Tell open pages which version now serves them, so they can offer a reload.
      .then(() => self.clients.matchAll({ type: "window" }))
      .then(list => list.forEach(c => c.postMessage({ type: "activated", version: VERSION })))
  );
});

// An old site's content cache: it may hold a copy of a book that has to be moved before the cache is deleted.
const isOldCopy = key => OLD_BOOK_CACHE.test(key) || (key.startsWith("maccabees-content-") && key !== CONTENT_CACHE);

// The old site kept /book/book.json and /images/<name> in maccabees-content-<version> (and other books under /books/<id>/ in
// book-<id>-content-<version>). Those files move to the new addresses, so a device that saved the book keeps reading it
// offline right after the update, without a blank page.
function oldToNew(id, path) {
  const m = id === "hanukkah" ? [null, path] : new RegExp(`^/books/${id}(/.*)$`).exec(path);
  const rest = m && m[1];
  if (!rest) return null;
  if (rest === "/book/book.json" || (id !== "hanukkah" && rest === "/book.json")) return `/api/books/${id}/book.json`;
  const file = rest.replace(/^\//, "");
  return PICTURE_FILE.test(file) ? `/api/books/${id}/${file}` : null;
}

// Returns the names of the old caches whose books were moved completely (those are safe to delete). A cache that fails
// half way is neither deleted nor marked saved; the next activate tries again. The old Hanukkah entries also sit in
// the current maccabees-content-<version> cache when the app version was not raised, so that one is read too (and kept).
async function migrateOldCopies() {
  const moved = [];
  for (const key of await caches.keys()) {
    const old = OLD_BOOK_CACHE.exec(key);
    const id = old ? old[1] : key.startsWith("maccabees-content-") ? "hanukkah" : null;
    if (!id) continue;
    try {
      const from = await caches.open(key);
      const to = await caches.open(bookCache(id));
      let json = null;
      for (const req of await from.keys()) {
        const target = oldToNew(id, new URL(req.url).pathname);
        if (!target) continue;
        const res = await from.match(req);
        if (!res || res.status !== 200) continue;
        if (target.endsWith("/book.json")) json = await res.clone().json().catch(() => null);
        if (!(await to.match(target))) await to.put(target, res);
      }
      // The old copy counts as saved only when every picture its book.json names was there.
      if (json && Array.isArray(json.pages) && (await hasAllPictures(from, to, id, json))) {
        await to.put(savedMarker(id), new Response(String(json.version || "")));
      }
      moved.push(key);
    } catch {
      /* partial or out of room: leave this old cache alone */
    }
  }
  return moved;
}

async function hasAllPictures(from, to, id, book) {
  for (const file of pictureFiles(book)) {
    if (!(await to.match(`/api/books/${id}/${file}`))) return false;
  }
  return true;
}

function pictureFiles(book) {
  const out = [];
  for (const page of book.pages) {
    for (const file of [page.image && page.image.file, page.coloring && page.coloring.file]) {
      if (typeof file === "string" && PICTURE_FILE.test(file)) out.push(file);
    }
  }
  return out;
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Order pictures can be redrawn under the same name, and orders are private and not saved offline: leave them to the network.
  if (url.pathname.startsWith("/orders/")) return;
  // A page of the old site that is still open when this worker takes over asks for the old addresses. They are answered
  // from the book's cache or from /api/books/hanukkah/, never from the site's own files (there are none), and never stored under
  // their old address. Any other name under them takes the generic rules below, which never store an HTML answer at a picture address.
  if (url.pathname === "/book/book.json" || /^\/(?:images|coloring)\//.test(url.pathname)) {
    const target = oldToNew("hanukkah", url.pathname);
    if (target) {
      if (target.endsWith("/book.json")) event.respondWith(bookJson(event, "hanukkah", target));
      else event.respondWith(cacheFirst(target, bookCache("hanukkah")));
      return;
    }
  }
  // Anonymous book answers are kept for offline reading; nothing else under /api/ ever is.
  const book = API_BOOK.exec(url.pathname);
  if (book) {
    const id = book[1];
    if (!url.pathname.endsWith("/book.json") || url.pathname.includes("/v/")) event.respondWith(cacheFirst(req, bookCache(id)));
    else event.respondWith(bookJson(event, id));
    return;
  }
  // The search-engine pages come from the API and change with the catalog: always the network, never a cached copy (and so never a waiting screen).
  if (url.pathname.startsWith("/books/") || url.pathname === "/sitemap.xml" || url.pathname === "/robots.txt") return;
  // The wizard, the API and the sign-in paths are private, change under the same name and are not the offline shell: leave them to the network.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/.auth/") || url.pathname === "/create.html" || url.pathname === "/create" || url.pathname === "/signed-out.html" || url.pathname === "/sign-in.html" || url.pathname === "/admin.html" || url.pathname === "/admin") return;

  if (url.pathname === "/library.html" || url.pathname === "/waitlist.html") {
    event.respondWith(networkFirst(req, SHELL_CACHE)); // the catalog and waiting-list pages: network first, the cached copy offline
  } else if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, SHELL_CACHE, "/index.html"));
  } else if (url.pathname.endsWith(".json")) {
    event.respondWith(networkFirst(req, CONTENT_CACHE));
  } else if (url.pathname === "/theme-init.js") {
    event.respondWith(cacheFirst(req, SHELL_CACHE)); // precached with the shell, renewed with the app version
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(req, SHELL_CACHE)); // hashed names never change
  } else if (/\.(webp|png|jpe?g|avif|svg)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(req, CONTENT_CACHE));
  }
});

// An answer that is a web page must never be kept under the address of a book, a picture or a JSON file: a host that
// falls back to index.html for a missing file answers 200 with HTML there.
const DATA_ADDRESS = /\.(?:json|webp|png|jpe?g|avif|svg)$/i;
const storable = (req, res) => {
  const type = res.headers && res.headers.get && res.headers.get("content-type");
  const path = new URL(typeof req === "string" ? req : req.url, location.origin).pathname;
  return !(type && /text\/html/i.test(type) && DATA_ADDRESS.test(path));
};

async function networkFirst(req, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok && storable(req, res)) cache.put(fallbackUrl || req, res.clone());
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
  if (res.status === 200 && storable(req, res)) cache.put(req, res.clone());
  return res;
}

// book.json: a cached copy opens at once, and is refreshed from the network in the background (the new version shows at the
// next open); a book that is not cached is read from the network and kept. A request that asks for the newest copy
// (header X-Newest-Book: 1, sent by "Save for offline") goes to the network and is not stored here; the page stores it once
// every picture of it is saved. The cache mode cannot say this: a page reload makes every request "reload".
async function bookJson(event, id, target) {
  const req = target || event.request;

  const cache = await caches.open(bookCache(id));
  const hit = await cache.match(req, { ignoreSearch: true });
  if (!target && req.headers && req.headers.get("x-newest-book") === "1") {
    try {
      return await fetch(req);
    } catch (err) {
      if (hit) return hit;
      throw err;
    }
  }
  if (hit) {
    if (event.waitUntil) event.waitUntil(refreshBook(cache, id, req, hit.clone()));
    return hit;
  }
  const res = await fetch(req);
  if (res.status === 200 && storable(req, res)) cache.put(req, res.clone());
  return res;
}

// A new version of a book that was only opened replaces its book.json at once: an online reader always gets the newest
// version, and nothing else is downloaded. A saved book (marker) is kept whole: the new book.json replaces the old one only
// when every picture of it is stored; any failure leaves the old copy alone.
async function refreshBook(cache, id, req, hit) {
  const reqUrl = typeof req === "string" ? req : req.url;
  try {
    const res = await fetch(reqUrl, { cache: "no-cache" });
    if (res.status !== 200) return;
    const fresh = await res.clone().json().catch(() => null);
    const old = await hit.clone().json().catch(() => null);
    if (!fresh || !Array.isArray(fresh.pages) || (old && old.version === fresh.version)) return;
    if (!(await cache.match(savedMarker(id)))) {
      await cache.put(reqUrl, res);
      // Pictures the new book.json no longer names are dropped, now that it is stored.
      const named = pictureFiles(fresh).map(f => `/api/books/${id}/${f}`);
      for (const r of await cache.keys()) {
        const path = new URL(r.url).pathname;
        if (/\/(images|coloring)\//.test(path) && !named.includes(path)) await cache.delete(r);
      }
      return;
    }
    const keep = [];
    for (const file of pictureFiles(fresh)) {
      const url = `/api/books/${id}/${file}`;
      keep.push(url);
      if (await cache.match(url)) continue;
      const pic = await fetch(url);
      if (pic.status !== 200) return;
      await cache.put(url, pic);
    }
    await cache.put(reqUrl, res);
    await cache.put(savedMarker(id), new Response(String(fresh.version || "")));
    for (const r of await cache.keys()) {
      const path = new URL(r.url).pathname;
      if (/\/(images|coloring)\//.test(path) && !keep.includes(path)) await cache.delete(r);
    }
  } catch {
    /* offline or failed: the saved copy stays */
  }
}
