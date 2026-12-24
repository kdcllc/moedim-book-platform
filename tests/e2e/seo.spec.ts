// What the reader tells search engines: a private page (?order= or ?share=) says noindex before anything is drawn, a catalog
// book names its own address and description. Synthetic books only; the API is answered by page.route.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ORDER_ID, routeOrder } from "./fixtures/order-book";

const SAMPLE = readFileSync(join(process.cwd(), "tests/fixtures/books/sample/book.json"));
const TOKEN = `${"aB3_-".repeat(7)}xyz`;
const robots = (page: Page) => page.locator('meta[name="robots"]');
const canonical = (page: Page) => page.locator('link[rel="canonical"]');

test("a ?order= page has a robots noindex tag", async ({ context, page }) => {
  await routeOrder(context);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect(robots(page)).toHaveAttribute("content", "noindex");
  await expect(canonical(page)).toHaveCount(0);
});

test("a ?share= page has the tag before the book has even been asked for (nothing is drawn yet)", async ({ page }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  let asked = false;
  await page.route(`**/api/share/${TOKEN}/book/**`, async (route) => {
    asked = true;
    await held;
    await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.goto(`/?share=${TOKEN}`, { waitUntil: "commit" });
  await expect.poll(() => asked).toBe(true);
  await expect(robots(page)).toHaveAttribute("content", "noindex");
  await expect(page.locator("#stage .page")).toHaveCount(0);
  release();
});

test("a catalog book names its own /books/<id> address and describes itself from its first story page", async ({
  page,
}) => {
  await page.route("**/api/books/sample/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/books/sample/", "");
    return path === "book.json"
      ? route.fulfill({ contentType: "application/json", body: SAMPLE })
      : route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/?book=sample");
  await expect(page.locator("#book-title")).toHaveText("The Sample Lantern");
  const origin = new URL(page.url()).origin;
  await expect(canonical(page)).toHaveAttribute("href", `${origin}/books/sample`);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    "Pip found a lantern and carried it home.",
  );
  await expect(robots(page)).toHaveCount(0);
});

test("/ (Hanukkah) names /books/hanukkah as its address", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  const origin = new URL(page.url()).origin;
  await expect(canonical(page)).toHaveAttribute("href", `${origin}/books/hanukkah`);
  await expect(robots(page)).toHaveCount(0);
});
