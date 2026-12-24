// The "Books" section of /admin.html against the Vite dev server: the list of books and drafts, New book, the engine
// steps (Manuscript, Approve text, the three later steps as notes) and the catalog details. Every /api/admin/**
// request is answered by page.route (the project routes by tests/e2e/admin-mock.ts); nothing leaves localhost.
// Synthetic books only.
import { expect, type Page, type Route, test } from "@playwright/test";
import type { AdminCatalogInput, CatalogEntryView } from "../../src/create/api-types";
import { answerProject, type MockProjects, mockPage, mockProject, newProjects } from "./admin-mock";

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
  calls: Call[];
  projects: MockProjects;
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
  calls: [],
  projects: newProjects(),
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function open(page: Page, m: Mock, hash = "#books"): Promise<void> {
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
    if (await answerProject(route, path, m.projects)) return;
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
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
}

const putCalls = (m: Mock) => m.calls.filter((c) => c.method === "PUT");
const sent = (m: Mock, method: string, path: string) =>
  m.projects.calls.filter((c) => c.method === method && c.path === path);

/** A project with a cover and three drafted pages, none approved yet. */
const drafted = () =>
  mockProject({
    id: "sukkot",
    title: "The Sukkot Story",
    pages: [mockPage(0), mockPage(1), mockPage(2), mockPage(3)],
    outline: [0, 1, 2, 3].map((n) => ({ number: n, title: `Item ${n}`, summary: "About it.", references: [] })),
  });

/** The sidebar link; on a phone the menu opens first. */
async function goNav(page: Page, name: string): Promise<void> {
  const link = page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name, exact: true });
  if (!(await link.isVisible())) await page.getByRole("button", { name: "Menu" }).click();
  await link.click();
}
const runBox = (page: Page) => page.getByRole("region", { name: "Work in progress" });
/** A project with a brief, an outline and pages: every paid button is on. */
const withBrief = () => {
  const p = drafted();
  p.brief = { topic: "A booth.", passages: "", ages: "4-8", pageCount: 4, keyMessage: "", notes: "" };
  return p;
};

/** Opens the editor of a page in the pages part (one editor is open at a time; typed words are saved on the way). */
async function editPage(page: Page, label: string): Promise<void> {
  const row = page.getByRole("button", { name: new RegExp(`^${label}(?!\\d)`), expanded: false });
  const words = page.getByLabel(`Words of ${label}`, { exact: true });
  await expect(row.or(words)).toBeVisible();
  if (!(await words.isVisible())) await row.click();
  await expect(words).toBeVisible();
}
/** Opens every outline item so its fields can be typed in. */
async function openOutline(page: Page): Promise<void> {
  const closed = page.locator(".books-item:not([open]) > summary");
  while ((await closed.count()) > 0) await closed.first().click();
}
const PAGES = "#books/sukkot/manuscript/pages";
/** The address of the pages part; it carries the open page unless that is the first one. */
const PAGES_AT = /^#books\/sukkot\/manuscript\/pages(\/\d+)?$/;
const OUTLINE = "#books/sukkot/manuscript/outline";

const steps = (page: Page) => page.getByRole("navigation", { name: "Steps of this book" });

test("the list shows catalog books and drafts together with status, version and Edit", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted(), mockProject({ id: "purim-tale", title: "A Purim Tale", pages: [mockPage(0)] }));
  await open(page, m);
  const table = page.getByRole("table", { name: "Books and drafts" });
  const catalogRow = table.getByRole("row", { name: /hanukkah/ });
  await expect(catalogRow).toContainText("Published");
  await expect(catalogRow).toContainText("1.0.0");
  await expect(catalogRow).toContainText("nothing");
  const joined = table.getByRole("row", { name: /purim-tale/ });
  await expect(joined).toContainText("Draft");
  await expect(joined).toContainText("not published");
  await expect(joined).toContainText("Manuscript");
  const draft = table.getByRole("row", { name: /sukkot/ });
  await expect(draft).toContainText("The Sukkot Story");
  await expect(draft).toContainText("Draft");
  await expect(draft).toContainText("Approve text");
  await expect(draft.getByRole("button", { name: "Edit sukkot" })).toBeVisible();
  await expect(draft.getByRole("button", { name: /Library listing/ })).toHaveCount(0);
});

test("New book makes a project and opens the five engine steps; the file checks are gone", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/new");
  await page.getByLabel("What is the book called?").fill("The Sukkot Story");
  await expect(page.getByText("Web name: the-sukkot-story")).toBeVisible();
  await page.getByRole("button", { name: "Change the web name" }).click();
  await page.getByLabel("Web name", { exact: true }).fill("sukkot-story");
  await page.getByLabel("Subtitle (optional)").fill("A booth in the field");
  await page.getByLabel("Ages (optional)").fill("4-8");
  await page.getByRole("button", { name: "Start the book" }).click();
  await expect(page.getByRole("heading", { name: "The Sukkot Story", level: 2 })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#books/sukkot-story/manuscript/describe");
  await expect(steps(page).getByRole("listitem")).toHaveText([
    /Manuscript/,
    /Approve text/,
    /Characters and scenes/,
    /Pictures/,
    /Publish/,
  ]);
  await expect(steps(page).locator("[aria-current=step]")).toContainText("Manuscript");
  await expect(page.getByText("Commands")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Re-check" })).toHaveCount(0);
  const [post] = sent(m, "POST", "projects");
  expect(post?.body).toEqual({
    id: "sukkot-story",
    title: "The Sukkot Story",
    subtitle: "A booth in the field",
    ages: "4-8",
  });
  expect(m.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
});

test("New book refuses an id that is already used and sends nothing", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m, "#books/new");
  await page.getByLabel("What is the book called?").fill("Purim Tale");
  await page.getByRole("button", { name: "Start the book" }).click();
  await expect(page.getByText(/A book with this web name already exists/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open purim-tale" })).toHaveAttribute("href", "#books/purim-tale");
  await page.getByLabel("Web name", { exact: true }).fill("sukkot");
  await page.getByRole("button", { name: "Start the book" }).click();
  await expect(page.getByText(/A book with this web name already exists/)).toBeVisible();
  expect(sent(m, "POST", "projects")).toHaveLength(0);
});

test("Edit on a published book with no project makes one from the published version", async ({ page }) => {
  const m = fresh();
  m.projects.publishedIds = ["hanukkah"];
  await open(page, m);
  await page.getByRole("button", { name: "Edit hanukkah" }).click();
  await expect(page.getByRole("heading", { name: "hanukkah", level: 2 })).toBeVisible();
  expect(sent(m, "POST", "projects/hanukkah/from-published")).toHaveLength(1);
  // Every page came in approved, so the book is at the first step after the text.
  await expect(steps(page).locator("[aria-current=step]")).toContainText("Characters and scenes");
  await expect(page.getByText(/still to come/)).toBeVisible();
  await steps(page)
    .getByRole("link", { name: /Approve text/ })
    .click();
  await expect(page.getByText("All 3 pages are approved.")).toBeVisible();
  await expect(page.getByText("Live version 1.0.0.")).toBeVisible();
});

test("Edit on a book with a project opens it at its current step and earlier steps can be revisited", async ({
  page,
}) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m);
  await page.getByRole("button", { name: "Edit sukkot" }).click();
  await expect(steps(page).locator("[aria-current=step]")).toContainText("Approve text");
  // A step not reached yet is not a link.
  await expect(steps(page).getByRole("link", { name: /Pictures/ })).toHaveCount(0);
  await expect(steps(page).getByRole("link", { name: /Characters and scenes/ })).toHaveCount(0);
  await steps(page)
    .getByRole("link", { name: /Manuscript/ })
    .click();
  await expect(steps(page).locator("[aria-current=step]")).toContainText("Manuscript");
  await expect(page.getByRole("heading", { name: "Manuscript", level: 3 })).toBeVisible();
  await steps(page)
    .getByRole("link", { name: /Approve text/ })
    .click();
  await expect(page.getByRole("heading", { name: "Approve text", level: 3 })).toBeVisible();
  // A deep link to a step that is not reached yet lands on the current one.
  await page.goto("/admin.html#books/sukkot/pictures");
  await expect(steps(page).locator("[aria-current=step]")).toContainText("Approve text");
});

test("upload: the file goes up as the body with the version it was based on, and the pages show", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(mockProject({ id: "sukkot", title: "The Sukkot Story" }));
  await open(page, m, "#books/sukkot/manuscript/upload");
  await page.getByLabel("Manuscript file (.docx or .odt)").setInputFiles({
    name: "story.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("not really a document"),
  });
  const upload = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/manuscript"));
  await page.getByRole("button", { name: "Upload the file" }).click();
  const req = await upload;
  expect(req.headers()["content-type"]).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  expect(new URL(req.url()).searchParams.get("expectedUpdatedAt")).toBe("2026-12-02T10:00:01.000Z");
  // After the upload the pages part opens by itself.
  await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible();
  expect(new URL(page.url()).hash).toMatch(PAGES_AT);
  await expect(page.getByRole("button", { name: /^Page 3/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next: Approve text" })).toBeEnabled();
  // A file of the wrong kind is refused before anything is sent.
  await page.goto("/admin.html#books/sukkot/manuscript/upload");
  await page.getByLabel("Manuscript file (.docx or .odt)").setInputFiles({
    name: "story.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("x"),
  });
  await page.getByRole("button", { name: "Upload the file" }).click();
  await expect(page.getByText("Choose a .docx or .odt file.")).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/manuscript")).toHaveLength(1);
});

test("brief to drafts: one click saves the brief and writes the outline, the outline is checked, the pages come, a page is edited and redrafted with a note", async ({
  page,
}) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(mockProject({ id: "sukkot", title: "The Sukkot Story" }));
  await open(page, m, "#books/sukkot/manuscript");
  // The project opens on the part that is next to do, and the address says so.
  await expect(page.getByRole("heading", { name: "Part 1 of 3: Describe the book" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#books/sukkot/manuscript/describe");
  // Nothing is typed yet: the click is refused at the field, and nothing is sent.
  await page.getByRole("button", { name: /^Write the outline/ }).click();
  await expect(page.getByText("Say what the book is about.")).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/brief")).toHaveLength(0);
  await page.getByLabel("What the book is about").fill("A family builds a booth.");
  await page.getByLabel("Number of pages").fill("4");

  // The estimate and the spend against the limit come before the click, and the button names the price.
  await expect(page.getByText(/About \$0\.40 for 1 item\. Spent \$0\.00 of the \$20\.00 limit/)).toBeVisible();
  const outline = page.getByRole("button", { name: "Write the outline (about $0.40)" });
  await expect(outline).toBeEnabled();
  await outline.click();
  // One click saved the brief and started the work.
  await expect(page.getByRole("progressbar", { name: "Work in progress" })).toBeVisible();
  await expect(page.getByText(/You can keep this page open or close it/)).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/brief")[0]?.body).toMatchObject({
    topic: "A family builds a booth.",
    pageCount: 4,
    expectedUpdatedAt: "2026-12-02T10:00:01.000Z",
  });
  expect(sent(m, "POST", "projects/sukkot/run")[0]?.body).toMatchObject({ stage: "outline" });
  // When the run ends and nothing was typed, the person is led on to the outline.
  await expect(page.getByRole("heading", { name: "Part 2 of 3: Check the outline" })).toBeVisible({ timeout: 30000 });
  expect(new URL(page.url()).hash).toBe(OUTLINE);
  await openOutline(page);
  await expect(page.getByLabel("Title of outline item 1", { exact: true })).toHaveValue("The oil");
  await expect(page.getByText("Spent $0.40 of the $20.00 limit for this book.").first()).toBeVisible();

  // Outline edits: move, remove, add. Typed words of other items stay.
  await page.getByLabel("Title of outline item 2").fill("The lamp, retold");
  await page.getByRole("button", { name: "Move outline item 4 up" }).click();
  await openOutline(page);
  await expect(page.getByLabel("Title of outline item 3")).toHaveValue("The light");
  await expect(page.getByLabel("Title of outline item 2")).toHaveValue("The lamp, retold");
  await page.getByRole("button", { name: "Remove outline item 3" }).click();
  await expect(page.getByRole("button", { name: "Remove outline item 4" })).toHaveCount(0);
  await page.getByText("Add an item to the outline").click();
  await page.getByLabel("Title of a new outline item").fill("The song");
  await page.getByLabel("Summary of a new outline item").fill("They sing.");
  await page.getByRole("button", { name: "Add to the outline" }).click();
  await openOutline(page);
  await expect(page.getByLabel("Title of outline item 4")).toHaveValue("The song");

  // One click saves the typed outline and writes the pages.
  await page.getByLabel("Title of outline item 1").fill("The oil, retold");
  const draftPages = page.getByRole("button", { name: /^Write the pages \(about \$/ });
  await expect(draftPages).toBeEnabled();
  await draftPages.click();
  await expect(page.getByRole("progressbar", { name: "Work in progress" })).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/outline").slice(-1)[0]?.body).toMatchObject({
    outline: expect.arrayContaining([expect.objectContaining({ title: "The oil, retold" })]),
  });
  await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible({
    timeout: 30000,
  });
  expect(new URL(page.url()).hash).toMatch(PAGES_AT);
  await expect(page.getByRole("button", { name: "Next: Approve text" })).toBeEnabled();

  // Edit one page.
  await editPage(page, "Page 1");
  await page.getByLabel("Words of Page 1", { exact: true }).fill("A new first paragraph.\n\nA second one.");
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(page.getByText("Saved Page 1.")).toBeVisible();
  await expect(page.getByLabel("Words of Page 1", { exact: true })).toHaveValue(
    "A new first paragraph.\n\nA second one.",
  );
  expect(sent(m, "PUT", "projects/sukkot/pages/1")[0]?.body).toMatchObject({
    text: ["A new first paragraph.", "A second one."],
  });

  // Redraft with a note: the price is shown first.
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Words of Page 2", { exact: true })).toBeVisible();
  await page.getByLabel("Note for redrafting Page 2").fill("shorter, please");
  const redraft = page.getByRole("button", { name: /^Redraft Page 2 \(about \$/ });
  await expect(redraft).toBeEnabled();
  await redraft.click();
  const [run] = sent(m, "POST", "projects/sukkot/run").slice(-1);
  expect(run?.body).toMatchObject({ stage: "drafts", pages: [2], redo: true, note: "shorter, please" });
  await expect(page.getByLabel("Words of Page 2", { exact: true })).toHaveValue("Redrafted (shorter, please).", {
    timeout: 30000,
  });
});

test("pages can be added, moved and removed, and a removal asks first", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m, PAGES);
  await page.getByText("Add a page at the end").click();
  await page.getByLabel("Title of the new page").fill("A last page");
  await page.getByLabel("Words of the new page").fill("The end.");
  await page.getByRole("button", { name: "Add the page" }).click();
  await expect(page.getByRole("button", { name: /^Page 4/ })).toBeVisible();
  await editPage(page, "Page 4");
  await expect(page.getByLabel("Title of Page 4", { exact: true })).toHaveValue("A last page");
  await page.getByRole("button", { name: "Move Page 4 up" }).click();
  await expect(page.getByRole("button", { name: /^Page 3.*A last page/ })).toBeVisible();
  await editPage(page, "Page 3");
  await expect(page.getByLabel("Title of Page 3", { exact: true })).toHaveValue("A last page");
  await page.getByRole("button", { name: "Remove Page 3" }).click();
  expect(sent(m, "PUT", "projects/sukkot/pages")).toHaveLength(2);
  await page.getByRole("button", { name: "Keep Page 3" }).click();
  await page.getByRole("button", { name: "Remove Page 3" }).click();
  await page.getByRole("button", { name: "Yes, remove Page 3" }).click();
  await expect(page.getByRole("button", { name: /^Page 4/ })).toHaveCount(0);
  await editPage(page, "Page 3");
  await expect(page.getByLabel("Title of Page 3", { exact: true })).toHaveValue("Page 3 title");
});

test("pages an upload left without a heading, or with only questions, can be moved, removed and saved", async ({
  page,
}) => {
  const m = fresh();
  const proj = drafted();
  const [, one, two] = proj.pages;
  if (!one || !two) throw new Error("no pages");
  one.title = "";
  two.text = [];
  two.questions = ["Who lit the lamp?"];
  m.projects.items.push(proj);
  await open(page, m, PAGES);
  await editPage(page, "Page 1");
  await expect(page.getByLabel("Title of Page 1", { exact: true })).toHaveValue("");
  // saved as they are: no title is asked for, and the questions stand in for the paragraphs
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages/1")).toHaveLength(1);
  expect(sent(m, "PUT", "projects/sukkot/pages/1")[0]?.body).toMatchObject({ title: "", text: ["Words of page 1."] });
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages/1")).toHaveLength(1);
  await editPage(page, "Page 2");
  await page.getByRole("button", { name: "Save the words of Page 2" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages/2")).toHaveLength(1);
  expect(sent(m, "PUT", "projects/sukkot/pages/2")[0]?.body).toMatchObject({
    text: [],
    questions: ["Who lit the lamp?"],
  });
  await page.getByRole("button", { name: "Move Page 2 up" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages")).toHaveLength(1);
  // the moved page stays open and is Page 1 now; wait until the list says so
  await expect(page.getByText("Moved Page 2 up.")).toBeVisible();
  await editPage(page, "Page 1");
  await page.getByRole("button", { name: "Remove Page 1" }).click();
  await page.getByRole("button", { name: "Yes, remove Page 1" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages")).toHaveLength(2);
  await expect(page.getByRole("button", { name: /^Page 3/ })).toHaveCount(0);
  // a page with neither words nor questions is still refused at the field
  await editPage(page, "Page 1");
  await page.getByLabel("Words of Page 1", { exact: true }).fill("");
  await page.getByLabel("Questions of Page 1", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(page.getByText("Write at least one paragraph, or a question.")).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/pages/2")).toHaveLength(1);
});

test("Approve text: pages as readers see them, approve one, approve all, and editing takes the approval back", async ({
  page,
}) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m, "#books/sukkot");
  await expect(page.getByText("Step 2 of 5")).toBeVisible();
  await expect(page.getByText(/only that page loses its approval/)).toBeVisible();
  await expect(page.getByText("4 of 4 pages still to approve.")).toBeVisible();
  await expect(page.getByText("Words of page 1.")).toBeVisible();
  await expect(page.getByText("Characters and scenes open when every page is approved.")).toBeVisible();
  await page.getByRole("button", { name: "Approve Page 1" }).click();
  await expect(page.getByText("3 of 4 pages still to approve.")).toBeVisible();
  expect(sent(m, "PUT", "projects/sukkot/pages/1/approval")[0]?.body).toMatchObject({
    approved: true,
    textHash: expect.any(String),
  });
  await page.getByRole("button", { name: "Approve all 3 remaining pages" }).click();
  await expect(page.getByText("All 4 pages are approved.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Next: Characters and scenes" })).toBeEnabled();
  await page.getByRole("button", { name: "Take back approval of Page 2" }).click();
  await expect(page.getByText("1 of 4 pages still to approve.")).toBeVisible();
  await page.getByRole("button", { name: "Approve Page 2" }).click();
  await expect(page.getByText("All 4 pages are approved.").first()).toBeVisible();

  // Editing an approved page takes back that page's approval and no other.
  await page.goto(`/admin.html${PAGES}`);
  await editPage(page, "Page 1");
  await page.getByLabel("Words of Page 1", { exact: true }).fill("Changed words.");
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(page.getByText("Saved Page 1.")).toBeVisible();
  await steps(page)
    .getByRole("link", { name: /Approve text/ })
    .click();
  await expect(page.getByText("1 of 4 pages still to approve.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve Page 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Take back approval of Page 2" })).toBeVisible();
  await page.getByRole("button", { name: "Approve the last page" }).click();
  await page.getByRole("button", { name: "Next: Characters and scenes" }).click();
  await expect(page.getByText(/still to come/)).toBeVisible();
});

test("a conflict keeps what was typed and offers a reload that shows the saved words next to it", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m, PAGES);
  await editPage(page, "Page 1");
  const words = page.getByLabel("Words of Page 1", { exact: true });
  await words.fill("Typed words that must not vanish.");
  m.projects.conflictNext = true;
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Someone else changed these words while you were typing" }),
  ).toBeVisible();
  await expect(page.getByText("Not saved.")).toBeVisible();
  await expect(words).toHaveValue("Typed words that must not vanish.");
  await page.getByRole("button", { name: "Reload the newest version" }).click();
  await expect(words).toHaveValue("Typed words that must not vanish.");
  await expect(page.locator(".books-saved")).toContainText("Words of page 1.");
  await expect(words).toBeFocused();
  await expect(page.getByText("Someone else changed these words")).toHaveCount(0);
  // The typed words can now be saved: the reload took the newest version.
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(page.getByText("Saved Page 1.")).toBeVisible();
  await expect(page.locator(".books-saved")).toHaveCount(0);
});

test("leaving with typed words asks first; staying keeps them", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m, PAGES);
  await editPage(page, "Page 1");
  await page.getByLabel("Words of Page 1", { exact: true }).fill("Not saved yet.");
  const messages: string[] = [];
  page.once("dialog", (d) => {
    messages.push(d.message());
    void d.dismiss();
  });
  await goNav(page, "People");
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain("not saved");
  await expect.poll(() => new URL(page.url()).hash).toMatch(PAGES_AT);
  await expect(page.getByLabel("Words of Page 1", { exact: true })).toHaveValue("Not saved yet.");
  page.once("dialog", (d) => void d.accept());
  await goNav(page, "People");
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  // With nothing typed, leaving asks nothing.
  await page.goto(`/admin.html${PAGES}`);
  await goNav(page, "People");
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
});

test("a failed run says so in plain words, keeps the book and can be run again; running work survives leaving the page", async ({
  page,
}) => {
  const m = fresh();
  m.projects.items.push(
    mockProject({
      id: "sukkot",
      title: "The Sukkot Story",
      brief: { topic: "A booth.", passages: "", ages: "4-8", pageCount: 4, keyMessage: "", notes: "" },
    }),
  );
  m.projects.failRun = true;
  await open(page, m, "#books/sukkot");
  await page.getByRole("button", { name: /^Write the outline/ }).click();
  // Leave and come back while the job runs: the progress is still there.
  await goNav(page, "Books");
  await expect(page.getByRole("table", { name: "Books and drafts" })).toBeVisible();
  await page.getByRole("button", { name: "Edit sukkot" }).click();
  await expect(page.getByRole("progressbar", { name: "Work in progress" })).toBeVisible();
  await expect(runBox(page).getByText(/The last run did not finish\. The model did not answer\./)).toBeVisible({
    timeout: 30000,
  });
  await expect(runBox(page).getByText(/Everything made so far is kept/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Write the outline/ })).toBeEnabled();
});

test("when every page is written there is no $0.00 button, only a plain line", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(
    mockProject({
      id: "sukkot",
      title: "The Sukkot Story",
      brief: { topic: "A booth.", passages: "", ages: "", pageCount: 4, keyMessage: "", notes: "" },
      outline: [0, 1, 2, 3].map((n) => ({ number: n, title: `Item ${n}`, summary: "About it.", references: [] })),
      pages: [mockPage(0), mockPage(1), mockPage(2), mockPage(3)],
    }),
  );
  await open(page, m, OUTLINE);
  // Every item is drafted, so the estimate is 0 items: the page says so and Next is the filled button.
  await expect(page.getByText("All pages are written.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Write the pages/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Next: Read the pages" })).toHaveClass(/primary/);
  expect(sent(m, "POST", "projects/sukkot/run")).toHaveLength(0);
});

test("the catalog details save keeps a stored book's bundle and sends expectedUpdatedAt", async ({ page }) => {
  const m = fresh();
  m.books = m.books.map((b) =>
    b.id === "purim-tale" ? { ...b, bundle: { kind: "stored", bookUrl: "/api/books/purim-tale/book.json" } } : b,
  );
  await open(page, m);
  await page.getByRole("button", { name: "Library listing of purim-tale" }).click();
  await expect(page.getByRole("heading", { name: "Library listing", level: 2 })).toBeVisible();
  await expect(page.getByLabel("Book id")).toHaveValue("purim-tale");
  await expect(page.getByLabel("Book file URL")).toHaveCount(0);
  await expect(page.getByLabel("Cover image URL")).toBeHidden();
  await page.getByText("Advanced", { exact: true }).click();
  await expect(page.getByLabel("Cover image URL")).toBeVisible();
  await page.getByLabel("Status", { exact: true }).selectOption("hidden");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved purim-tale.")).toBeVisible();
  const [put] = putCalls(m);
  expect(put?.body?.expectedUpdatedAt).toBe("2026-12-01T10:00:00.000Z");
  expect(put?.body?.status).toBe("hidden");
  expect(put?.body?.bundle).toEqual({ kind: "stored", bookUrl: "/api/books/purim-tale/book.json" });
});

test("a catalog conflict shows the reload message, a bad field shows the API message", async ({ page }) => {
  const m = fresh();
  await open(page, m, "#books/purim-tale/edit");
  m.putFails = { status: 409, error: "updatedAt differs" };
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Someone else changed this book; reload and try again.")).toBeVisible();
  m.putFails = { status: 400, error: "title is too long" };
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("title is too long")).toBeVisible();
});

test("Hanukkah has no Delete; another book needs the in-page confirm and a draft is deleted with it", async ({
  page,
}) => {
  const m = fresh();
  m.projects.items.push(mockProject({ id: "purim-tale", title: "A Purim Tale" }), drafted());
  await open(page, m);
  await expect(page.getByRole("button", { name: "Edit hanukkah" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete hanukkah" })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete purim-tale" }).click();
  expect(m.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  await page.getByRole("button", { name: "Keep purim-tale" }).click();
  await page.getByRole("button", { name: "Delete purim-tale" }).click();
  await expect(page.getByText("Delete purim-tale and its draft?")).toBeVisible();
  await page.getByRole("button", { name: "Yes, delete purim-tale" }).click();
  await expect(page.getByText("Deleted purim-tale.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit purim-tale" })).toHaveCount(0);
  expect(m.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  expect(sent(m, "DELETE", "projects/purim-tale")).toHaveLength(1);
  // A draft that is not in the catalog is deleted as a project only.
  await page.getByRole("button", { name: "Delete sukkot" }).click();
  await page.getByRole("button", { name: "Yes, delete sukkot" }).click();
  await expect(page.getByText("Deleted sukkot.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit sukkot" })).toHaveCount(0);
  expect(sent(m, "DELETE", "projects/sukkot")).toHaveLength(1);
  expect(m.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
});

test("a built-in list shows the seed note", async ({ page }) => {
  const m = fresh();
  m.source = "built-in";
  await open(page, m);
  await expect(page.getByText(/No books are published yet\. Readers see an empty library/)).toBeVisible();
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

test("the New book fields stack: the title comes first, then the web name line", async ({ page }) => {
  await open(page, fresh(), "#books/new");
  const first = await page.getByLabel("What is the book called?").boundingBox();
  const web = await page.getByText(/^Web name:/).boundingBox();
  const choice = await page.getByRole("radio", { name: /^No, help me write it/ }).boundingBox();
  expect(first).not.toBeNull();
  expect(web).not.toBeNull();
  expect(choice).not.toBeNull();
  if (!first || !web || !choice) return;
  expect(web.y).toBeGreaterThan(first.y + first.height);
  expect(choice.y).toBeGreaterThan(web.y);
  expect(Math.abs(web.x - first.x)).toBeLessThan(4);
});

test("leaving by closing the tab asks first when only a redraft note is typed", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(withBrief());
  await open(page, m, PAGES);
  await editPage(page, "Page 2");
  const kinds: string[] = [];
  page.on("dialog", (d) => {
    kinds.push(d.type());
    void d.dismiss();
  });
  await page.getByLabel("Note for redrafting Page 2").click();
  await page.keyboard.type("keep it short");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => kinds).toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
});

test("browser back with typed words asks, keeps the words and leaves one entry per address", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(drafted());
  await open(page, m);
  await page.getByRole("button", { name: "Edit sukkot" }).click();
  await steps(page)
    .getByRole("link", { name: /Manuscript/ })
    .click();
  await expect.poll(() => new URL(page.url()).hash).toMatch(PAGES_AT);
  await editPage(page, "Page 1");
  const words = page.getByLabel("Words of Page 1", { exact: true });
  await words.fill("Not saved yet.");
  const length = await page.evaluate(() => history.length);
  const answers: boolean[] = [false, true];
  const asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.message());
    const yes = answers.shift() ?? true;
    void (yes ? d.accept() : d.dismiss());
  });
  await page.goBack();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain("not saved");
  await expect.poll(() => new URL(page.url()).hash).toMatch(PAGES_AT);
  await expect(words).toHaveValue("Not saved yet.");
  expect(await page.evaluate(() => history.length)).toBe(length);
  // Going back again and agreeing lands on the page before, not on the same address a second time.
  await page.goBack();
  await expect.poll(() => new URL(page.url()).hash).toBe("#books/sukkot");
  await expect(page.getByRole("heading", { name: "Approve text", level: 3 })).toBeVisible();
});

test("a redraft note typed while a run polls is kept, and the run ending does not move the person", async ({
  page,
}) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(withBrief());
  await open(page, m, "#books/sukkot/manuscript/describe");
  await page.getByRole("button", { name: /^Write a new outline \(about/ }).click();
  await expect(runBox(page).getByRole("progressbar")).toBeVisible();
  // Go to the pages while the work goes on, and type a note there.
  await page.getByRole("link", { name: /Read and edit the pages/ }).click();
  await editPage(page, "Page 2");
  const note = page.getByLabel("Note for redrafting Page 2");
  await note.fill("keep it short");
  await expect(runBox(page).getByText("The last run finished. It spent $0.40.")).toBeVisible({ timeout: 30000 });
  await expect(note).toHaveValue("keep it short");
  expect(new URL(page.url()).hash).toMatch(PAGES_AT);
  // The note counts as typed words: the redraft asks to save nothing, sends the note and then uses it up.
  await page.getByRole("button", { name: /^Redraft Page 2 \(about \$0\.40\)/ }).click();
  const run = sent(m, "POST", "projects/sukkot/run").slice(-1)[0];
  expect(run?.body).toMatchObject({ stage: "drafts", pages: [2], redo: true, note: "keep it short" });
  await expect(page.getByLabel("Note for redrafting Page 2")).toHaveValue("");
});

test("a run that ends while words of another page are typed is no conflict, and the words save", async ({ page }) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(withBrief());
  await open(page, m, PAGES);
  await editPage(page, "Page 3");
  await page.getByRole("button", { name: /^Redraft Page 3 \(about/ }).click();
  await editPage(page, "Page 1");
  await page.getByLabel("Words of Page 1", { exact: true }).fill("First, typed during the run.");
  await expect(runBox(page).getByText("The last run finished. It spent $0.40.")).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Words of Page 1", { exact: true })).toHaveValue("First, typed during the run.");
  await page.getByRole("button", { name: "Save the words of Page 1" }).click();
  await expect(page.getByText("Saved Page 1.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

const numbersOf = (c: { body: unknown } | undefined, key: "pages" | "outline"): unknown[] =>
  ((c ? (c.body as Record<string, Array<{ number: number }>>)[key] : undefined) ?? []).map((x) => x.number);

test("two quick page moves: the second list is built from the first result, not undone", async ({ page }) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(drafted());
  m.projects.delayMs = 800;
  await open(page, m, PAGES);
  await editPage(page, "Page 2");
  await page.getByRole("button", { name: "Move Page 2 down" }).click();
  await page.getByRole("button", { name: "Move Page 2 up" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages")).toHaveLength(2);
  const puts = sent(m, "PUT", "projects/sukkot/pages");
  // The second change starts from the result of the first: it moves the page back, not past its old place.
  expect(numbersOf(puts[0], "pages")).toEqual([0, 1, 3, 2]);
  expect(numbersOf(puts[1], "pages")).toEqual([0, 1, 2, 3]);
});

test("two quick outline moves: the second list is built from the first result, not undone", async ({ page }) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(drafted());
  m.projects.delayMs = 800;
  await open(page, m, OUTLINE);
  await page.getByRole("button", { name: "Move outline item 2 down" }).click();
  await page.getByRole("button", { name: "Move outline item 4 up" }).click();
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/outline")).toHaveLength(2);
  const puts = sent(m, "PUT", "projects/sukkot/outline");
  expect(numbersOf(puts[0], "outline")).toEqual([0, 2, 1, 3]);
  expect(numbersOf(puts[1], "outline")).toEqual([0, 2, 3, 1]);
});

test("a run that changes the words being typed is a conflict; Reload keeps the typed words and shows the saved ones", async ({
  page,
}) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(withBrief());
  await open(page, m, PAGES);
  await editPage(page, "Page 2");
  await page.getByRole("button", { name: /^Redraft Page 2 \(about/ }).click();
  const words = page.getByLabel("Words of Page 2", { exact: true });
  await words.fill("My own words for page two.");
  await expect(page.getByRole("alert").filter({ hasText: "Someone else changed these words" })).toBeVisible({
    timeout: 30000,
  });
  await expect(words).toHaveValue("My own words for page two.");
  await page.getByRole("button", { name: "Reload the newest version" }).click();
  await expect(words).toHaveValue("My own words for page two.");
  await expect(page.locator(".books-saved")).toContainText("Drafted words");
  await expect(words).toBeFocused();
  await page.getByRole("button", { name: "Save the words of Page 2" }).click();
  await expect(page.getByText("Saved Page 2.")).toBeVisible();
});

test("prices are not announced, and focus stays in the step after a move, a removal and a reload", async ({ page }) => {
  const m = fresh();
  m.projects.items.push(withBrief());
  await open(page, m, "#books/sukkot/manuscript/describe");
  await expect(page.getByRole("button", { name: /^Write a new outline \(about/ })).toBeVisible();
  // One live region for the page's messages; the price lines are plain text tied to their buttons.
  await expect(page.locator(".books-spend [aria-live]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Write a new outline \(about/ })).toHaveAccessibleDescription(
    /About \$/,
  );

  await page.goto(`/admin.html${PAGES}`);
  await editPage(page, "Page 1");
  await page.getByRole("button", { name: "Move Page 1 down" }).click();
  await expect(page.getByText("Moved Page 1 down.")).toBeVisible();
  await expect(page.locator('[data-key="move-1-down"]')).toBeFocused();

  // The page that moved is now the second one, and its editor is still open.
  await page.getByRole("button", { name: "Remove Page 2" }).click();
  await page.getByRole("button", { name: "Yes, remove Page 2" }).click();
  await expect(page.getByText("Removed Page 2.")).toBeVisible();
  const inStep = await page.evaluate(() => {
    const a = document.activeElement;
    return a !== document.body && !!a?.closest(".books-step");
  });
  expect(inStep).toBe(true);
});

test("a queued move after a queued remove says plainly that the item is gone, not an error", async ({ page }) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(drafted());
  m.projects.delayMs = 800;
  await open(page, m, OUTLINE);
  await page.getByRole("button", { name: "Remove outline item 2" }).click();
  await page.getByRole("button", { name: "Move outline item 2 down" }).click();
  await expect(page.getByText("That outline item is no longer in the book, so it was not moved.")).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText("That did not work.")).toHaveCount(0);
  await expect(page.locator(".adm-msg.bad")).toHaveCount(0);
  expect(sent(m, "PUT", "projects/sukkot/outline")).toHaveLength(1);
});

test("two quick add-page clicks: the second list is built from the first result", async ({ page }) => {
  test.slow();
  const m = fresh();
  m.projects.items.push(drafted());
  m.projects.delayMs = 800;
  await open(page, m, PAGES);
  await page.getByText("Add a page at the end").click();
  await page.getByLabel("Title of the new page").fill("A last page");
  await page.getByLabel("Words of the new page").fill("The end.");
  const add = page.getByRole("button", { name: "Add the page" });
  await add.click();
  await expect(add).toBeDisabled();
  await add.evaluate((b: HTMLButtonElement) => {
    b.disabled = false;
    b.click();
  });
  await expect.poll(() => sent(m, "PUT", "projects/sukkot/pages")).toHaveLength(2);
  const puts = sent(m, "PUT", "projects/sukkot/pages");
  expect(numbersOf(puts[0], "pages")).toHaveLength(5);
  expect(numbersOf(puts[1], "pages")).toHaveLength(6);
});
