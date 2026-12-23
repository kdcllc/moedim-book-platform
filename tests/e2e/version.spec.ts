import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const book = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  version?: string;
  publisher?: { name: string; url: string };
  pages: { number: number; image: { file: string }; coloring?: { file: string } }[];
};

// The book's own version (it is stored and published on its own; it no longer follows package.json).
const version = book.version ?? "";

test("the test copy of Hanukkah carries a book version", () => {
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
});

test("the cover names the publisher with a link to its site", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  const link = page.locator('.page[data-offset="0"] .cover-publisher a');
  await expect(page.locator('.page[data-offset="0"] .cover-publisher')).toHaveText("Published by moedim.dev");
  await expect(link).toHaveAttribute("href", "https://moedim.dev");
});

test("the contents drawer shows the version and the publisher", async ({ page }) => {
  await page.goto("/");
  await page.locator("#btn-toc").click();
  const info = page.locator("#toc .book-info");
  await expect(info).toHaveText(`Version ${version} · Published by moedim.dev`);
  await expect(info.locator("a")).toHaveAttribute("href", "https://moedim.dev");
});

test("a book saved offline for an older version of the book is saved again for the new one", async ({ page }) => {
  // A same-origin page that does not start the app: pretend this device saved version 0.0.1.
  await page.goto("/manifest.webmanifest");
  await page.evaluate(() => localStorage.setItem("maccabees.offlineSaved", "0.0.1"));

  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("maccabees.offlineSaved")), { timeout: 30_000 })
    .toBe(version);

  const cached = await page.evaluate(async (name: string) => {
    const cache = await caches.open(name);
    return (await cache.keys()).map((r) => new URL(r.url).pathname);
  }, "book-hanukkah-content");
  expect(cached).toContain("/api/books/hanukkah/book.json");
  const first = book.pages.find((p) => p.number === 1);
  expect(first).toBeDefined();
  expect(cached).toContain(`/api/books/hanukkah/${first?.image.file}`);
  if (first?.coloring) expect(cached).toContain(`/api/books/hanukkah/${first.coloring.file}`);

  await page.locator("#btn-toc").click();
  await expect(page.locator("#offline-status")).toHaveText(
    `The saved book was updated to version ${version}. You can read it without internet.`,
  );
});

test("a device that never saved the book offline downloads nothing extra", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#offline-status")).toHaveText("");
  expect(await page.evaluate(() => localStorage.getItem("maccabees.offlineSaved"))).toBeNull();
});
