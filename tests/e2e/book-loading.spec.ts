// The built reader (preview server, service worker active) loads every book from /api/books/<id>/: waiting for a
// cold API, 404s, saved copies, offline reading, a new version, base pictures of family books and the caches.
// The preview server answers /api/books/* from tests/fixtures/books/ (scripts/dev/book-server.mjs); tests override it
// with context.route, which also catches the service worker's own requests. Synthetic books only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { buildFixtureBook, ORDER_ID, PNG_BYTES } from "./fixtures/order-book";

const sample = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/sample/book.json"), "utf8")) as {
  version: string;
  pages: { number: number; image: { file: string }; coloring?: { file: string } }[];
};
const SAMPLE_JSON = "**/api/books/sample/book.json";
const TOKEN = `${"aB3_-".repeat(7)}xyz`;
const title = (page: Page) => page.locator("#book-title");

/** Lets a page with a fake clock run forward in 5 s steps, giving each answer real time to arrive. */
async function runClock(page: Page, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 5000) {
    await page.clock.runFor(Math.min(5000, left));
    await page.waitForTimeout(30);
  }
}

/** A page the service worker controls and that has cached the sample book (json and the pictures shown). */
async function openWithWorker(page: Page, url = "/?book=sample"): Promise<void> {
  await page.goto(url);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(title(page)).toHaveText("The Sample Lantern");
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await (await caches.open("book-sample-content")).keys()).map((r) => new URL(r.url).pathname),
      ),
    )
    .toEqual(expect.arrayContaining(["/api/books/sample/book.json", "/api/books/sample/images/p00.jpg"]));
}

test("a first 500 answer is retried by itself, with the waking line announced and no click", async ({
  context,
  page,
}) => {
  await page.clock.install();
  let calls = 0;
  await context.route(SAMPLE_JSON, (route) => {
    calls++;
    if (calls === 1) return route.fulfill({ status: 500, body: "Backend call failure" });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(sample) });
  });
  await page.goto("/?book=sample");
  const line = page.locator("#stage .loading");
  await expect(line).toHaveAttribute("role", "status");
  await expect(line).toHaveText("Waking up the library. This can take a minute.");
  await runClock(page, 5000);
  await expect(title(page)).toHaveText("The Sample Lantern");
  expect(calls).toBe(2);
});

test("two minutes of failures end with a Try again button that works", async ({ context, page }) => {
  await page.clock.install();
  let up = false;
  let calls = 0;
  await context.route(SAMPLE_JSON, (route) => {
    calls++;
    if (up) return route.fulfill({ contentType: "application/json", body: JSON.stringify(sample) });
    return route.fulfill({ status: 503, body: "Backend call failure" });
  });
  await page.goto("/?book=sample");
  await runClock(page, 125_000);
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await expect(page.locator("#stage .loading")).toHaveAttribute("role", "alert");
  const failedCalls = calls;
  expect(failedCalls).toBeGreaterThan(20);
  await runClock(page, 30_000); // it has given up: no more requests by itself
  expect(calls).toBe(failedCalls);
  await retry.click();
  await expect(page.locator("#stage .loading")).toHaveAttribute("role", "status"); // no longer an alert
  up = true;
  await runClock(page, 10_000);
  await expect(title(page)).toHaveText("The Sample Lantern");
});

test("a 404 is never retried", async ({ context, page }) => {
  await page.clock.install();
  let calls = 0;
  await context.route("**/api/books/nope/book.json", (route) => {
    calls++;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/?book=nope");
  await expect(page.getByRole("heading", { name: "This book was not found." })).toBeVisible();
  await runClock(page, 30_000);
  expect(calls).toBe(1);
});

test("a saved book opens within 2 s while the API hangs, and while it is down", async ({ context, page }) => {
  await openWithWorker(page);
  await context.route("**/api/books/sample/**", () => new Promise(() => undefined)); // never answers
  const started = Date.now();
  await page.reload();
  await expect(title(page)).toHaveText("The Sample Lantern", { timeout: 2000 });
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveJSProperty("complete", true);
  expect(Date.now() - started).toBeLessThan(2500);

  await context.unroute("**/api/books/sample/**");
  await context.route("**/api/books/sample/**", (route) => route.abort("connectionrefused"));
  await page.reload();
  await expect(title(page)).toHaveText("The Sample Lantern", { timeout: 2000 });
});

test("after Save for offline the book reads with no network, pictures and coloring page included", async ({
  context,
  page,
}) => {
  await openWithWorker(page);
  await page.locator("#btn-toc").click();
  await page.locator("#btn-offline").click();
  await expect(page.locator("#offline-status")).toHaveText(
    "The whole book is saved, coloring pages too. You can read it without internet.",
  );
  const saved = await page.evaluate(async () =>
    (await (await caches.open("book-sample-content")).keys()).map((r) => new URL(r.url).pathname).sort(),
  );
  expect(saved).toEqual([
    "/api/books/sample/.saved",
    "/api/books/sample/book.json",
    "/api/books/sample/coloring/p01.png",
    "/api/books/sample/images/p00.jpg",
    "/api/books/sample/images/p01.jpg",
  ]);
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved.sample"))).toBe(sample.version);

  await context.setOffline(true);
  await page.reload();
  await expect(title(page)).toHaveText("The Sample Lantern");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveJSProperty("complete", true);
  expect(
    await page
      .locator('.page[data-offset="0"] img')
      .first()
      .evaluate((i: HTMLImageElement) => i.naturalWidth),
  ).toBeGreaterThan(0);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#page-indicator")).toHaveText("Page 1 of 1");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveJSProperty("complete", true);
  await page.locator("#btn-coloring").click();
  await expect(page.locator(".sheet-img")).toHaveJSProperty("complete", true);
});

test("a new version of the book is saved whole before it replaces the saved one", async ({ context, page }) => {
  await openWithWorker(page);
  await page.locator("#btn-toc").click();
  await page.locator("#btn-offline").click();
  await expect(page.locator("#offline-status")).toContainText("The whole book is saved");

  const next = structuredClone(sample);
  next.version = "1.0.1";
  next.pages.push({ number: 2, image: { file: "images/p02.jpg" } } as never);
  let pictureStatus = 503;
  await context.route("**/api/books/sample/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/book.json"))
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(next) });
    if (path.endsWith("/p02.jpg"))
      return pictureStatus === 200
        ? route.fulfill({ contentType: "image/jpeg", body: PNG_BYTES })
        : route.fulfill({ status: pictureStatus, body: "" });
    return route.fallback();
  });
  const savedJson = () =>
    page.evaluate(async () => {
      const hit = await (await caches.open("book-sample-content")).match("/api/books/sample/book.json");
      return hit ? ((await hit.json()) as { version: string }).version : null;
    });

  // the new picture cannot be had: the saved copy stays the old, whole one
  await page.reload();
  await expect(title(page)).toHaveText("The Sample Lantern");
  await page.waitForTimeout(500);
  expect(await savedJson()).toBe("1.0.0");

  // now it can: the next open still shows the saved copy, and the new one is stored behind it
  pictureStatus = 200;
  await page.reload();
  await expect.poll(savedJson).toBe("1.0.1");
  const keys = await page.evaluate(async () =>
    (await (await caches.open("book-sample-content")).keys()).map((r) => new URL(r.url).pathname),
  );
  expect(keys).toContain("/api/books/sample/images/p02.jpg");
  await page.reload(); // the new version shows at this open
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc .book-info")).toContainText("Version 1.0.1");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("maccabees.offlineSaved.sample"))).toBe("1.0.1");
});

test("no order, share, admin or sign-in answer is ever put into a cache", async ({ context, page }) => {
  const order = buildFixtureBook({ orderId: ORDER_ID });
  await context.route(`**/orders/${ORDER_ID}/book.json`, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(order) }),
  );
  await context.route(`**/orders/${ORDER_ID}/images/page-04.png`, (route) =>
    route.fulfill({ contentType: "image/png", body: PNG_BYTES }),
  );
  await context.route(`**/api/share/${TOKEN}/book/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/book.json"))
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(order) });
    return route.fulfill({ contentType: "image/png", body: PNG_BYTES });
  });
  await context.route("**/api/orders/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(order) }),
  );
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  for (const url of [`/?order=${ORDER_ID}`, `/?share=${TOKEN}`, "/?book=sample", "/"]) {
    await page.goto(url);
    await expect(page.locator("#page-indicator")).toHaveText("Cover");
    await page.keyboard.press("ArrowRight");
  }
  // requests the page and the worker could make for private paths
  await page.evaluate(async (t) => {
    for (const u of ["/api/orders/test-order/book/book.json", `/api/share/${t}/book/book.json`, "/api/me", "/.auth/me"])
      await fetch(u).catch(() => undefined);
  }, TOKEN);
  const urls = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys())
      for (const r of await (await caches.open(name)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  expect(urls.length).toBeGreaterThan(0);
  for (const u of urls) {
    expect(u, u).not.toMatch(/^\/orders\//);
    expect(u, u).not.toContain(TOKEN);
    if (u.startsWith("/api/")) expect(u, u).toMatch(/^\/api\/books\/[a-z0-9-]+\//);
  }
});

test("an order and a shared book take their base pictures from the base book's pool", async ({ context, page }) => {
  const order = {
    ...structuredClone(sample),
    personalization: {
      orderId: ORDER_ID,
      baseBook: "sample",
      foundationVersion: "1.0.0",
      createdAt: "2026-01-01T00:00:00Z",
      people: [],
      pages: [],
    },
  };
  order.pages[1] = { ...order.pages[1], image: { file: `orders/${ORDER_ID}/images/page-01.png` } } as never;
  await context.route(`**/orders/${ORDER_ID}/book.json`, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(order) }),
  );
  await context.route(`**/api/share/${TOKEN}/book/book.json`, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(order) }),
  );
  await context.route(`**/orders/${ORDER_ID}/images/page-01.png`, (route) =>
    route.fulfill({ contentType: "image/png", body: PNG_BYTES }),
  );
  await context.route(`**/api/share/${TOKEN}/book/images/page-01.png`, (route) =>
    route.fulfill({ contentType: "image/png", body: PNG_BYTES }),
  );
  for (const [url, own] of [
    [`/?order=${ORDER_ID}`, `/orders/${ORDER_ID}/images/page-01.png`],
    [`/?share=${TOKEN}`, `/api/share/${TOKEN}/book/images/page-01.png`],
  ] as const) {
    await page.goto(url);
    await expect(page.locator("#page-indicator")).toHaveText("Cover");
    const cover = page.locator('.page[data-offset="0"] img').first();
    await expect(cover).toHaveAttribute("src", "/api/books/sample/images/p00.jpg");
    await expect(cover).toHaveJSProperty("complete", true);
    expect(await cover.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator('.page[data-offset="1"] img').first()).toHaveAttribute("src", own);
  }
});

test("a picture that fails is asked for twice more, then a Reload button is offered", async ({ context, page }) => {
  await page.clock.install();
  let asked = 0;
  let broken = true;
  await context.route("**/api/books/sample/images/p00.jpg", (route) => {
    asked++;
    return broken ? route.fulfill({ status: 503, body: "" }) : route.fallback();
  });
  await page.goto("/?book=sample");
  await expect(title(page)).toHaveText("The Sample Lantern");
  await runClock(page, 10_000);
  const reload = page.getByRole("button", { name: "Reload picture" });
  await expect(reload).toBeVisible();
  expect(asked).toBeGreaterThanOrEqual(3);
  const askedBefore = asked;
  await runClock(page, 30_000); // it has given up: no more requests by itself
  expect(asked).toBe(askedBefore);
  broken = false;
  await reload.click();
  await expect(reload).toBeHidden();
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveJSProperty("complete", true);
  expect(
    await page
      .locator('.page[data-offset="0"] img')
      .first()
      .evaluate((i: HTMLImageElement) => i.naturalWidth),
  ).toBeGreaterThan(0);
});

test("the old site's offline copy moves to the new addresses and keeps the reading position", async ({ page }) => {
  // A same-origin file that does not start the worker: leave what the old site kept, then open the reader.
  await page.goto("/manifest.webmanifest");
  const book = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
    pages: { number: number; image: { file: string } }[];
  };
  const first = book.pages.find((p) => p.number === 1)?.image.file ?? "";
  await page.evaluate(
    async ([file, json]) => {
      const cache = await caches.open("maccabees-content-0.0.1");
      await cache.put("/book/book.json", new Response(json));
      await cache.put(`/${file}`, new Response("old picture"));
      localStorage.setItem("maccabees.page", "3");
    },
    [first, JSON.stringify(book)] as [string, string],
  );
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText(`Page 3 of ${book.pages.length - 1}`);
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain("maccabees-content-0.0.1");
  const moved = await page.evaluate(async () =>
    (await (await caches.open("book-hanukkah-content")).keys()).map((r) => new URL(r.url).pathname),
  );
  expect(moved).toContain("/api/books/hanukkah/book.json");
});

/** The sample book at 1.0.1 with one more picture (p02), served by a route that counts what is asked for. */
async function publishNext(context: BrowserContext): Promise<string[]> {
  const next = structuredClone(sample);
  next.version = "1.0.1";
  next.pages.push({ number: 2, image: { file: "images/p02.jpg" } } as never);
  const asked: string[] = [];
  await context.route("**/api/books/sample/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    asked.push(path);
    if (path.endsWith("/book.json"))
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(next) });
    if (path.endsWith("/p02.jpg")) return route.fulfill({ contentType: "image/jpeg", body: PNG_BYTES });
    return route.fallback();
  });
  return asked;
}

const savedVersion = (page: Page) =>
  page.evaluate(async () => {
    const hit = await (await caches.open("book-sample-content")).match("/api/books/sample/book.json");
    return hit ? ((await hit.json()) as { version: string }).version : null;
  });

test("a device that only opened the book gets the new book.json at once and downloads no picture", async ({
  context,
  page,
}) => {
  await openWithWorker(page);
  const asked = await publishNext(context);
  await page.reload();
  await expect.poll(() => savedVersion(page)).toBe("1.0.1");
  await page.reload();
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc .book-info")).toContainText("Version 1.0.1");
  await page.waitForTimeout(500);
  expect(asked.filter((p) => p.endsWith("/p02.jpg"))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved.sample"))).toBeNull();
});

test("a device that saved the book downloads the new picture before it switches to the new version", async ({
  context,
  page,
}) => {
  await openWithWorker(page);
  await page.locator("#btn-toc").click();
  await page.locator("#btn-offline").click();
  await expect(page.locator("#offline-status")).toContainText("The whole book is saved");
  const asked = await publishNext(context);
  await page.reload();
  await expect.poll(() => savedVersion(page)).toBe("1.0.1");
  expect(asked.filter((p) => p.endsWith("/p02.jpg")).length).toBeGreaterThan(0);
});

test("a storage failure while saving ends in a plain message and leaves no saved marker", async ({ page }) => {
  await openWithWorker(page);
  await page.evaluate(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = function (req: RequestInfo | URL, res: Response) {
      if (String(typeof req === "string" ? req : req instanceof Request ? req.url : req).endsWith("/book.json"))
        return Promise.reject(new DOMException("full", "QuotaExceededError"));
      return put.call(this, req, res);
    };
  });
  await page.locator("#btn-toc").click();
  await page.locator("#btn-offline").click();
  await expect(page.locator("#offline-status")).toContainText("could not be saved");
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved.sample"))).toBeNull();
  expect(
    await page.evaluate(
      async () => (await (await caches.open("book-sample-content")).match("/api/books/sample/.saved")) !== undefined,
    ),
  ).toBe(false);
});

test("the moved old copy opens offline with the reading position kept", async ({ context, page }) => {
  const book = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
    pages: { number: number; image: { file: string }; coloring?: { file: string } }[];
  };
  const files = book.pages.flatMap((p) => [p.image.file, p.coloring?.file ?? ""]).filter(Boolean);
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    async ([json, list]) => {
      const cache = await caches.open("maccabees-content-0.0.1");
      await cache.put("/book/book.json", new Response(json));
      for (const f of list) await cache.put(`/${f}`, new Response("old picture"));
      localStorage.setItem("maccabees.page", "3");
    },
    [JSON.stringify({ ...book, title: "Moved Copy" }), files] as [string, string[]],
  );
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain("maccabees-content-0.0.1");
  await page.reload(); // a load the worker controls, so the app files are kept too
  await expect(page.locator("#book-title")).toHaveText("Moved Copy");
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#book-title")).toHaveText("Moved Copy");
  await expect(page.locator("#page-indicator")).toHaveText(`Page 3 of ${book.pages.length - 1}`);
});

test("running out of space while saving the pictures shows the out-of-space message", async ({ page }) => {
  await openWithWorker(page);
  await page.evaluate(async () => {
    await (await caches.open("book-sample-content")).delete("/api/books/sample/images/p01.jpg");
    const put = Cache.prototype.put;
    Cache.prototype.put = function (req: RequestInfo | URL, res: Response) {
      if (String(typeof req === "string" ? req : req instanceof Request ? req.url : req).includes("/images/"))
        return Promise.reject(new DOMException("full", "QuotaExceededError"));
      return put.call(this, req, res);
    };
  });
  await page.locator("#btn-toc").click();
  await page.locator("#btn-offline").click();
  await expect(page.locator("#offline-status")).toContainText("out of space");
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved.sample"))).toBeNull();
});

test("while another book loads, the page header and tab title say moedim.dev books, never a book", async ({
  context,
  page,
}) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(SAMPLE_JSON, async (route) => {
    await held;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(sample) });
  });
  await page.goto("/?book=sample", { waitUntil: "commit" });
  await expect(title(page)).toHaveText("moedim.dev books");
  await expect(page).toHaveTitle("moedim.dev books");
  release();
  await expect(title(page)).toHaveText("The Sample Lantern");

  const other = await context.newPage();
  await other.route("**/api/**", () => undefined);
  await other.goto(`/?share=${TOKEN}`, { waitUntil: "commit" });
  await expect(title(other)).toHaveText("moedim.dev books");
  await expect(other).toHaveTitle("moedim.dev books");
  await other.close();
});
