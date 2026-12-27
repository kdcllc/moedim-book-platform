// The theme choice on the wizard, sign-in, signed-out and admin pages: there once, and Dark applies. Dev server; the
// APIs are mocked and nothing leaves localhost.
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

const signedOut = (page: Page) =>
  page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, json: { error: "sign in first" } }));

const PAGES: Array<{ url: string; mocks: (page: Page) => Promise<unknown>; open?: (page: Page) => Promise<void> }> = [
  { url: "/create.html", mocks: signedOut },
  // waitlist goal: the waiting-list page and the dev-site home carry the theme control too
  { url: "/waitlist.html", mocks: signedOut },
  { url: "/", mocks: signedOut },
  { url: "/sign-in.html", mocks: signedOut },
  { url: "/signed-out.html", mocks: signedOut },
  {
    url: "/admin.html",
    mocks: (page) => mockAdmin(page),
    // on a phone the control sits in the closed menu
    open: async (page) => {
      await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
      const menu = page.getByRole("button", { name: "Menu" });
      if (await menu.isVisible()) await menu.click();
    },
  },
];

for (const p of PAGES) {
  test(`${p.url} has one Theme group and Dark applies`, async ({ page }) => {
    await p.mocks(page);
    await page.goto(p.url);
    await p.open?.(page);

    const group = page.getByRole("group", { name: "Theme" });
    await expect(group).toBeVisible();
    await expect(page.getByRole("group", { name: "Theme", includeHidden: true })).toHaveCount(1);
    await expect(group.getByRole("radio")).toHaveCount(3);
    for (const name of ["System", "Light", "Dark"]) {
      await expect(group.getByRole("radio", { name, exact: true })).toBeVisible();
    }
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);

    await group.getByRole("radio", { name: "Dark", exact: true }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
}
