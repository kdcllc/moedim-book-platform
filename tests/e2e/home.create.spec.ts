// The dev-site home ("/"): the waiting list, then the published books; and where the make-a-book links go.
// /api/catalog and /api/auth/me are answered by page.route where a test needs them. Synthetic data only.
import { expect, type Page, test } from "@playwright/test";

const book = (id: string, title: string) => ({
  id,
  title,
  language: "en",
  status: "published",
  sortOrder: 1,
  version: "1.0.0",
  personalizable: false,
  bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const catalog = (page: Page) =>
  page.route("**/api/catalog", (route) =>
    route.fulfill({
      json: {
        source: "database",
        books: [book("hanukkah", "The Story of Hanukkah"), book("sample", "The Sample Lantern")],
      },
    }),
  );
const signedIn = (page: Page) =>
  page.route("**/api/auth/me", (route) => route.fulfill({ json: { email: "person@example.com" } }));

const answeredMe = (page: Page) => page.waitForResponse("**/api/auth/me");
const coverLink = (page: Page) =>
  page.locator('.page[data-offset="0"]').getByRole("link", { name: "Make your own family book" });

test("shows the waiting list first, then the books, which link to the reader", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  const email = page.getByLabel("Email", { exact: true });
  const heading = page.getByRole("heading", { level: 2, name: "Read a book now" });
  await expect(email).toBeVisible();
  await expect(heading).toBeVisible();
  const cards = page.locator("a.lib-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute("href", "/?book=hanukkah");
  await expect(cards.nth(1)).toHaveAttribute("href", "/?book=sample");
  // DOM order
  const formFirst = await email.evaluate((input) => {
    const h = [...document.querySelectorAll("h2")].find((n) => n.textContent === "Read a book now");
    return !!h && !!(input.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(formFirst).toBe(true);
  // visual order
  const form = await page.getByRole("button", { name: "Join the waiting list" }).boundingBox();
  const list = await heading.boundingBox();
  expect(form && list && form.y + form.height <= list.y).toBe(true);
});

test("the hero follows the catalog's sort order", async ({ page }) => {
  const books = [book("hanukkah", "The Story of Hanukkah"), { ...book("sample", "The Sample Lantern"), sortOrder: 0 }];
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/catalog", async (route) => {
    await held;
    await route.fulfill({ json: { source: "database", books } });
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Read the books" })).toHaveAttribute("href", "/library.html");
  release();
  await expect(page.getByRole("link", { name: "Read The Sample Lantern" })).toHaveAttribute("href", "/?book=sample");
});

test("/?book=hanukkah opens the reader, not the home page", async ({ page }) => {
  await page.goto("/?book=hanukkah");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect(page.getByRole("heading", { name: "Read a book now" })).toHaveCount(0);
});

test("a catalog that cannot be read still offers the first book", async ({ page }) => {
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "not json" }),
  );
  await page.goto("/");
  await expect(page.getByText("The books could not be listed.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Read the first book" })).toHaveAttribute("href", "/?book=hanukkah");
});

test("signed out, the home header has no 'Make a book'", async ({ page }) => {
  await catalog(page);
  const me = answeredMe(page);
  await page.goto("/");
  expect((await me).ok()).toBe(false);
  await expect(page.locator("a.lib-card")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Make a book" })).toHaveCount(0);
});

test("signed in, the home header has 'Make a book' to the wizard", async ({ page }) => {
  await catalog(page);
  await signedIn(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Make a book" })).toHaveAttribute("href", "/create.html");
});

test("signed out, the cover's make link goes to the waiting list", async ({ page }) => {
  const me = answeredMe(page);
  await page.goto("/?book=hanukkah");
  await me;
  await expect(coverLink(page)).toHaveAttribute("href", "/waitlist.html");
});

test("signed in, the cover's make link goes to the wizard", async ({ page }) => {
  await signedIn(page);
  await page.goto("/?book=hanukkah");
  await expect(coverLink(page)).toHaveAttribute("href", "/create.html");
});

test("signed out, the home header offers 'Sign in' back to the home page", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in.html?next=%2F");
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
});

test("signed in, the account menu shows the person and signs out", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        email: "person@example.com",
        profile: { name: "Pat", heardFrom: null, place: null, updatesOptIn: false, updatedAt: "2026-01-01T00:00:00Z" },
        needsProfile: false,
      },
    }),
  );
  await page.route("**/api/admin/me", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  let loggedOut = false;
  await page.route("**/api/auth/logout", (route) => {
    loggedOut = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/");
  const menu = page.locator(".site-menu-who strong");
  await page.locator("summary.site-account-button").click();
  await expect(menu).toHaveText("Pat");
  await expect(page.getByText("person@example.com")).toBeVisible();
  await expect(page.getByRole("link", { name: "My family books" })).toHaveAttribute("href", "/create.html");
  await expect(page.getByRole("link", { name: "About you" })).toHaveAttribute("href", "/sign-in.html?about=1");
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();
  await page.locator("summary.site-account-button").click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/signed-out.html");
  expect(loggedOut).toBe(true);
});

test("an admin sees the Admin link in the account menu", async ({ page }) => {
  await catalog(page);
  await signedIn(page);
  await page.route("**/api/admin/me", (route) => route.fulfill({ json: { email: "person@example.com" } }));
  await page.goto("/");
  await page.locator("summary.site-account-button").click();
  await expect(page.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin.html");
});
