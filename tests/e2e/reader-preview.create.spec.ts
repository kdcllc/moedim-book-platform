// The reader's draft preview (/?preview=<id>) against the Vite dev server (create projects). The admin preview routes
// are answered by page.route; nothing leaves localhost. Synthetic book only.
import { expect, type Page, test } from "@playwright/test";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const draft = {
  title: "The Sukkot Story",
  pages: [
    { number: 0, title: "The cover", text: [], image: { file: "images/cover.png", alt: "A booth at night." } },
    {
      number: 1,
      title: "The booth",
      text: ["Maya builds a booth."],
      questions: ["Who builds the booth?"],
      image: { file: "", alt: "" },
    },
  ],
};

/** Mocks the draft's book and picture routes; returns every requested path. */
async function preview(page: Page, status: number, body: unknown): Promise<string[]> {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await page.route("**/api/admin/projects/sukkot/preview/book.json", (route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }),
  );
  await page.route("**/api/admin/projects/sukkot/files/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
  await page.goto("/?preview=sukkot");
  return seen;
}

const bookCaches = (page: Page) => page.evaluate(async () => (await caches.keys()).filter((k) => k.includes("book-")));

test("shows the draft as a private book with a marker and a missing-picture panel", async ({ page }) => {
  const seen = await preview(page, 200, draft);
  const marker = page.getByRole("note").filter({ hasText: "Draft preview" });
  await expect(marker).toBeVisible();
  await marker.focus();
  await expect(marker).toBeFocused();
  const picture = page.getByRole("img", { name: "A booth at night." });
  await expect(picture).toHaveAttribute("src", "/api/admin/projects/sukkot/files/images/cover.png");
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.locator("#btn-offline")).toHaveAttribute("hidden", "");
  await expect(page.getByRole("link", { name: "Make your own family book" })).toHaveCount(0);

  await page.keyboard.press("ArrowRight");
  const second = page.getByRole("article", { name: "The booth" });
  await expect(second.getByText("Picture not drawn yet")).toBeVisible();
  await expect(second.getByRole("listitem").filter({ hasText: "Who builds the booth?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Make your own family book" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("maccabees.page.preview-sukkot"))).toBe("1");
  expect(seen.filter((p) => p.startsWith("/api/books/"))).toEqual([]);
  expect(await bookCaches(page)).toEqual([]);
});

test("a draft with no pages says so", async ({ page }) => {
  await preview(page, 200, { title: "The Sukkot Story", pages: [] });
  await expect(page.getByRole("heading", { name: "This draft has no pages yet." })).toBeFocused();
});

test("a 404 says the preview is for admins and links to the admin page", async ({ page }) => {
  await preview(page, 404, { error: "not found" });
  await expect(page.getByRole("heading", { name: /This preview is only for the site's admins\./ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the admin page" })).toHaveAttribute("href", "/admin.html");
});

test("an answer that is not a book gives the could-not-load message", async ({ page }) => {
  await preview(page, 200, { nope: true });
  await expect(page.getByRole("alert")).toContainText("This draft preview could not be opened.");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByText(/only for the site's admins/)).toHaveCount(0);
});
