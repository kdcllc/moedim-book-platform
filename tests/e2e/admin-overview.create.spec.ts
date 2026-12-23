// The admin Overview: counts, card links, per-card failure, the New catalog book shortcut, dark mode.
import { expect, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

const card = (page: import("@playwright/test").Page, title: string) =>
  page.locator("section.ov-card").filter({ has: page.getByRole("heading", { level: 3, name: title }) });

test.describe("admin overview", () => {
  test("shows the counts from the mock and calls GET /api/admin/orders", async ({ page }) => {
    const m = await mockAdmin(page);
    await page.goto("/admin.html#overview");
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
    const support = card(page, "Support");
    await expect(support.getByRole("term").filter({ hasText: "Open" })).toBeVisible();
    await expect(support.locator(".ov-stat").filter({ hasText: "Open" }).locator("dd")).toHaveText("2");
    await expect(support.locator(".ov-stat").filter({ hasText: "Unread" }).locator("dd")).toHaveText("1");
    const orders = card(page, "Orders");
    await expect(orders.locator(".ov-stat").filter({ hasText: "In progress" }).locator("dd")).toHaveText("2");
    await expect(orders.locator(".ov-stat").filter({ hasText: "Failed" }).locator("dd")).toHaveText("1");
    await expect(orders.locator(".ov-stat").filter({ hasText: "Total" }).locator("dd")).toHaveText("5");
    const spend = card(page, "Spend");
    await expect(spend.locator(".ov-stat").filter({ hasText: "Spent" }).locator("dd")).toHaveText("$10.00");
    await expect(spend.locator(".ov-stat").filter({ hasText: "Allowance" }).locator("dd")).toHaveText("$50.00");
    await expect(spend.getByText("20% of the allowance used")).toBeVisible();
    const books = card(page, "Books");
    for (const label of ["Published", "Draft", "Hidden"])
      await expect(books.locator(".ov-stat").filter({ hasText: label }).locator("dd")).toHaveText("1");
    expect(m.count("GET", "orders")).toBeGreaterThan(0);
    expect(m.writes()).toEqual([]);
  });

  test("each card title links to its view and the order stats to filtered lists", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#overview");
    await expect(card(page, "Orders")).toBeVisible();
    const targets = new Map([
      ["Support", "#support"],
      ["Orders", "#orders"],
      ["Spend", "#people"],
      ["Books", "#books"],
    ]);
    for (const [title, hash] of targets)
      await expect(card(page, title).getByRole("heading", { level: 3 }).getByRole("link")).toHaveAttribute(
        "href",
        hash,
      );
    await card(page, "Orders").getByRole("link", { name: "1" }).click();
    await expect(page).toHaveURL(/#orders\?state=failed$/);
    await expect(page.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
  });

  test("one failing call shows Could not load and Retry on that card only", async ({ page }) => {
    const m = await mockAdmin(page, { failing: ["orders"] });
    await page.goto("/admin.html#overview");
    const orders = card(page, "Orders");
    await expect(orders.getByText("Could not load")).toBeVisible();
    await expect(page.getByText("Could not load")).toHaveCount(1);
    await expect(card(page, "Support").locator(".ov-stat").filter({ hasText: "Open" }).locator("dd")).toHaveText("2");
    await expect(card(page, "Books").locator(".ov-stat").filter({ hasText: "Published" }).locator("dd")).toHaveText(
      "1",
    );
    m.data.failing = [];
    await orders.getByRole("button", { name: "Retry Orders" }).click();
    await expect(orders.locator(".ov-stat").filter({ hasText: "Total" }).locator("dd")).toHaveText("5");
    await expect(page.getByText("Could not load")).toHaveCount(0);
  });

  test("New catalog book opens the stepper", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#overview");
    await page.getByRole("button", { name: "New catalog book" }).click();
    await expect(page).toHaveURL(/#books\/new$/);
    await expect(page.getByRole("heading", { level: 2, name: "New book" })).toBeVisible();
  });

  test("dark mode changes the page background token", async ({ page }) => {
    await mockAdmin(page);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/admin.html#overview");
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
    const read = () =>
      page.evaluate(() => ({
        token: getComputedStyle(document.documentElement).getPropertyValue("--surface").trim(),
        body: getComputedStyle(document.body).backgroundColor,
      }));
    const light = await read();
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await read();
    expect(light.token).toBe("#fbf7ee");
    expect(dark.token).toBe("#1c1813");
    expect(dark.body).not.toBe(light.body);
  });
});
