// The "Which book?" choice on the wizard's start step (create.html), with /api/catalog and POST /api/orders mocked:
// shown only when two or more published books can be personalized, and the chosen id is sent as baseBook.
import { expect, type Page, test } from "@playwright/test";
import { TERMS_VERSION } from "../../src/create/terms";

function entry(id: string, title: string, personalizable = true) {
  return {
    id,
    title,
    language: "en",
    version: "1.0.0",
    status: "published",
    sortOrder: 0,
    personalizable,
    bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

async function mock(page: Page, books: ReturnType<typeof entry>[]): Promise<{ bodies: Record<string, unknown>[] }> {
  const seen = { bodies: [] as Record<string, unknown>[] };
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { books, source: "database" } }));
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    seen.bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: "stop here" } });
  });
  return seen;
}

async function start(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Make your family's book" })).toBeVisible();
  await page.getByLabel("I am an adult").check();
  await page.getByLabel(/I have the right to use every photo/).check();
  await page.getByRole("button", { name: "Start" }).click();
}

test("one personalizable book: no choice, and its id is sent", async ({ page }) => {
  const seen = await mock(page, [entry("hanukkah", "The Story of Hanukkah"), entry("fixed", "Fixed", false)]);
  await page.goto("/create.html");
  await expect(page.getByRole("heading", { level: 1, name: "Make your family's book" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Which book?" })).toHaveCount(0);
  await start(page);
  await expect.poll(() => seen.bodies.length).toBe(1);
  expect(seen.bodies[0]).toEqual({ consent: true, adult: true, termsVersion: TERMS_VERSION, baseBook: "hanukkah" });
});

test("two personalizable books: a choice with the first preselected, and the chosen id is sent", async ({ page }) => {
  const seen = await mock(page, [entry("hanukkah", "The Story of Hanukkah"), entry("purim", "The Story of Purim")]);
  await page.goto("/create.html");
  const group = page.getByRole("group", { name: "Which book?" });
  await expect(group).toBeVisible();
  await expect(group.getByRole("radio", { name: "The Story of Hanukkah" })).toBeChecked();
  await expect(page.locator("#start-intro")).toContainText("The Story of Hanukkah");
  await group.getByRole("radio", { name: "The Story of Purim" }).check();
  await expect(page.locator("#start-intro")).toContainText('"The Story of Purim"');
  await expect(page.locator("#start-intro")).not.toContainText("Hanukkah");
  await start(page);
  await expect.poll(() => seen.bodies.length).toBe(1);
  expect(seen.bodies[0]).toEqual({ consent: true, adult: true, termsVersion: TERMS_VERSION, baseBook: "purim" });
});

test("a failed catalog fetch hides the choice and the wizard still starts", async ({ page }) => {
  const seen = await mock(page, []);
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 500, json: { error: "x" } }));
  await page.goto("/create.html");
  await expect(page.getByRole("heading", { level: 1, name: "Make your family's book" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Which book?" })).toHaveCount(0);
  await start(page);
  await expect.poll(() => seen.bodies.length).toBe(1);
  expect(seen.bodies[0]).toEqual({ consent: true, adult: true, termsVersion: TERMS_VERSION });
});

test("the default follows the catalog order, not the id", async ({ page }) => {
  const seen = await mock(page, [entry("purim", "The Story of Purim"), entry("hanukkah", "The Story of Hanukkah")]);
  await page.goto("/create.html");
  const group = page.getByRole("group", { name: "Which book?" });
  await expect(group.getByRole("radio", { name: "The Story of Purim" })).toBeChecked();
  await expect(page.locator("#start-intro")).toContainText('"The Story of Purim"');
  await start(page);
  await expect.poll(() => seen.bodies.length).toBe(1);
  expect(seen.bodies[0]).toEqual({ consent: true, adult: true, termsVersion: TERMS_VERSION, baseBook: "purim" });
});
