// The admin support thread polls every 30 s while it is open and the tab is visible, and stops when it is left
// or hidden. page.clock drives the timers; every /api/admin/** request is answered here (nothing leaves localhost).
// Synthetic people only.
import { expect, type Page, type Route, test } from "@playwright/test";

const TID = "a".repeat(30);
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const thread = {
  id: TID,
  orderId: null,
  status: "open",
  subject: "Page 4 is blank",
  createdAt: "2026-12-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  unread: false,
  customerEmail: "dana@example.com",
  userId: "u-dana",
  assignee: null,
  readerUrl: null,
  pdfUrl: null,
  entries: [
    { id: "e1", at: "2026-12-01T09:00:00.000Z", kind: "customer", author: null, body: "The picture is blank." },
  ],
};
const { entries, readerUrl: _r, pdfUrl: _p, ...rest } = thread;
const summary = { ...rest, messageCount: entries.length };

/** Answers the admin API and counts the GETs of the open thread. */
async function mockAdmin(page: Page): Promise<{ threadGets: () => number }> {
  let gets = 0;
  await page.route("**/api/auth/me", (route) => json(route, 200, { email: "owner@example.com" }));
  await page.route("**/api/admin/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/admin\//, "");
    if (path === "me") return json(route, 200, { email: "owner@example.com", userId: "u-owner", owner: true });
    if (path === "people") return json(route, 200, []);
    if (path === "settings")
      return json(route, 200, { userCapUsd: 20, orderCapUsd: 20, updatedAt: null, source: "defaults" });
    if (path === "admins") return json(route, 200, { owner: "owner@example.com", admins: [] });
    if (path === "support") return json(route, 200, [summary]);
    if (path === `support/${TID}` && req.method() === "GET") {
      gets += 1;
      return json(route, 200, thread);
    }
    return json(route, 404, { error: "not found" });
  });
  return { threadGets: () => gets };
}

/** Lets a test hide the tab: document.hidden follows window.__hidden. */
const hideable = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { __hidden: boolean }).__hidden = false;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => (window as unknown as { __hidden: boolean }).__hidden,
    });
  });

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    (window as unknown as { __hidden: boolean }).__hidden = h;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

async function openThread(page: Page): Promise<{ threadGets: () => number }> {
  await hideable(page);
  const m = await mockAdmin(page);
  await page.clock.install();
  await page.goto(`/admin.html#support/${TID}`);
  await expect(page.getByRole("heading", { level: 3, name: /^Page 4 is blank/ })).toBeVisible();
  return m;
}

test.describe("admin support thread poll", () => {
  test("an open thread is fetched again every 30 seconds", async ({ page }) => {
    const m = await openThread(page);
    const before = m.threadGets();
    await page.clock.runFor(29_000);
    expect(m.threadGets()).toBe(before);
    await page.clock.runFor(1_500);
    await expect.poll(m.threadGets).toBe(before + 1);
    await page.clock.runFor(30_000);
    await expect.poll(m.threadGets).toBe(before + 2);
  });

  test("leaving the thread for the overview stops the poll", async ({ page }) => {
    const m = await openThread(page);
    await page.evaluate(() => {
      location.hash = "#overview";
    });
    await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
    const before = m.threadGets();
    await page.clock.runFor(95_000);
    expect(m.threadGets()).toBe(before);
  });

  test("a hidden tab does not poll, and a visible one polls again", async ({ page }) => {
    const m = await openThread(page);
    await setHidden(page, true);
    const before = m.threadGets();
    await page.clock.runFor(95_000);
    expect(m.threadGets()).toBe(before);
    await setHidden(page, false); // coming back polls at once
    await expect.poll(m.threadGets).toBeGreaterThan(before);
  });
});
