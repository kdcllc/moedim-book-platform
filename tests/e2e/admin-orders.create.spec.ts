// The admin Orders view: list, filters, search, detail timeline, links, costs, read-only. Mocked API.
import { expect, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

const rows = (page: import("@playwright/test").Page) => page.locator(".orders-result tbody tr");

test.describe("admin orders", () => {
  test("lists orders with owner, book, status and spend, and makes no writes", async ({ page }) => {
    const m = await mockAdmin(page);
    await page.goto("/admin.html#orders");
    await expect(page.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
    await expect(page.getByText("5 orders")).toBeVisible();
    await expect(rows(page)).toHaveCount(5);
    const first = rows(page).filter({ hasText: "ord-1" });
    await expect(first).toContainText("dana@example.com");
    await expect(first).toContainText("hanukkah");
    await expect(first).toContainText("Running");
    await expect(first).toContainText("$3.50 of $20.00");
    await expect(rows(page).filter({ hasText: "ord-3" })).toContainText("Failed");
    await expect(rows(page).filter({ hasText: "ord-4" })).toContainText("Finished");
    await expect(rows(page).filter({ hasText: "ord-5" })).toContainText("Deleted");
    await expect(rows(page).filter({ hasText: "ord-2" })).toContainText("Not started");
    expect(m.count("GET", "orders")).toBeGreaterThan(0);
    expect(m.writes()).toEqual([]);
  });

  test("filter chips narrow the list and update the hash", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders");
    await expect(rows(page)).toHaveCount(5);
    await page.getByRole("radio", { name: "Failed" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("ord-3");
    await expect(page).toHaveURL(/#orders\?state=failed$/);
    await page.getByRole("radio", { name: "In progress" }).click();
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole("radio", { name: "Finished" }).click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole("radio", { name: "Deleted" }).click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole("radio", { name: "All" }).click();
    await expect(rows(page)).toHaveCount(5);
    await expect(page).toHaveURL(/#orders$/);
  });

  test("#orders?state=failed opens already filtered", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders?state=failed");
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByRole("radio", { name: "Failed" })).toHaveAttribute("aria-checked", "true");
  });

  test("search matches the owner email or the order id, and says when nothing matches", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders");
    const search = page.getByLabel("Search orders");
    await search.fill("eli@");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("ord-2");
    await search.fill("ORD-4");
    await expect(rows(page)).toHaveCount(1);
    await search.fill("zzz");
    await expect(page.getByText("No orders match this filter.")).toBeVisible();
  });

  test("an empty list says so", async ({ page }) => {
    await mockAdmin(page, { orders: [] });
    await page.goto("/admin.html#orders");
    await expect(page.getByText("No family books yet")).toBeVisible();
  });

  test("a failed load shows the error with Retry", async ({ page }) => {
    const m = await mockAdmin(page, { failing: ["orders"] });
    await page.goto("/admin.html#orders");
    await expect(page.getByRole("alert")).toContainText("Server trouble");
    m.data.failing = [];
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(rows(page)).toHaveCount(5);
  });

  test("the detail marks the current step and shows the cost table", async ({ page }) => {
    const m = await mockAdmin(page);
    await page.goto("/admin.html#orders");
    await page.getByRole("link", { name: "ord-1", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Order ord-1" })).toBeVisible();
    const steps = page.getByRole("list", { name: "Steps of this order" });
    await expect(steps.locator('[aria-current="step"]')).toHaveCount(1);
    await expect(steps.locator('[aria-current="step"]')).toContainText("progress");
    await expect(steps.locator('[aria-current="step"]')).toContainText("Running");
    await expect(steps.locator("li.done")).toHaveCount(7);
    await expect(steps.locator("li.todo")).toHaveCount(2);
    const costs = page.getByRole("table", { name: "Cost log of ord-1" });
    await expect(costs.locator("tbody tr")).toHaveCount(2);
    await expect(costs.locator("tfoot")).toContainText("$0.7500");
    await expect(page.getByRole("link", { name: "Open reader" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Download PDF" })).toHaveCount(0);
    expect(m.count("GET", "books/ord-1/costs")).toBe(1);
    expect(m.writes()).toEqual([]);
  });

  test("reader and PDF links show only when the order has them", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders/ord-4");
    await expect(page.getByRole("link", { name: "Open reader" })).toHaveAttribute("href", "/?order=ord-4");
    await expect(page.getByRole("link", { name: "Download PDF" })).toHaveAttribute("href", "/api/orders/ord-4/pdf");
    await expect(page.getByText("No calls logged for this book.")).toBeVisible();
  });

  test("a deleted order has no links, even when the data carries them", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders/ord-5");
    await expect(page.getByRole("heading", { level: 2, name: "Order ord-5" })).toBeVisible();
    await expect(page.getByText("Book: deleted")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open reader" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Download PDF" })).toHaveCount(0);
  });

  test("an unknown order id says so and links back", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#orders/nope");
    await expect(page.getByRole("alert")).toContainText("No order with this id.");
    await page.getByRole("link", { name: "Back to Orders" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
  });
});
