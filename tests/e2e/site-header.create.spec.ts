// The shared site header on "/", /create.html and /admin.html. Dev server; the APIs are mocked and nothing leaves
// localhost. Synthetic people only.
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

const me = (page: Page, status: number, json: unknown) =>
  page.route("**/api/auth/me", (route) => route.fulfill({ status, json }));

const signedIn = (page: Page) =>
  me(page, 200, {
    email: "pat@example.com",
    profile: { name: "Pat", heardFrom: null, place: null, updatesOptIn: false, updatedAt: "2026-01-01T00:00:00Z" },
    needsProfile: false,
  });

const notAdmin = (page: Page) =>
  page.route("**/api/admin/me", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));

/** Opens `url` and waits until the sign-in check is answered and the page has settled, so absence means something. */
async function openSettled(page: Page, url: string): Promise<void> {
  const answered = page.waitForResponse("**/api/auth/me");
  await page.goto(url);
  await (await answered).finished();
  await page.waitForLoadState("networkidle");
}

/** What the header shows whoever is (or is not) signed in. */
async function expectFrame(page: Page): Promise<void> {
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("link", { name: "moedim.dev books, home" })).toHaveAttribute("href", "/");
  const nav = banner.getByRole("navigation", { name: "Site" });
  await expect(nav.getByRole("link", { name: "Library" })).toHaveAttribute("href", "/library.html");
  await expect(banner.getByRole("group", { name: "Theme" })).toBeVisible();
}

/** A signed-in person's header: "Make a book" and the account menu with its links. */
async function expectSignedIn(page: Page): Promise<void> {
  await expectFrame(page);
  const banner = page.getByRole("banner");
  const make = banner.getByRole("navigation", { name: "Site" }).getByRole("link", { name: "Make a book" });
  await expect(make).toHaveAttribute("href", "/create.html");
  await expect(banner.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  await banner.getByLabel("Pat, account menu").click();
  await expect(banner.getByRole("link", { name: "My family books" })).toHaveAttribute("href", "/create.html");
  await expect(banner.getByRole("link", { name: "About you" })).toHaveAttribute("href", "/sign-in.html?about=1");
  await expect(banner.getByRole("button", { name: "Sign out" })).toBeVisible();
}

// Also held against the set width: a mobile viewport widens innerWidth to fit content that overflows.
const expectNoSideScroll = async (page: Page) => {
  const width = page.viewportSize()?.width ?? 0;
  const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll).toBeLessThanOrEqual(Math.min(inner, width));
};

test("signed out on /, the header offers 'Sign in' and no 'Make a book'", async ({ page }) => {
  await me(page, 401, { error: "sign in first" });
  await openSettled(page, "/");
  await expectFrame(page);
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in.html?next=%2F");
  await expect(banner.getByRole("link", { name: "Make a book" })).toHaveCount(0);
  await expect(banner.getByLabel(/account menu/i)).toHaveCount(0);
});

for (const [label, status, body] of [
  ["signed out", 401, { error: "sign in first" }],
  ["with no person in the answer", 200, {}],
  ["when the sign-in check fails with 500", 500, { error: "boom" }],
] as const) {
  test(`/create.html ${label}: the header shows with no account control`, async ({ page }) => {
    await me(page, status, body);
    await openSettled(page, "/create.html");
    await expectFrame(page);
    const banner = page.getByRole("banner");
    await expect(banner.getByRole("link", { name: "Sign in" })).toHaveCount(0);
    await expect(banner.getByLabel(/account menu/i)).toHaveCount(0);
    await expect(banner.getByRole("link", { name: "Make a book" })).toHaveCount(0);
  });
}

test("/create.html with a name that is not text: the header still draws, without an account button", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await me(page, 200, { email: "test@example.com", profile: { name: 5 }, needsProfile: false });
  await openSettled(page, "/create.html");
  await expectFrame(page);
  const banner = page.getByRole("banner");
  // "Make a book" shows that the answer was taken as a signed-in person, so the account menu was attempted
  await expect(banner.getByRole("link", { name: "Make a book" })).toBeVisible();
  await expect(banner.getByLabel(/account menu/i)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("signed in on /, 'Make a book' and the account menu appear", async ({ page }) => {
  await signedIn(page);
  await notAdmin(page);
  await page.goto("/");
  await expectSignedIn(page);
});

test("signed in on /create.html, the header marks 'Make a book' as the current page", async ({ page }) => {
  await signedIn(page);
  await notAdmin(page);
  await page.goto("/create.html");
  await expectSignedIn(page);
  const nav = page.getByRole("banner").getByRole("navigation", { name: "Site" });
  await expect(nav.getByRole("link", { name: "Make a book" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Library" })).not.toHaveAttribute("aria-current", /./);
});

test("signed in on /admin.html, the banner has the site header with the Admin link", async ({ page }) => {
  await mockAdmin(page);
  await signedIn(page); // registered last, so it wins over mockAdmin's nameless answer
  await page.goto("/admin.html");
  await expectSignedIn(page);
  await expect(page.getByRole("banner").getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin.html");
});

test("at 375px /create.html has the header and no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signedIn(page);
  await notAdmin(page);
  await page.goto("/create.html");
  await expectSignedIn(page);
  await page.keyboard.press("Escape");
  await expectNoSideScroll(page);
});

test("at 375px /admin.html has the Menu button in the banner and no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await mockAdmin(page);
  await signedIn(page);
  await page.goto("/admin.html");
  await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
  const menu = page.getByRole("banner").getByRole("button", { name: "Menu" });
  await expect(menu).toBeVisible();
  await expectNoSideScroll(page);
  await menu.click();
  await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
  await expectNoSideScroll(page);
});
