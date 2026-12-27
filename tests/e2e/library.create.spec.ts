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
      entry("test-book", "Test Book & Co", { coverImage: "/books/test-book/images/p00-1a2b3c4d.jpg" }),
    ],
  };
  const seen = await mock(page, 200, JSON.stringify(list));
  await page.goto("/library.html");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // waitlist goal: the link is named "Home" ("/" is the dev-site home)
  const home = page.getByRole("link", { name: "Home" });
  await expect(home).toHaveAttribute("href", "/");
  const box = await home.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  const cards = page.locator("a.lib-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("The Story of Hanukkah");
  await expect(cards.nth(0)).toContainText("A light in the dark");
  await expect(cards.nth(0)).toContainText("5-9");
  // waitlist goal: every card, Hanukkah too, opens the reader by its id
  await expect(cards.nth(0)).toHaveAttribute("href", "/?book=hanukkah");
  await expect(cards.nth(1)).toHaveAttribute("href", "/?book=test-book");
  await expect(cards.nth(1).locator("img")).toHaveAttribute("alt", /Test Book & Co/);
  // the cover is addressed from the book id and the picture name, even when the record still holds a static path
  await expect(cards.nth(1).locator("img")).toHaveAttribute("src", "/api/books/test-book/images/p00-1a2b3c4d.jpg");
  // each book also has an ordinary link to its own page (the one search engines list)
  await expect(page.getByRole("link", { name: "About Test Book & Co" })).toHaveAttribute("href", "/books/test-book");
  await expect(page.getByRole("link", { name: "About The Story of Hanukkah" })).toHaveAttribute(
    "href",
    "/books/hanukkah",
  );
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
    // A server error is waited out for two minutes first (the API may be waking up): a fake clock skips the wait.
    if (status >= 500) await page.clock.install();
    await mock(page, status, body);
    await page.goto("/library.html");
    if (status >= 500) {
      await expect(page.getByRole("status")).toHaveText("Waking up the library. This can take a minute.");
      for (let i = 0; i < 30; i++) {
        await page.clock.runFor(5000);
        await page.waitForTimeout(20);
      }
    }
    await expect(page.getByText("The library could not be loaded. Try again later.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    // waitlist goal: the link is named "Home"
    await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(errors).toEqual([]);
  });
}

test("a first server error is retried by itself and the list appears with no click", async ({ page }) => {
  await page.clock.install();
  let calls = 0;
  await page.route("**/api/catalog", (route) => {
    calls++;
    if (calls === 1) return route.fulfill({ status: 500, body: "Backend call failure" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ source: "database", books: [entry("good-book", "Good Book")] }),
    });
  });
  await page.goto("/library.html");
  await expect(page.getByRole("status")).toHaveText("Waking up the library. This can take a minute.");
  await page.clock.runFor(5000);
  await expect(page.locator("a.lib-card")).toHaveCount(1);
  expect(calls).toBe(2);
});
