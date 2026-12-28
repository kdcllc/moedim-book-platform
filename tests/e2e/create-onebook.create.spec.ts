// The wizard for a catalog with ONE personalizable book that is not Hanukkah (create.html), with /api/catalog and the
// order calls mocked: the start step names that book and sends its id, and the dedication step's example title uses it.
import { expect, type Page, test } from "@playwright/test";
import { TERMS_VERSION } from "../../src/create/terms";

const entry = (id: string, title: string) => ({
  id,
  title,
  language: "en",
  version: "1.0.0",
  status: "published",
  sortOrder: 0,
  personalizable: true,
  bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
  updatedAt: "2026-01-01T00:00:00.000Z",
});

async function mockCatalog(page: Page, books: ReturnType<typeof entry>[]) {
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { books, source: "database" } }));
}

test("one personalizable book that is not Hanukkah: the intro names it and its id is sent as baseBook", async ({
  page,
}) => {
  await mockCatalog(page, [entry("reedtown", "The Story of Reedford")]);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: "stop here" } });
  });
  await page.goto("/create.html");
  await expect(page.getByRole("group", { name: "Which book?" })).toHaveCount(0);
  await expect(page.locator("#start-intro")).toContainText('"The Story of Reedford"');
  await expect(page.locator("#start-intro")).not.toContainText("Hanukkah");
  await page.getByLabel("I am an adult").check();
  await page.getByLabel(/I have the right to use every photo/).check();
  await page.getByRole("button", { name: "Start" }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ consent: true, adult: true, termsVersion: TERMS_VERSION, baseBook: "reedtown" });
});

const ORDER_ID = "fam-onebook";
function orderOf(baseBook: string) {
  return {
    orderId: ORDER_ID,
    step: "dedication",
    family: {
      people: [{ id: "ima", name: "Dana", role: "ima", ageGroup: "adult" }],
      titleLine: null,
      dedication: null,
    },
    photos: {},
    checks: null,
    descriptions: null,
    sheets: null,
    pages: null,
    pagesTotal: null,
    run: { status: "idle" },
    cost: { spentUsd: 0, capUsd: 20 },
    readerUrl: null,
    pdfUrl: null,
    share: null,
    baseBook,
  };
}

async function openDedication(
  page: Page,
  baseBook: string,
  books = [entry("hanukkah", "The Story of Hanukkah"), entry("reedtown", "The Story of Reedford")],
) {
  await mockCatalog(page, books);
  await page.addInitScript((id) => localStorage.setItem("create:orderId", id), ORDER_ID);
  await page.route(`**/api/orders/${ORDER_ID}`, (route) => route.fulfill({ json: orderOf(baseBook) }));
  await page.goto("/create.html#/dedication");
  await expect(page.getByRole("heading", { level: 1, name: "Title and dedication" })).toBeVisible();
  return page.getByLabel(/Title line/);
}

test("the dedication example uses the order's own book title", async ({ page }) => {
  const title = await openDedication(page, "reedtown");
  await expect(title).toHaveAttribute("placeholder", "The Story of Reedford, for the … Family");
});

test("a Hanukkah order keeps the Hanukkah example title", async ({ page }) => {
  const title = await openDedication(page, "hanukkah");
  await expect(title).toHaveAttribute("placeholder", "The Story of Hanukkah, for the … Family");
});

test("a Hanukkah order takes its example title from the catalog too", async ({ page }) => {
  const title = await openDedication(page, "hanukkah", [entry("hanukkah", "Lights of Modiin")]);
  await expect(title).toHaveAttribute("placeholder", "Lights of Modiin, for the … Family");
});

test("without the catalog the dedication example is neutral", async ({ page }) => {
  const failed = page.waitForResponse("**/api/catalog");
  await page.addInitScript((id) => localStorage.setItem("create:orderId", id), ORDER_ID);
  await page.route(`**/api/orders/${ORDER_ID}`, (route) => route.fulfill({ json: orderOf("hanukkah") }));
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 500, json: { error: "x" } }));
  await page.goto("/create.html#/dedication");
  await failed;
  await expect(page.getByLabel(/Title line/)).toHaveAttribute("placeholder", "Our family's book");
});
