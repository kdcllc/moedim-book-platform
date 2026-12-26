// The System / Light / Dark choice on the reader and the library. Served by the dev server, which has both pages (the
// preview build has no library.html); /api/catalog is answered here. Nothing leaves localhost.
import { expect, type Page, test } from "@playwright/test";

// biome-ignore lint/style/useNamingConvention: Playwright option name
test.use({ baseURL: `http://localhost:${process.env.E2E_DEV_PORT ?? "5174"}` });

const radio = (page: Page, name: "System" | "Light" | "Dark") => page.getByRole("radio", { name, exact: true });
const html = (page: Page) => page.locator("html");

test("Dark stays after a reload and on the library page; System removes the attribute", async ({ page }) => {
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { books: [], source: "database" } }));
  await page.goto("/");
  await expect(radio(page, "System")).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-theme", /./);

  await radio(page, "Dark").check();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");

  await page.reload();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(radio(page, "Dark")).toBeChecked();

  await page.goto("/library.html");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(radio(page, "Dark")).toBeChecked();

  await radio(page, "System").check();
  await expect(html(page)).not.toHaveAttribute("data-theme", /./);
  await page.goto("/");
  await expect(radio(page, "System")).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-theme", /./);
});

test("arrow keys on the theme radios change the theme and do not turn the page", async ({ page }) => {
  // without the slide a page turn shows at once, so a wrong turn cannot hide behind the animation
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#p=2");
  const indicator = page.locator("#page-indicator");
  await expect(indicator).toHaveText(/^Page 2 of/);

  await radio(page, "System").focus();
  await page.keyboard.press("ArrowRight");
  await expect(radio(page, "Light")).toBeChecked();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  expect(await indicator.textContent()).toMatch(/^Page 2 of/);
  await page.keyboard.press("ArrowRight");
  await expect(radio(page, "Dark")).toBeChecked();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  expect(await indicator.textContent()).toMatch(/^Page 2 of/);
  await page.keyboard.press("ArrowLeft");
  await expect(radio(page, "Light")).toBeChecked();
  expect(await indicator.textContent()).toMatch(/^Page 2 of/);

  // away from the radios the same key still turns the page
  await page.locator("#page-indicator").click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowRight");
  await expect(indicator).toHaveText(/^Page 3 of/);
});
