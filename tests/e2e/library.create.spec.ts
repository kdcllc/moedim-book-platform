// The library page (/library.html) against the Vite dev server (create projects). /api/catalog is answered by page.route;
// nothing leaves localhost. Synthetic books only.
import { expect, type Page, test } from "@playwright/test";
import type { CatalogEntryView, CatalogListView } from "../../src/create/api-types";

function entry(id: string, title: string, extra: Partial<CatalogEntryView> = {}): CatalogEntryView {
  return {
    id,
    title,
    language: "en",
    status: "published",
    sortOrder: 1,
    version: "1.0.0",
    personalizable: false,
    bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

async function mock(page: Page, status: number, body: string): Promise<string[]> {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await page.route("**/api/catalog", (route) => route.fulfill({ status, contentType: "application/json", body }));
  return seen;
}

test("lists the books in order with links and no auth call", async ({ page }) => {
  const list: CatalogListView = {
    source: "database",
    books: [
      entry("hanukkah", "The Story of Hanukkah", { subtitle: "A light in the dark", ages: "5-9" }),
      entry("test-book", "Test Book & Co", { coverImage: "/books/test-book/cover.webp" }),
    ],
  };
  const seen = await mock(page, 200, JSON.stringify(list));
  await page.goto("/library.html");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const home = page.getByRole("link", { name: "Back to the story" });
  await expect(home).toHaveAttribute("href", "/");
  const box = await home.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  const cards = page.locator("a.lib-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("The Story of Hanukkah");
  await expect(cards.nth(0)).toContainText("A light in the dark");
  await expect(cards.nth(0)).toContainText("5-9");
  await expect(cards.nth(0)).toHaveAttribute("href", "/");
  await expect(cards.nth(1)).toHaveAttribute("href", "/?book=test-book");
  await expect(cards.nth(1).locator("img")).toHaveAttribute("alt", /Test Book & Co/);
  expect(seen.some((p) => p.startsWith("/api/auth/") || p.startsWith("/.auth/"))).toBe(false);
  expect(new URL(page.url()).pathname).toBe("/library.html");
});

test("empty list says there are no books yet", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const seen = await mock(page, 200, JSON.stringify({ source: "database", books: [] }));
  await page.goto("/library.html");
  await expect(page.getByText("No books yet.")).toBeVisible();
  expect(errors).toEqual([]);
  expect(seen.some((p) => p.startsWith("/api/auth/") || p.startsWith("/.auth/"))).toBe(false);
});

test("skips entries without an id or title", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const list = { source: "database", books: [{ subtitle: "no id or title" }, entry("good-book", "Good Book")] };
  await mock(page, 200, JSON.stringify(list));
  await page.goto("/library.html");
  const cards = page.locator("a.lib-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Good Book");
  await expect(page.getByText("undefined")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("shows no books yet when every entry is bad", async ({ page }) => {
  await mock(page, 200, JSON.stringify({ source: "database", books: [{ id: 5 }, null] }));
  await page.goto("/library.html");
  await expect(page.getByText("No books yet.")).toBeVisible();
});

for (const [name, status, body] of [
  ["server error", 500, "{}"],
  ["bad JSON", 200, "not json"],
] as const) {
  test(`${name} shows the could-not-load message with a link home`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await mock(page, status, body);
    await page.goto("/library.html");
    await expect(page.getByText("The library could not be loaded. Try again later.")).toBeVisible();
    await expect(page.getByRole("link", { name: /story/i })).toHaveAttribute("href", "/");
    expect(errors).toEqual([]);
  });
}
