// One whole admin pass on the hosted-admin mock (tests/e2e/admin-mock.ts): New book, brief, outline, drafts, approval,
// setup, sheets, pictures, coloring pages and Publish; then the published book opens in the reader with its pictures.
// The reader gets the book from /api/books/<id>/ (answered here from the synthetic sample book once the mock has
// published it, and not before). Nothing leaves localhost; synthetic text only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin, newProjects } from "./admin-mock";

const ID = "lantern-walk";
const SAMPLE = join(process.cwd(), "tests", "fixtures", "books", "sample");

/** Serves the sample book as /api/books/<ID>/..., but only after the admin mock has published the project. */
async function serveWhenPublished(page: Page, isPublished: () => boolean): Promise<string[]> {
  const served: string[] = [];
  await page.route(`**/api/books/${ID}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(`/api/books/${ID}/`.length);
    if (!isPublished()) return route.fulfill({ status: 404, body: "not found" });
    served.push(path);
    if (path === "book.json")
      return route.fulfill({ contentType: "application/json", body: readFileSync(join(SAMPLE, "book.json")) });
    const type = path.endsWith(".png") ? "image/png" : "image/jpeg";
    return route.fulfill({ contentType: type, body: readFileSync(join(SAMPLE, ...path.split("/"))) });
  });
  return served;
}

/** Opens a page through the control on screen: its row in the list, or the page picker on a narrow screen. */
async function openPage(page: Page, list: "Scenes" | "Pictures", label: string) {
  const row = page
    .getByRole("list", { name: list, exact: true })
    .getByRole("button", { name: new RegExp(`^${label}\\b`) });
  const picker = page.getByRole("combobox", { name: "Page to show" });
  await expect(row.or(picker)).toBeVisible();
  if (await picker.isVisible()) await picker.selectOption(label === "Cover" ? "0" : label.replace("Page ", ""));
  else await row.click();
}

test("a whole book in the admin, from New book to Published, then it opens in the reader", async ({ page }) => {
  test.setTimeout(240_000);
  const ps = newProjects();
  const m = await mockAdmin(page, { projects: ps });
  const served = await serveWhenPublished(page, () => ps.items[0]?.published != null);
  const posted = (path: string) => ps.calls.filter((c) => c.method === "POST" && c.path === path);

  // New book
  await page.goto("/admin.html#books/new");
  await page.getByLabel("What is the book called?").fill("The Lantern Walk");
  await page.getByRole("button", { name: "Change the web name" }).click();
  await page.getByLabel("Web name", { exact: true }).fill(ID);
  await page.getByRole("button", { name: "Start the book" }).click();
  await expect(page.getByRole("heading", { name: "The Lantern Walk", level: 2 })).toBeVisible();
  expect(posted("projects")[0]?.body).toEqual({ id: ID, title: "The Lantern Walk" });
  expect(ps.items[0]?.published).toBeNull();

  // Brief, outline and drafts: each click saves what was typed and starts the work, then the next part opens
  await page.getByLabel("What the book is about").fill("A family walks home by lantern light.");
  await page.getByLabel("Number of pages").fill("4");
  await page.getByRole("button", { name: /^Write the outline \(about/ }).click();
  await expect(page.getByRole("heading", { name: "Part 2 of 3: Check the outline" })).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: /^Write the pages \(about/ }).click();
  await expect(page.getByRole("button", { name: "Next: Approve text" })).toBeEnabled({ timeout: 30000 });
  expect(posted(`projects/${ID}/run`).map((c) => (c.body as { stage: string }).stage)).toEqual(["outline", "drafts"]);

  // Approve every page; nothing later opens before that
  await page.getByRole("button", { name: "Next: Approve text" }).click();
  await page.getByRole("button", { name: /^Approve all \d+ remaining pages|^Approve the last page/ }).click();
  await expect(page.getByText(/^All \d+ pages are approved\./).first()).toBeVisible();
  await page.getByRole("button", { name: "Next: Characters and scenes" }).click();

  // Setup and the main character's sheet
  await page.getByRole("button", { name: /^Propose the style, characters and scenes \(about/ }).click();
  await expect(page.getByLabel("Style of the pictures")).not.toHaveValue("", { timeout: 30000 });
  await page.getByRole("button", { name: /^Draw the missing character sheets \(about/ }).click();
  const sheet = page.getByRole("img", { name: /^Character sheet of / });
  await expect(sheet).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: /^Approve the sheet of / }).click();
  await page.getByRole("button", { name: "Next: Pictures" }).click();

  // Pictures: draw all, accept each, then the coloring pages
  await page.getByRole("button", { name: /^Draw the missing pictures \(about/ }).click();
  await expect(page.getByRole("button", { name: /^Draw the missing pictures/ })).toBeDisabled({ timeout: 40000 });
  for (const label of ["Cover", "Page 1", "Page 2", "Page 3"]) {
    const accept = page.getByRole("button", { name: `Accept the picture of ${label}`, exact: true });
    await openPage(page, "Pictures", label);
    await accept.click();
    await expect(accept).toHaveCount(0);
  }
  await page.getByRole("button", { name: /^Make the missing coloring pages \(about/ }).click();
  await expect(page.getByRole("button", { name: /^Make the missing coloring pages/ })).toBeDisabled({
    timeout: 40000,
  });

  // Publish: nothing is missing, the first version is 1.0.0, and readers get nothing before that click
  await page.getByRole("link", { name: "5 Publish" }).click();
  await expect(page.getByText("Nothing is missing. The book can be published.")).toBeVisible();
  expect(served).toEqual([]);
  await page.getByRole("button", { name: "Publish version 1.0.0 (first publish)" }).click();
  await expect(page.getByText("Published. Readers get the new version now.")).toBeVisible();
  expect(posted(`projects/${ID}/publish`)).toHaveLength(1);
  expect(ps.items[0]?.published?.version).toBe("1.0.0");
  expect(m.writes().length).toBeGreaterThan(0);

  // The reader opens the published book and shows its picture
  await page.goto(`/?book=${ID}`);
  await expect(page.locator("#book-title")).toHaveText("The Sample Lantern");
  await expect(page.locator("#stage img").first()).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator("#stage img")
        .first()
        .evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0),
    )
    .toBe(true);
  expect(served).toContain("book.json");
  expect(served.some((p) => p.startsWith("images/"))).toBe(true);
});
