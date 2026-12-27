// The admin "Waiting list" view (#waitlist). Mocked /api/admin/** (admin-mock.ts); synthetic sign-ups only.
import { expect, type Page, test } from "@playwright/test";
import { type AdminMock, mockAdmin } from "./admin-mock";

async function open(page: Page, change?: (mock: AdminMock) => void): Promise<AdminMock> {
  const mock = await mockAdmin(page);
  change?.(mock);
  await page.goto("/admin.html#waitlist");
  await expect(page.getByRole("heading", { level: 2, name: "Waiting list" })).toBeVisible();
  return mock;
}

const card = (page: Page, label: string) =>
  page
    .locator(".wl-adm-card")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator("dd");
const rowOf = (page: Page, email: string) => page.locator("tr").filter({ hasText: email });
const confirm = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true });

test("shows the summary cards, the conversion and a table per question", async ({ page }) => {
  await open(page);
  await expect(card(page, "Visits")).toHaveText("12");
  await expect(card(page, "Joined (email only)")).toHaveText("2");
  await expect(card(page, "Completed")).toHaveText("1");
  await expect(card(page, "Total")).toHaveText("3");
  await expect(card(page, "Conversion")).toHaveText("25%");
  const situation = page.getByRole("table", { name: "Which best describes you?" });
  await expect(situation.getByRole("row", { name: /^Parent/ })).toContainText("2");
  await expect(situation.getByRole("row", { name: /^Grandparent/ })).toContainText("1");
  await expect(situation.getByRole("row", { name: /^Other/ })).toContainText("0");
  await expect(page.getByRole("table", { name: "Which outcome do you want most?" })).toBeVisible();
  await expect(page.locator(".wl-adm-grid table")).toHaveCount(8);
  await expect(page.getByRole("table", { name: "Visits by day" }).locator("tbody tr").first()).toContainText(
    "2026-12-02",
  );
});

test("shows a dash for the conversion when there are no visits", async ({ page }) => {
  await open(page, (m) => {
    m.data.waitlist.summary.visits = { total: 0, byDay: [] };
    m.data.waitlist.summary.conversion = null;
  });
  await expect(card(page, "Conversion")).toHaveText("—");
  await expect(page.getByText("No visits yet.")).toBeVisible();
});

test("offers the CSV of the list as a download", async ({ page }) => {
  await open(page);
  const link = page.getByRole("link", { name: "Download CSV" });
  await expect(link).toHaveAttribute("href", "/api/admin/waitlist/export.csv?list=family-books-2027");
  await expect(link).toHaveAttribute("download", "waitlist-family-books-2027.csv");
});

test("pages the rows with Show more", async ({ page }) => {
  await open(page);
  await expect(rowOf(page, "signup2@example.com")).toBeVisible();
  await expect(rowOf(page, "signup3@example.com")).toHaveCount(0);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rowOf(page, "signup3@example.com")).toBeVisible();
  await expect(rowOf(page, "signup1@example.com")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
});

test("deletes a row only after the confirmation, and says so", async ({ page }) => {
  const mock = await open(page);
  await page.getByRole("button", { name: "Delete signup2@example.com" }).click();
  await expect(page.getByRole("dialog")).toContainText("Remove signup2@example.com from the waiting list?");
  expect(mock.writes()).toEqual([]);
  await confirm(page).click();
  await expect(page.getByText("Removed signup2@example.com from the waiting list.")).toBeVisible();
  await expect(rowOf(page, "signup2@example.com")).toHaveCount(0);
  await expect(rowOf(page, "signup1@example.com")).toBeVisible();
  await expect(card(page, "Total")).toHaveText("2");
  expect(mock.count("DELETE", "waitlist/w-2")).toBe(1);
});

test("a row already gone (404) is removed with its own message", async ({ page }) => {
  await open(page, (m) => m.data.waitlist.gone.push("w-1"));
  await page.getByRole("button", { name: "Delete signup1@example.com" }).click();
  await confirm(page).click();
  await expect(page.getByText("signup1@example.com was already removed from the waiting list.")).toBeVisible();
  await expect(rowOf(page, "signup1@example.com")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("on a phone the page fits the screen and the rows are usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  const remove = page.getByRole("button", { name: "Delete signup1@example.com" });
  await expect(page.getByRole("button", { name: "Delete signup1@example.com" })).toBeVisible();
  // Measured without scrolling, so a button reachable only by scrolling the table sideways fails.
  const box = await remove.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  await expect(card(page, "Conversion")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
