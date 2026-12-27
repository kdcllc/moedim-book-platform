// Catalog to reader, end to end on the Vite dev server (create projects): the library lists Hanukkah and a published
// synthetic `sample`; each card opens its reader; the contents drawer leads back. /api/catalog and the sample book's
// files are answered by page.route; nothing leaves localhost.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CatalogEntryView, CatalogListView } from "../../src/create/api-types";

const FIX = join(process.cwd(), "tests/fixtures/books/sample");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

function entry(id: string, title: string, sortOrder: number, bookUrl: string): CatalogEntryView {
  return {
    id,
    title,
    language: "en",
    status: "published",
    sortOrder,
    version: "1.0.0",
    personalizable: false,
    bundle: { kind: "static", bookUrl },
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

async function mockCatalogAndSample(page: Page): Promise<void> {
  const list: CatalogListView = {
    source: "database",
    books: [
      entry("hanukkah", "The Story of Hanukkah", 0, "/book/book.json"),
      entry("sample", "The Sample Lantern", 1, "/books/sample/book.json"),
    ],
  };
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(list) }),
  );
  // Every book comes from /api/books/<id>/: the sample's files from the fixture folder, Hanukkah's from the site's own.
  await page.route("**/api/books/*/**", (route) => {
    const [, id = "", ...rest] = new URL(route.request().url()).pathname.replace("/api/books/", "/").split("/");
    const path = rest.join("/");
    if (path === "book.json") {
      const file =
        id === "sample" ? join(FIX, path) : join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json");
      return route.fulfill({ contentType: "application/json", body: readFileSync(file) });
    }
    return route.fulfill({ contentType: "image/png", body: PNG });
  });
}

test("library to sample reader, back to the library, then to Hanukkah", async ({ page }) => {
  await mockCatalogAndSample(page);
  await page.goto("/library.html");

  const cards = page.locator("a.lib-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("The Story of Hanukkah");
  // waitlist goal: every card, Hanukkah too, opens the reader by its id
  await expect(cards.nth(0)).toHaveAttribute("href", "/?book=hanukkah");
  await expect(cards.nth(1)).toContainText("The Sample Lantern");
  await expect(cards.nth(1)).toHaveAttribute("href", "/?book=sample");

  await cards.nth(1).click();
  await expect(page).toHaveURL(/\/\?book=sample$/);
  await expect(page.locator("#book-title")).toHaveText("The Sample Lantern");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/sample\/images\/p00\.jpg/,
  );

  await page.locator("#btn-toc").click();
  await page.locator("#toc").getByRole("link", { name: "Library" }).click();
  await expect(page).toHaveURL(/\/library\.html$/);
  await expect(cards).toHaveCount(2);

  await cards.nth(0).click();
  // waitlist goal: the Hanukkah card opens "/?book=hanukkah"
  await expect(page).toHaveURL(/\/\?book=hanukkah$/);
  await expect(page.locator("#book-title")).not.toHaveText("The Sample Lantern");
  await expect(page.locator('.page[data-offset="0"] img').first()).toHaveAttribute(
    "src",
    /^\/api\/books\/hanukkah\/images\//,
  );
});
