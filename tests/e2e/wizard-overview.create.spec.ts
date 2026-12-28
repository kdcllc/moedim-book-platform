// The wizard's step list and "Your book so far" panel (create.html) against the Vite dev server with the fake runner.
// Nothing leaves localhost. Synthetic people only.
import { expect, type Locator, type Page, test } from "@playwright/test";

const STEPS = [
  "Start",
  "Family",
  "Photos",
  "Describe",
  "Characters",
  "Dedication",
  "Summary",
  "Making",
  "Review",
  "Delivery",
];

const h1 = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const steps = (page: Page) => page.getByRole("navigation", { name: "Steps" });
const current = (page: Page) => steps(page).locator("[aria-current=step]");
const panel = (page: Page) => page.getByRole("region", { name: "Your book so far" });
const row = (page: Page, label: string) =>
  panel(page)
    .locator("dl > div", { has: page.locator("dt", { hasText: label }) })
    .locator(".book-value");
async function boxOf(el: Locator) {
  const box = await el.boundingBox();
  if (!box) throw new Error("not visible");
  return box;
}
const isWide = (page: Page) => (page.viewportSize()?.width ?? 0) >= 960;

async function start(page: Page): Promise<void> {
  await page.goto("/create.html");
  await page.getByLabel("I am an adult").check();
  await page.getByLabel(/I have the right to use every photo/).check();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(h1(page, "Your family")).toBeVisible();
}

async function family(page: Page): Promise<void> {
  await page.getByLabel("First name").fill("Ada");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(h1(page, "Photos")).toBeVisible();
}

/** Every one of the ten steps is in the list, and the current one is inside the strip's visible box. */
async function expectStrip(page: Page, currentName: string): Promise<void> {
  await expect(steps(page).locator("li")).toHaveCount(10);
  for (const [i, name] of STEPS.entries()) await expect(steps(page).locator("li").nth(i)).toContainText(name);
  await expect(current(page)).toHaveText(currentName);
  await expect(current(page)).toBeInViewport({ ratio: 1 });
  const inside = await current(page).evaluate((el) => {
    const list = el.closest("ol") as HTMLElement;
    const a = el.getBoundingClientRect();
    const b = list.getBoundingClientRect();
    return a.left >= b.left - 1 && a.right <= b.right + 1;
  });
  expect(inside, `${currentName} inside the strip`).toBe(true);
}

test("the step list and the book panel show at this width, and follow the order", async ({ page }) => {
  // The panel takes the book's title from the catalog; the local API of this run stores none.
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: { books: [{ id: "hanukkah", title: "The Story of Hanukkah" }], source: "database" } }),
  );
  await start(page);
  await family(page);
  await expectStrip(page, "Photos");
  await expect(steps(page).getByRole("button", { name: "Step 2, Family" })).toBeVisible();
  await expect(steps(page).getByRole("button", { name: /Step 4/ })).toHaveCount(0);

  await expect(panel(page)).toBeVisible();
  if (!isWide(page)) {
    await expect(row(page, "Family")).toBeHidden();
    await panel(page).getByRole("heading", { name: "Your book so far" }).click();
  }
  await expect(row(page, "Family")).toHaveText("Ada");
  await expect(row(page, "Book")).toHaveText("The Story of Hanukkah");
  await expect(row(page, "Photos")).toHaveText("0");
  await expect(row(page, "Dedication")).toHaveText("Not yet");

  const side = await boxOf(steps(page));
  const step = await boxOf(h1(page, "Photos"));
  if (isWide(page)) expect(side.x + side.width).toBeLessThanOrEqual(step.x);
  else expect(side.y + side.height).toBeLessThanOrEqual(step.y);

  await panel(page).getByRole("link", { name: "Change family" }).click();
  await expect(h1(page, "Your family")).toBeVisible();
});

test("on a phone all ten steps are in a sideways strip that scrolls to the current one", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await start(page);
  await family(page);
  const size = await steps(page)
    .locator("ol")
    .evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(size.scroll).toBeGreaterThan(size.client);
  await expectStrip(page, "Photos");
  await expect(page.getByText("Step 3 of 10: Photos", { exact: true })).toBeVisible();
  // a step far along the strip (past the first screenful) is brought into view
  await page.route(/\/api\/orders\/[^/]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), step: "dedication" } });
  });
  await page.goto("/create.html");
  await expect(current(page)).toHaveText("Dedication");
  await expectStrip(page, "Dedication");
});

test("at 1280px the support page uses the full content column, not the 16rem sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route("**/api/support/threads", (route) => route.fulfill({ json: [] }));
  await page.goto("/create.html#support");
  await expect(page.getByRole("link", { name: "Back to my book" })).toBeVisible();
  await expect(steps(page)).toBeHidden();
  await expect(page.locator(".wiz-body h1")).toBeVisible();
  const width = (await boxOf(page.locator(".wiz-body"))).width;
  // the 40rem page less its padding; the sidebar column alone would be 256px
  expect(width).toBeGreaterThan(560);
  expect(width).toBeLessThanOrEqual(640);
});

test("after a reload on #/family a non-Hanukkah order shows its catalog title", async ({ page }) => {
  await start(page);
  await family(page);
  await page.route("**/api/catalog", (route) =>
    route.fulfill({
      json: {
        source: "database",
        books: [
          {
            id: "purim-test",
            title: "The Story of Purim",
            language: "en",
            status: "published",
            sortOrder: 2,
            version: "1.0.0",
            personalizable: true,
            bundle: { kind: "static", bookUrl: "/books/purim-test/book.json" },
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    }),
  );
  // the local fake API makes Hanukkah orders only: present this one as made from the other book
  await page.route(/\/api\/orders\/[^/]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), baseBook: "purim-test" } });
  });
  await page.goto("/create.html#/family");
  await page.reload();
  await expect(h1(page, "Your family")).toBeVisible();
  if (!isWide(page)) await panel(page).getByRole("heading", { name: "Your book so far" }).click();
  await expect(row(page, "Book")).toHaveText("The Story of Purim");
});
