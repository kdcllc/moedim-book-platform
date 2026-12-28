import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIX = join(process.cwd(), "tests/fixtures/books/sample");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function routeSample(page: Page): Promise<void> {
  await page.route("**/api/books/sample/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/books/sample/", "");
    if (path === "book.json")
      return route.fulfill({ contentType: "application/json", body: readFileSync(join(FIX, path)) });
    return route.fulfill({ contentType: path.endsWith(".png") ? "image/png" : "image/jpeg", body: PNG });
  });
}

const indicator = (page: Page) => page.locator("#page-indicator");

test("/?book=sample shows the sample book with pictures under /api/books/sample/", async ({ page }) => {
  await routeSample(page);
  await page.goto("/?book=sample");
  await expect(page.locator("#book-title")).toHaveText("The Sample Lantern");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/sample\/images\/p00\.jpg/,
  );
});

test("/ opens the catalog's first published book, by sort order", async ({ page }) => {
  await routeSample(page);
  const entry = (id: string, sortOrder: number) => ({ id, title: id, status: "published", sortOrder });
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: { source: "database", books: [entry("hanukkah", 2), entry("sample", 1)] } }),
  );
  await page.goto("/");
  await expect(page.locator("#book-title")).toHaveText("The Sample Lantern");
});

test("/ falls back to the default book when the catalog request fails", async ({ page }) => {
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 500, body: "" }));
  await page.goto("/");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/hanukkah\/images\//,
  );
});

test("/ still shows the Hanukkah book", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#book-title")).not.toHaveText("The Sample Lantern");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/hanukkah\/images\//,
  );
  await page.goto("/?book=hanukkah");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/hanukkah\/images\//,
  );
});

for (const id of ["nope", "BAD!"]) {
  test(`/?book=${id} shows the not-found message without a console error`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.route("**/api/books/nope/**", (route) => route.fulfill({ status: 404, body: "" }));
    await page.goto(`/?book=${encodeURIComponent(id)}`);
    await expect(page.getByRole("heading", { name: "This book was not found." })).toBeVisible();
    await expect(page.locator(".notice-links a")).toHaveAttribute("href", "/");
    await expect(page.locator("#book-title")).not.toHaveText("The Story of Hanukkah");
    await expect(page).not.toHaveTitle("The Story of Hanukkah");
    expect(pageErrors).toEqual([]);
    // the only console error allowed is the browser's own line for the 404 on the book file
    expect(
      errors.filter((e) => !/^Failed to load resource: the server responded with a status of 404/.test(e)),
    ).toEqual([]);
  });
}

test("/?book=sample with a file that is not a book shows the not-found message", async ({ page }) => {
  await page.route("**/api/books/sample/book.json", (route) =>
    route.fulfill({ contentType: "application/json", body: "{}" }),
  );
  await page.goto("/?book=sample");
  await expect(page.getByRole("heading", { name: "This book was not found." })).toBeVisible();
});

test("two books keep separate reading positions", async ({ page }) => {
  await routeSample(page);
  await page.goto("/?book=sample");
  await expect(indicator(page)).toHaveText("Cover");
  await page.keyboard.press("ArrowRight");
  await expect(indicator(page)).not.toHaveText("Cover");
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("maccabees.page")));
  expect(keys).toEqual(["maccabees.page.book.sample"]);
  await page.goto("/");
  await expect(indicator(page)).toHaveText("Cover");
  await page.goto("/?book=sample");
  await expect(indicator(page)).not.toHaveText("Cover");
});

test("the default build's contents drawer has no Library link", async ({ page }) => {
  await page.goto("/");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await expect(page.locator('#toc a[href="/library.html"]')).toHaveCount(0);
});
