import { expect, test } from "@playwright/test";

test("the contents drawer links to the Library", async ({ page }) => {
  // waitlist goal: "/" is the dev-site home, so the reader is opened by its book link
  await page.goto("/?book=hanukkah");
  await page.locator("#btn-toc").click();
  const link = page.locator("#toc").getByRole("link", { name: "Library" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/library.html");
});
