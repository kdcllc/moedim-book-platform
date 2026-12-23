// The "Books" catalog section of /admin.html against the Vite dev server. Every /api/admin/** request is answered by
// page.route; nothing leaves localhost. Synthetic books only.
import { expect, type Page, type Route, test } from "@playwright/test";
import type { AdminCatalogInput, CatalogEntryView } from "../../src/create/api-types";

interface Call {
  method: string;
  path: string;
  body: AdminCatalogInput | null;
}
interface Mock {
  books: CatalogEntryView[];
  source: "database" | "built-in";
  /** Status the next catalog PUT answers instead of saving. */
  putFails?: { status: number; error: string };
  failList?: boolean;
  /** How a probed file answers, by path: absent means 404. */
  files: Record<string, "ok" | "fail">;
  calls: Call[];
}

const entry = (over: Partial<CatalogEntryView> & { id: string }): CatalogEntryView => ({
  title: over.id,
  language: "en",
  status: "published",
  sortOrder: 10,
  version: "1.0.0",
  personalizable: false,
  bundle: { kind: "static", bookUrl: over.id === "hanukkah" ? "/book/book.json" : `/books/${over.id}/book.json` },
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

const fresh = (): Mock => ({
  books: [
    entry({ id: "hanukkah", title: "The Story of Hanukkah", sortOrder: 0, personalizable: true }),
    entry({ id: "purim-tale", title: "A Purim Tale", status: "draft", sortOrder: 20 }),
  ],
  source: "database",
  files: {},
  calls: [],
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const BOOK_JSON = (id: string) => `/books/${id}/book.json`;
const COVER = (id: string) => `/books/${id}/images/cover.jpg`;

async function open(page: Page, m: Mock, hash = "#books"): Promise<void> {
  await page.route("**/books/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!/\/books\/[^/]+\/(book\.json|images\/cover\.jpg)$/.test(path)) return route.fallback();
    if (m.files[path] === "fail") return route.abort();
    if (m.files[path] !== "ok") return route.fulfill({ status: 404, body: "not found" });
    return path.endsWith(".json") ? json(route, 200, { pages: [] }) : route.fulfill({ status: 200, body: "img" });
  });
  await page.route("**/api/auth/me", (route) => json(route, 200, { email: "owner@example.com" }));
  await page.route("**/api/admin/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname.replace(/^\/api\/admin\//, "");
    if (path === "me") return json(route, 200, { email: "owner@example.com", userId: "u-owner", owner: true });
    if (path === "people") return json(route, 200, []);
    if (path === "settings")
      return json(route, 200, { userCapUsd: 20, orderCapUsd: 20, updatedAt: null, source: "defaults" });
    if (path === "admins") return json(route, 200, { owner: "owner@example.com", admins: [] });
    if (path === "support") return json(route, 200, []);
    const hit = /^catalog(?:\/([^/]+))?$/.exec(path);
    if (!hit) return json(route, 404, { error: "not found" });
    m.calls.push({ method, path, body: method === "PUT" ? req.postDataJSON() : null });
    if (method === "GET") {
      if (m.failList) return json(route, 500, { error: "catalog store is down" });
      return json(route, 200, { books: m.books, source: m.source });
    }
    const id = decodeURIComponent(hit[1] ?? "");
    if (method === "PUT") {
      if (m.putFails) return json(route, m.putFails.status, { error: m.putFails.error });
      const body = req.postDataJSON() as AdminCatalogInput;
      const { expectedUpdatedAt: _e, ...rest } = body;
      const saved = { ...rest, id, updatedAt: "2026-12-02T10:00:00.000Z" };
      m.books = [...m.books.filter((b) => b.id !== id), saved];
      return json(route, 200, saved);
    }
    if (method === "DELETE") {
      m.books = m.books.filter((b) => b.id !== id);
      return route.fulfill({ status: 204 });
    }
    return json(route, 405, { error: "method" });
  });
  await page.goto(`/admin.html${hash}`);
  await expect(page.getByRole("heading", { name: /book|Set up/i, level: 2 }).first()).toBeVisible();
  if (hash === "#books") {
    await expect(page.getByRole("heading", { name: "Books", exact: true })).toBeVisible();
  }
}

const putCalls = (m: Mock) => m.calls.filter((c) => c.method === "PUT");

test("the list shows every entry with its fields", async ({ page }) => {
  const m = fresh();
  await open(page, m);
  const table = page.getByRole("table", { name: "Books in the catalog" });
  const row = table.getByRole("row", { name: /purim-tale/ });
  await expect(row).toContainText("A Purim Tale");
  await expect(row).toContainText("Draft");
  await expect(row).toContainText("20");
  await expect(row).toContainText("1.0.0");
  await expect(table.getByRole("row", { name: /hanukkah/ })).toContainText("yes");
});

test("New book saves a draft at step 1 and moves to the Files step", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/new");
  await page.getByLabel("Book id").fill("sukkot-story");
  await page.getByLabel("Title", { exact: true }).fill("The Sukkot Story");
  await page.getByLabel("Subtitle").fill("A booth in the field");
  await page.getByLabel("Ages").fill("4-8");
  await page.getByLabel("Sort order").fill("30");
  await page.getByLabel("Families can make their own version of this book").check();
  await expect(page.getByLabel("Book file URL")).toHaveValue("/books/sukkot-story/book.json");
  await expect(page.getByLabel("Book file URL")).toHaveAttribute("readonly", "");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Files", level: 3 })).toBeVisible();
  await expect(page.locator("[aria-current=step]")).toContainText("Files");
  await expect(page.getByRole("status").filter({ hasText: "Step 2 of 4: Files" })).toHaveCount(1);
  expect(new URL(page.url()).hash).toBe("#books/sukkot-story/setup");
  const [put] = putCalls(m);
  expect(put?.path).toBe("catalog/sukkot-story");
  expect(put?.body).toEqual({
    title: "The Sukkot Story",
    subtitle: "A booth in the field",
    ages: "4-8",
    language: "en",
    status: "draft",
    sortOrder: 30,
    version: "1.0.0",
    personalizable: true,
    bundle: { kind: "static", bookUrl: "/books/sukkot-story/book.json" },
  });
});

test("New book refuses an id that is already in the catalog and sends nothing", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/new");
  await page.getByLabel("Book id").fill("purim-tale");
  await page.getByLabel("Title", { exact: true }).fill("Again");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("A book with this id already exists")).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit purim-tale" })).toHaveAttribute("href", "#books/purim-tale/edit");
  expect(putCalls(m)).toHaveLength(0);
});

test("Continue setup from the list opens the Files checklist; ready and missing show", async ({ page }) => {
  const m = fresh();
  m.books = m.books.map((b) => (b.id === "purim-tale" ? { ...b, coverImage: COVER("purim-tale") } : b));
  m.files[BOOK_JSON("purim-tale")] = "ok";
  await open(page, m);
  await page.getByRole("button", { name: "Continue setup of purim-tale" }).click();
  const list = page.getByRole("list", { name: "Files of this book" });
  await expect(list.getByRole("listitem").filter({ hasText: "book.json" })).toContainText("Ready");
  await expect(list.getByRole("listitem").filter({ hasText: "Cover image" })).toContainText("Missing");
  await expect(page.getByText("npm run art:copies -- --book purim-tale")).toBeVisible();
  m.files[COVER("purim-tale")] = "ok";
  await page.getByRole("button", { name: "Re-check" }).click();
  await expect(list.getByRole("listitem").filter({ hasText: "Cover image" })).toContainText("Ready");
});

test("an unreachable file shows Unknown and the review warns without blocking", async ({ page }) => {
  const m = fresh();
  m.files[BOOK_JSON("purim-tale")] = "fail";
  await open(page, m, "#books/purim-tale/setup");
  await expect(
    page.getByRole("list", { name: "Files of this book" }).getByRole("listitem").filter({ hasText: "book.json" }),
  ).toContainText("Unknown");
  await page.getByRole("button", { name: "Next: Review" }).click();
  await expect(page.getByText(/Warning: .* not ready/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Next: Publish" })).toBeEnabled();
});

test("Publish sends status published with expectedUpdatedAt and links to the book", async ({ page }) => {
  const m = fresh();
  m.files[BOOK_JSON("purim-tale")] = "ok";
  await open(page, m, "#books/purim-tale/setup");
  await page.getByRole("button", { name: "Next: Review" }).click();
  await page.getByRole("button", { name: "Next: Publish" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published purim-tale.").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Read the book" })).toHaveAttribute("href", "/?book=purim-tale");
  const [put] = putCalls(m);
  expect(put?.path).toBe("catalog/purim-tale");
  expect(put?.body?.status).toBe("published");
  expect(put?.body?.expectedUpdatedAt).toBe("2026-12-01T10:00:00.000Z");
  await page.getByRole("button", { name: "Back to Books" }).click();
  await expect(page.getByRole("table", { name: "Books in the catalog" })).toBeVisible();
});

test("Keep as draft leaves the entry unsent", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/purim-tale/setup");
  await page.getByRole("button", { name: "Next: Review" }).click();
  await page.getByRole("button", { name: "Next: Publish" }).click();
  await page.getByRole("button", { name: "Keep as draft" }).click();
  await expect(page.getByRole("table", { name: "Books in the catalog" })).toBeVisible();
  expect(putCalls(m)).toHaveLength(0);
});

test("a resumed step-1 save sends expectedUpdatedAt", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/purim-tale/setup");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("Book id")).toHaveValue("purim-tale");
  await page.getByLabel("Title", { exact: true }).fill("A Purim Tale, Retold");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Files", level: 3 })).toBeVisible();
  const [put] = putCalls(m);
  expect(put?.body?.expectedUpdatedAt).toBe("2026-12-01T10:00:00.000Z");
  expect(put?.body?.status).toBe("draft");
  expect(put?.body?.title).toBe("A Purim Tale, Retold");
});

test("editing sends expectedUpdatedAt and can hide a book", async ({ page }) => {
  const m = fresh();
  await open(page, m);
  await page.getByRole("button", { name: "Edit purim-tale" }).click();
  await expect(page.getByLabel("Book id")).toHaveValue("purim-tale");
  await page.getByLabel("Status", { exact: true }).selectOption("hidden");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved purim-tale.")).toBeVisible();
  const [put] = putCalls(m);
  expect(put?.body?.expectedUpdatedAt).toBe("2026-12-01T10:00:00.000Z");
  expect(put?.body?.status).toBe("hidden");
});

test("a conflict shows the reload message, a bad field shows the API message", async ({ page }) => {
  const m = fresh();
  await open(page, m);
  await page.getByRole("button", { name: "Edit purim-tale" }).click();
  m.putFails = { status: 409, error: "updatedAt differs" };
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Someone else changed this book; reload and try again.")).toBeVisible();
  m.putFails = { status: 400, error: "title is too long" };
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("title is too long")).toBeVisible();
});

test("Hanukkah has no Delete; another entry needs the in-page confirm", async ({ page }) => {
  const m = fresh();
  await open(page, m);
  await expect(page.getByRole("button", { name: "Edit hanukkah" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete hanukkah" })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete purim-tale" }).click();
  expect(m.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  await page.getByRole("button", { name: "Keep purim-tale" }).click();
  await expect(page.getByRole("button", { name: "Delete purim-tale" })).toBeVisible();
  await page.getByRole("button", { name: "Delete purim-tale" }).click();
  await page.getByRole("button", { name: "Yes, delete purim-tale" }).click();
  await expect(page.getByRole("button", { name: "Edit purim-tale" })).toHaveCount(0);
  expect(m.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
});

test("a built-in list shows the seed note", async ({ page }) => {
  const m = fresh();
  m.source = "built-in";
  await open(page, m);
  await expect(page.getByText(/catalog is empty and the seed has not run/)).toBeVisible();
});

test("the page stays usable when the catalog call fails", async ({ page }) => {
  const m = fresh();
  m.failList = true;
  await open(page, m);
  await expect(page.getByText("catalog store is down")).toBeVisible();
  await page.evaluate(() => {
    location.hash = "#people";
  });
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
});

test("the form heading sits above the first field and the fields stack", async ({ page }) => {
  await open(page, fresh(), "#books/new");
  const heading = await page.getByRole("heading", { name: "Add a book" }).boundingBox();
  const first = await page.getByLabel("Book id").boundingBox();
  const second = await page.getByLabel("Title", { exact: true }).boundingBox();
  expect(heading).not.toBeNull();
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  if (!heading || !first || !second) return;
  expect(heading.y + heading.height).toBeLessThanOrEqual(first.y);
  expect(Math.abs(heading.x - first.x)).toBeLessThan(4);
  expect(second.y).toBeGreaterThan(first.y + first.height);
});
