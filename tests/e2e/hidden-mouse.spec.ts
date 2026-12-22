import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { foundation, PNG_BYTES } from "./fixtures/order-book";

// A synthetic family order book, built here and served by an inline route mock (nothing is written to disk):
// the cover and page 4 are family pictures; the cover and page 4 hide the Maccabee mouse and carry a hint,
// page 14 is a family picture where no mouse was found (no hint), and page 1 keeps the foundation picture.
const ORDER_ID = "mouse-order";
const COVER_HINT = "peeking out from behind the clay jar on the right";
const PAGE4_HINT = "under the bench near the window";
const QUESTION = "\u{1F42D} Can you find the hidden Maccabee mouse?";

function mouseBook(): Record<string, unknown> {
  type MousePage = { number: number; image: { file: string }; hiddenMouse?: { hint: string } };
  const book = structuredClone(foundation);
  const pages = book.pages as MousePage[];
  const byNum = (n: number): MousePage => {
    const p = pages.find((q) => q.number === n);
    if (!p) throw new Error(`foundation book has no page ${n}`);
    return p;
  };
  for (const n of [0, 4, 14]) byNum(n).image.file = `orders/${ORDER_ID}/images/page-${String(n).padStart(2, "0")}.png`;
  byNum(0).hiddenMouse = { hint: COVER_HINT };
  byNum(4).hiddenMouse = { hint: PAGE4_HINT };
  book.personalization = {
    orderId: ORDER_ID,
    foundationVersion: foundation.version,
    createdAt: "2026-01-01T00:00:00Z",
    people: [
      { id: "dad", name: "Dad", role: "abba", ageGroup: "adult", mode: "described" },
      { id: "kid", name: "Kid", role: "child", ageGroup: "child-6-9", mode: "described" },
    ],
    pages: [0, 4, 14].map((number) => ({ number, members: ["dad", "kid"] })),
  };
  return book;
}

async function routeMouseOrder(context: BrowserContext): Promise<void> {
  const body = JSON.stringify(mouseBook());
  await context.route(`**/orders/${ORDER_ID}/book.json`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await context.route(`**/orders/${ORDER_ID}/images/*.png`, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG_BYTES }),
  );
}

const current = (page: Page) => page.locator('.page[data-offset="0"]');
const indicator = (page: Page) => page.locator("#page-indicator");

test("a family page with a hidden mouse asks the question and reveals the hint on request", async ({
  context,
  page,
}) => {
  await routeMouseOrder(context);
  await page.goto(`/?order=${ORDER_ID}#p=4`);
  await expect(indicator(page)).toHaveText(/^Page 4 of /);
  const hunt = current(page).locator(".mouse-hunt");
  await expect(hunt).toHaveCount(1);
  await expect(hunt.locator(".mouse-question")).toHaveText(QUESTION);
  // the hunt sits under the picture, before the page title and the story text
  await expect(current(page).locator(".page-body > :first-child")).toHaveClass("mouse-hunt");
  const details = hunt.locator("details.mouse-hint");
  const summary = details.locator("summary");
  await expect(summary).toHaveText("Need a hint?");
  await expect(details).not.toHaveAttribute("open", /.*/);
  await expect(details.locator(".mouse-hint-text")).toBeHidden();
  await summary.click();
  await expect(details).toHaveAttribute("open", /.*/);
  await expect(details.locator(".mouse-hint-text")).toBeVisible();
  await expect(details.locator(".mouse-hint-text")).toHaveText(PAGE4_HINT);
  // opening the hint does not turn the page
  await expect(indicator(page)).toHaveText(/^Page 4 of /);
  // keyboard: the summary is focusable and toggles with Enter
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open", /.*/);
  // the hint is never part of the story text
  await expect(current(page).locator(".page-text")).not.toContainText(PAGE4_HINT);
});

test("the cover shows the mouse question and its hint", async ({ context, page }) => {
  await routeMouseOrder(context);
  await page.goto(`/?order=${ORDER_ID}`);
  await expect(indicator(page)).toHaveText("Cover");
  const hunt = current(page).locator(".mouse-hunt");
  await expect(hunt.locator(".mouse-question")).toHaveText(QUESTION);
  await hunt.locator("summary").click();
  await expect(hunt.locator(".mouse-hint-text")).toHaveText(COVER_HINT);
});

test("pages without a found mouse, and foundation pages, show no mouse question", async ({ context, page }) => {
  await routeMouseOrder(context);
  await page.goto(`/?order=${ORDER_ID}#p=14`);
  await expect(indicator(page)).toHaveText(/^Page 14 of /);
  await expect(current(page).locator(".mouse-hunt")).toHaveCount(0);
  await page.goto(`/?order=${ORDER_ID}#p=1`);
  await expect(indicator(page)).toHaveText(/^Page 1 of /);
  await expect(current(page).locator(".mouse-hunt")).toHaveCount(0);
  // the foundation book never shows it
  await page.goto("/#p=4");
  await expect(indicator(page)).toHaveText(/^Page 4 of /);
  await expect(page.locator(".mouse-hunt")).toHaveCount(0);
});
