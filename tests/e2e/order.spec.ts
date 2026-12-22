import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DEDICATION, foundation, ORDER_ID, routeOrder, TITLE_LINE } from "./fixtures/order-book";

const { version } = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };
const LAST_FOUNDATION = foundation.pages.length - 1;
// highest story page number (the dedication is unnumbered)
const LAST_NUMBER = Math.max(...foundation.pages.map((p) => p.number));

const cover = (page: Page) => page.locator('.page[data-offset="0"]');
const indicator = (page: Page) => page.locator("#page-indicator");

async function ordersInCaches(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const r of await cache.keys()) {
        const path = new URL(r.url).pathname;
        if (path.startsWith("/orders/")) out.push(`${name} ${path}`);
      }
    }
    return out;
  });
}

test("the order cover shows the title line and a Dedication page follows it", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  await expect(cover(page).locator("p.cover-title-line")).toHaveText(TITLE_LINE);
  await expect(page).toHaveTitle(new RegExp(TITLE_LINE));

  await page.keyboard.press("ArrowRight");
  await expect(cover(page).locator("h2")).toHaveText("Dedication");
  await expect(cover(page).locator(".dedication-text")).toHaveText(DEDICATION);
  // the dedication is unnumbered
  await expect(indicator(page)).toHaveText("Dedication");
  await expect(page.locator("body > p[role=status].sr-only")).toHaveText("Dedication");
  await page.keyboard.press("ArrowRight");
  await expect(indicator(page)).toHaveText(`Page 1 of ${LAST_NUMBER}`);
  // screen readers hear the page number and title
  const title1 = (foundation.pages.find((p) => p.number === 1) as unknown as { title: string }).title;
  await expect(page.locator("body > p[role=status].sr-only")).toHaveText(`Page 1 of ${LAST_NUMBER}: ${title1}`);
});

test("a dedication with markup is shown as text", async ({ context, page }) => {
  await routeOrder(context, { dedication: "For <b>x</b> and family" });
  await page.goto(`/?order=${ORDER_ID}#p=dedication`);
  const text = cover(page).locator(".dedication-text");
  await expect(text).toHaveText("For <b>x</b> and family");
  await expect(text.locator("b")).toHaveCount(0);
});

test("the contents drawer lists the Dedication", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  await page.locator("#btn-toc").click();
  const items = page.locator("#toc-list li");
  await expect(items).toHaveCount(foundation.pages.length + 1);
  await expect(items.nth(1).getByText("Dedication", { exact: true })).toHaveCount(1);
  await expect(items.nth(1).locator(".toc-num")).toHaveText("");
  await expect(items.nth(0).locator(".toc-num")).toHaveText("");
  await expect(items.nth(2).locator(".toc-num")).toHaveText("1");
});

test("the order and the foundation keep separate reading positions across reloads", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto("/#p=3");
  await expect(indicator(page)).toHaveText("Page 3 of " + LAST_FOUNDATION);

  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  await page.keyboard.press("ArrowRight");
  await expect(indicator(page)).toHaveText("Dedication");
  await page.keyboard.press("ArrowRight");
  // dedication is view 1, story page 1 is view 2
  await expect(indicator(page)).toHaveText(`Page 1 of ${LAST_NUMBER}`);

  await page.goto("/");
  await expect(indicator(page)).toHaveText("Page 3 of " + LAST_FOUNDATION);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText(`Page 1 of ${LAST_NUMBER}`);

  const keys = await page.evaluate(() => [
    localStorage.getItem("maccabees.page"),
    localStorage.getItem("maccabees.page.test-order"),
  ]);
  expect(keys).toEqual(["3", "1"]);
});

test("an invalid order id loads the foundation book", async ({ context, page }) => {
  const served = await routeOrder(context);
  await page.goto("/?order=../x");
  await expect(indicator(page)).toHaveText("Cover");
  await expect(cover(page).locator("p.cover-title-line")).toHaveCount(0);
  await page.locator("#btn-toc").click();
  await expect(page.locator("#btn-offline")).toBeVisible();
  await page.locator("#btn-toc-close").click();
  await page.keyboard.press("ArrowRight");
  await expect(cover(page).locator("h2")).not.toHaveText("Dedication");
  expect(served).toEqual([]);
});

test("a missing order shows an error that names the order id", async ({ context, page }) => {
  await context.route("**/orders/missing-order/book.json", (route) =>
    route.fulfill({ status: 404, body: "not found" }),
  );
  await page.goto("/?order=missing-order");
  await expect(page.locator("#stage .loading")).toContainText("missing-order");
  await expect(page.locator("#stage .loading")).toContainText("could not be opened");
});

test("Save for offline is hidden for the order and visible for the foundation", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await expect(page.locator("#btn-offline")).toBeHidden();

  await page.goto("/");
  await expect(indicator(page)).toHaveText("Cover");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#btn-offline")).toBeVisible();
});

test("the foundation book has no title line and no dedication page", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto("/");
  await expect(indicator(page)).toHaveText("Cover");
  await expect(cover(page).locator("p.cover-title-line")).toHaveCount(0);
  await page.locator("#btn-toc").click();
  const items = page.locator("#toc-list li");
  await expect(items).toHaveCount(foundation.pages.length);
  await expect(page.locator("#toc-list").getByText("Dedication", { exact: true })).toHaveCount(0);
});

test("#p=dedication survives a reload", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto(`/?order=${ORDER_ID}#p=dedication`);
  await expect(cover(page).locator(".dedication-text")).toHaveText(DEDICATION);
  await page.reload();
  await expect(cover(page).locator(".dedication-text")).toHaveText(DEDICATION);
  expect(new URL(page.url()).hash).toBe("#p=dedication");
  expect(new URL(page.url()).search).toBe(`?order=${ORDER_ID}`);
});

test("the service worker never caches anything under /orders/", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto("/");
  await expect(indicator(page)).toHaveText("Cover");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);

  // Page 4 shows the order picture, so both the book and the picture are requested.
  await page.goto(`/?order=${ORDER_ID}#p=4`);
  await expect(cover(page).locator("img").first()).toHaveJSProperty("complete", true);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /\/orders\/test-order\/images\/page-04\.png$/,
  );
  await page.waitForTimeout(500);
  expect(await ordersInCaches(page)).toEqual([]);
  // the cache API did work for the foundation's shell, so the check above is meaningful
  expect((await page.evaluate(() => caches.keys())).length).toBeGreaterThan(0);
});

test("opening an order does not re-save the book for a device saved at an older version", async ({ context, page }) => {
  await routeOrder(context);
  const OLD = "0.0.1";

  // Precondition: the foundation book DOES re-save when the record is older.
  await page.goto("/manifest.webmanifest");
  await page.evaluate((v: string) => localStorage.setItem("maccabees.offlineSaved", v), OLD);
  await page.goto("/");
  await expect(indicator(page)).toHaveText("Cover");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("maccabees.offlineSaved")), { timeout: 30_000 })
    .toBe(version);

  // The order book leaves the record alone and caches nothing under /orders/.
  await page.evaluate((v: string) => localStorage.setItem("maccabees.offlineSaved", v), OLD);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  await page.waitForTimeout(2000);
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved"))).toBe(OLD);
  expect(await ordersInCaches(page)).toEqual([]);
});
