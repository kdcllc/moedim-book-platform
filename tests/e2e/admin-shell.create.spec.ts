// The admin shell: sidebar, routes, phone menu, skip link, badge. Mocked /api/admin/** (admin-mock.ts).
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin, TID } from "./admin-mock";

/** Opens the phone menu when it is shown and closed. */
async function openNav(page: Page): Promise<void> {
  const menu = page.getByRole("button", { name: "Menu" });
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) === "false") await menu.click();
}

// waitlist goal: the admin nav gained "Waiting list" after "Support"
const NAV = ["Overview", "People", "Orders", "Books", "Support", "Waiting list", "Settings"];
const hashOf = (label: string) => (label === "Waiting list" ? "waitlist" : label.toLowerCase());

test.describe("admin shell", () => {
  test.beforeEach(async ({ page }) => {
    await mockAdmin(page);
  });

  test("the sidebar lists the seven items in order and one h1 stays on every page", async ({ page }) => {
    await page.goto("/admin.html");
    const nav = page.getByRole("navigation", { name: "Admin" });
    await expect(page.getByRole("heading", { level: 1, name: "Admin: family book preview" })).toBeVisible();
    await openNav(page);
    await expect(nav.getByRole("link")).toHaveText(NAV.map((n) => new RegExp(`^${n}`)));
    for (const n of NAV.slice(1)) {
      await openNav(page);
      await nav.getByRole("link", { name: new RegExp(`^${n}`) }).click();
      // waitlist goal: the "Waiting list" view's hash is "#waitlist", not its label
      await expect(page).toHaveURL(new RegExp(`#${hashOf(n)}$`));
      await expect(page.getByRole("heading", { level: 2, name: new RegExp(`^${n}`) })).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      // waitlist goal: same hash for the current item
      await expect(page.locator(`#admin-nav a[href="#${hashOf(n)}"]`)).toHaveAttribute("aria-current", "page");
    }
  });

  test("Back and Forward move between views", async ({ page }) => {
    await page.goto("/admin.html#people");
    await expect(page.getByRole("heading", { level: 2, name: "People" })).toBeVisible();
    await page.evaluate(() => {
      location.hash = "#orders";
    });
    await expect(page.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { level: 2, name: "People" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
  });

  test("deep links open their views", async ({ page }) => {
    await page.goto("/admin.html#people/u-dana");
    await expect(page.getByRole("heading", { level: 2, name: "Person" })).toBeVisible();
    await page.goto("/admin.html#orders/ord-1");
    await expect(page.getByRole("heading", { level: 2, name: "Order ord-1" })).toBeVisible();
    await page.goto("/admin.html#books/new");
    await expect(page.getByRole("heading", { level: 2, name: "New book" })).toBeVisible();
    await page.goto(`/admin.html#support/${TID}`);
    await expect(page.getByRole("heading", { level: 2, name: "Support thread" })).toBeVisible();
  });

  test("an unknown route shows Page not found with a link to Overview", async ({ page }) => {
    await page.goto("/admin.html#nonsense");
    await expect(page.getByRole("heading", { level: 2, name: "Page not found" })).toBeVisible();
    await page.getByRole("link", { name: "Go to Overview" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
  });

  test("the skip link moves focus to the main region", async ({ page }) => {
    await page.goto("/admin.html");
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
    await page.locator(".skip-link").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
  });

  test("the Support badge shows the unread count", async ({ page }) => {
    await page.goto("/admin.html");
    await expect(page.getByLabel("1 unread")).toHaveText("1");
  });

  test("no horizontal scroll at 360 px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const hash of ["#overview", "#people", "#orders", "#books"]) {
      await page.goto(`/admin.html${hash}`);
      await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, hash).toBeLessThanOrEqual(0);
    }
  });

  test("every nav item is reachable by keyboard", async ({ page }) => {
    await page.goto("/admin.html");
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
    await openNav(page);
    const seen = new Set<string>();
    await page.locator(".skip-link").focus();
    for (let i = 0; i < 20 && seen.size < NAV.length; i++) {
      await page.keyboard.press("Tab");
      const label = await page.evaluate(() =>
        document.activeElement?.closest('nav[aria-label="Admin"]')?.contains(document.activeElement)
          ? document.activeElement.textContent
          : null,
      );
      if (label) seen.add(NAV.find((n) => label.startsWith(n)) ?? label);
    }
    expect([...seen].sort()).toEqual([...NAV].sort());
  });
});

test.describe("admin shell on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test("the menu button toggles aria-expanded and Escape closes it", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html");
    const menu = page.getByRole("button", { name: "Menu" });
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    const orders = page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Orders" });
    await expect(orders).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(orders).toBeHidden();
    await menu.click();
    await orders.click();
    await expect(page).toHaveURL(/#orders$/);
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  });
});
