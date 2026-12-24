// The guided book wizard in /admin.html (hosted-admin mock, tests/e2e/admin-mock.ts): New book, the three parts of the
// Manuscript step each with its own address, the frame every step shares, and the contrast of the book screens in
// both color modes. Nothing leaves localhost; synthetic text only.
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin, mockPage, mockProject, newProjects } from "./admin-mock";

const hash = (page: Page) => new URL(page.url()).hash;
const runBox = (page: Page) => page.getByRole("region", { name: "Work in progress" });
const posted = (ps: ReturnType<typeof newProjects>, path: string) =>
  ps.calls.filter((c) => c.method === "POST" && c.path === path);
const puts = (ps: ReturnType<typeof newProjects>, path: string) =>
  ps.calls.filter((c) => c.method === "PUT" && c.path === path);

const drafted = () =>
  mockProject({
    id: "esther",
    title: "Esther",
    pages: [mockPage(0), mockPage(1), mockPage(2), mockPage(3)],
    outline: [0, 1, 2, 3].map((n) => ({ number: n, title: `Item ${n}`, summary: "About it.", references: [] })),
    brief: { topic: "A queen.", passages: "", ages: "", pageCount: 4, keyMessage: "", notes: "" },
  });

test.describe("book wizard", () => {
  test("a whole start without a manuscript: New book, describe, outline, pages, Approve text", async ({ page }) => {
    test.slow();
    const ps = newProjects();
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/new");
    await page.getByLabel("What is the book called?").fill("The Story of Esther");
    await expect(page.getByText("Web name: the-story-of-esther")).toBeVisible();
    // "No, help me write it" is the first choice and is chosen.
    await expect(page.getByRole("radio", { name: /^No, help me write it/ })).toBeChecked();
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByRole("heading", { name: "Part 1 of 3: Describe the book" })).toBeVisible();
    expect(hash(page)).toBe("#books/the-story-of-esther/manuscript/describe");
    expect(posted(ps, "projects")[0]?.body).toEqual({ id: "the-story-of-esther", title: "The Story of Esther" });
    await expect(page.getByText("Step 1 of 5")).toBeVisible();
    await expect(page.getByText(/What to do now:/)).toBeVisible();
    // Next is off and says why.
    const next = page.getByRole("button", { name: "Next: Check the outline" });
    await expect(next).toBeDisabled();
    await expect(next).toHaveAccessibleDescription("The outline opens once it is written.");
    // Only the work to do is filled: Write the outline, not the disabled Next.
    await expect(page.getByRole("button", { name: /^Write the outline/ })).toHaveClass(/primary/);
    await expect(page.locator("button.primary")).toHaveCount(1);

    await page.getByRole("button", { name: "Start from the idea Purim" }).click();
    await expect(page.getByLabel("Passages to follow")).toHaveValue("Esther 1-10");
    await page.getByLabel("Number of pages").fill("4");
    await page.getByRole("button", { name: /^Write the outline \(about \$0\.40\)/ }).click();
    await expect(page.getByRole("heading", { name: "Part 2 of 3: Check the outline" })).toBeVisible({ timeout: 30000 });
    expect(hash(page)).toBe("#books/the-story-of-esther/manuscript/outline");
    await page.getByRole("button", { name: /^Write the pages \(about/ }).click();
    await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible({
      timeout: 30000,
    });
    // The part's work is done: Next is the one filled button.
    await expect(page.getByRole("button", { name: "Next: Approve text" })).toHaveClass(/primary/);
    await expect(page.locator("button.primary")).toHaveCount(1);
    await page.getByRole("button", { name: "Next: Approve text" }).click();
    await expect(page.getByRole("heading", { name: "Approve text", level: 3 })).toBeVisible();
    await expect(page.getByText("Step 2 of 5")).toBeVisible();
    expect(posted(ps, "projects/the-story-of-esther/run").map((c) => (c.body as { stage: string }).stage)).toEqual([
      "outline",
      "drafts",
    ]);
  });

  test("a file you already have: New book opens the upload part, and the pages follow", async ({ page }) => {
    const ps = newProjects();
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/new");
    await page.getByLabel("What is the book called?").fill("Our Story");
    await page.getByRole("radio", { name: /^Yes, I have a Word or LibreOffice file/ }).check();
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByRole("heading", { name: "Part 1 of 3: Upload your file" })).toBeVisible();
    expect(hash(page)).toBe("#books/our-story/manuscript/upload");
    // A plain link switches to writing instead, and back.
    await page.getByRole("link", { name: /^I do not have a file/ }).click();
    await expect(page.getByRole("heading", { name: "Part 1 of 3: Describe the book" })).toBeVisible();
    await page.getByRole("link", { name: /^I already have the story in a file/ }).click();
    await page.getByLabel("Manuscript file (.docx or .odt)").setInputFiles({
      name: "story.odt",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("not really a document"),
    });
    await page.getByRole("button", { name: "Upload the file" }).click();
    await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible();
    expect(hash(page)).toBe("#books/our-story/manuscript/pages");
  });

  test("the web name follows the title; a title with no usable letters opens the field with a reason", async ({
    page,
  }) => {
    const ps = newProjects();
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/new");
    await page.getByLabel("What is the book called?").fill("  Ruth & Naomi: A Harvest!  ");
    await expect(page.getByText("Web name: ruth-naomi-a-harvest")).toBeVisible();
    await page.getByLabel("What is the book called?").fill("מגילת אסתר");
    await expect(page.getByText(/We could not make a web name from this title/)).toBeVisible();
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByLabel("Web name", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Web name", { exact: true })).toBeFocused();
    await expect(page.getByText(/The title has no letters or digits we can use/)).toBeVisible();
    expect(posted(ps, "projects")).toHaveLength(0);
    // A web name typed by hand is used, and "new" is refused.
    await page.getByLabel("Web name", { exact: true }).fill("new");
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByText(/"new" cannot be a web name here/)).toBeVisible();
    await page.getByLabel("Web name", { exact: true }).fill("megillat-esther");
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByRole("heading", { name: "מגילת אסתר", level: 2 })).toBeVisible();
    expect(posted(ps, "projects")[0]?.body).toEqual({ id: "megillat-esther", title: "מגילת אסתר" });
  });

  test("idea buttons fill empty fields only and never overwrite typed words", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(mockProject({ id: "esther", title: "Esther" }));
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/describe");
    const topic = page.getByLabel("What the book is about");
    const passages = page.getByLabel("Passages to follow");
    await page.getByRole("button", { name: "Start from the idea Passover" }).click();
    await expect(passages).toHaveValue("Exodus 1-15");
    const first = await topic.inputValue();
    expect(first).not.toBe("");
    // Both are filled now: another idea changes neither.
    await page.getByRole("button", { name: "Start from the idea Sukkot" }).click();
    await expect(topic).toHaveValue(first);
    await expect(passages).toHaveValue("Exodus 1-15");
    // Typed words stay, and only the empty field is filled.
    await topic.fill("My own few words.");
    await passages.fill("");
    await page.getByRole("button", { name: "Start from the idea Shavuot" }).click();
    await expect(topic).toHaveValue("My own few words.");
    await expect(passages).toHaveValue("Exodus 19-20; Ruth");
    await page.getByRole("button", { name: "My own idea" }).click();
    await expect(topic).toBeFocused();
    await expect(topic).toHaveValue("My own few words.");
  });

  test("when the brief cannot be saved in the same click, no work starts and the words stay", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(mockProject({ id: "esther", title: "Esther" }));
    await mockAdmin(page, { projects: ps });
    await page.route("**/api/admin/projects/esther/brief", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "the store is busy" }),
      }),
    );
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await page.getByLabel("What the book is about").fill("A queen and a king.");
    await page.getByRole("button", { name: /^Write the outline \(about/ }).click();
    await expect(page.getByText(/That did not work\. The store is busy/)).toBeVisible();
    expect(posted(ps, "projects/esther/run")).toHaveLength(0);
    await expect(page.getByLabel("What the book is about")).toHaveValue("A queen and a king.");
    await expect(page.getByRole("button", { name: /^Write the outline \(about/ })).toBeEnabled();
  });

  test("reload and Back work in each part", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await page.getByRole("button", { name: "Next: Check the outline" }).click();
    await expect(page.getByRole("heading", { name: "Part 2 of 3: Check the outline" })).toBeVisible();
    await page.getByRole("button", { name: "Next: Read the pages" }).click();
    await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible();
    for (const [title, h] of [
      ["Part 3 of 3: Read and edit the pages", "pages"],
      ["Part 2 of 3: Check the outline", "outline"],
      ["Part 1 of 3: Describe the book", "describe"],
    ] as const) {
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      expect(hash(page)).toBe(`#books/esther/manuscript/${h}`);
      await page.reload();
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      expect(hash(page)).toBe(`#books/esther/manuscript/${h}`);
      if (h !== "describe") await page.goBack();
    }
    // The project opens on the part that is next to do: its pages.
    await page.goto("/admin.html#books/esther/manuscript");
    await expect(page.getByRole("heading", { name: "Part 3 of 3: Read and edit the pages" })).toBeVisible();
    expect(hash(page)).toBe("#books/esther/manuscript/pages");
  });

  test("going to another page with unsaved words saves them first, and stays when the save fails", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/pages");
    await page.getByRole("button", { name: /^Page 1(?!\d)/ }).click();
    const words = page.getByLabel("Words of Page 1", { exact: true });
    await words.fill("Typed on page one.");
    await page.route("**/api/admin/projects/esther/pages/1", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "no luck" }) }),
    );
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText(/That did not work\. No luck/)).toBeVisible();
    await expect(words).toHaveValue("Typed on page one.");
    await expect(page.getByLabel("Words of Page 2", { exact: true })).toHaveCount(0);
    await page.unroute("**/api/admin/projects/esther/pages/1");
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByLabel("Words of Page 2", { exact: true })).toBeVisible();
    await expect(page.getByText("Saved Page 1.")).toBeVisible();
    expect(puts(ps, "projects/esther/pages/1").length).toBeGreaterThan(0);
    // The saved words are there when the page is opened again.
    await page.getByRole("button", { name: /^Page 1(?!\d)/ }).click();
    await expect(page.getByLabel("Words of Page 1", { exact: true })).toHaveValue("Typed on page one.");
  });

  test("a run that ends while words are typed does not move the person", async ({ page }) => {
    test.slow();
    const ps = newProjects();
    ps.items.push(mockProject({ id: "esther", title: "Esther" }));
    await mockAdmin(page, { projects: ps });
    // A move that the program made by itself would be allowed through here, so the test sees it.
    page.on("dialog", (d) => void d.accept());
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await page.getByLabel("What the book is about").fill("A queen and a king.");
    await page.getByRole("button", { name: /^Write the outline \(about/ }).click();
    await expect(runBox(page).getByRole("progressbar")).toBeVisible();
    await expect(page.getByText(/You can keep this page open or close it/)).toBeVisible();
    await page.getByLabel("Ages", { exact: true }).fill("5 to 8");
    await expect(runBox(page).getByText("The last run finished. It spent $0.40.")).toBeVisible({ timeout: 30000 });
    expect(hash(page)).toBe("#books/esther/manuscript/describe");
    await expect(page.getByLabel("Ages", { exact: true })).toHaveValue("5 to 8");
    // The way on is the footer button; leaving asks first because the age is not saved (the dialog is accepted above).
    await page.getByRole("button", { name: "Next: Check the outline" }).click();
    await expect(page.getByRole("heading", { name: "Part 2 of 3: Check the outline" })).toBeVisible();
  });

  test("the books list: Library listing, Read the book in a new tab, and a line that leads to New book", async ({
    page,
  }) => {
    await mockAdmin(page);
    await page.goto("/admin.html#books");
    const row = page.getByRole("row", { name: /hanukkah/ });
    await expect(row.getByRole("button", { name: "Library listing of hanukkah" })).toBeVisible();
    const read = row.getByRole("link", { name: /^Read the book/ });
    await expect(read).toHaveAttribute("href", "/?book=hanukkah");
    await expect(read).toHaveAttribute("target", "_blank");
    await expect(read).toHaveAttribute("rel", /noopener/);
    await expect(page.getByText(/You have no book in progress\./)).toBeVisible();
    await page.getByRole("link", { name: "New book" }).click();
    await expect(page.getByRole("heading", { name: "New book", level: 2 })).toBeVisible();
  });

  test("pages that have words: the new outline says what it leaves alone, and rewriting is a separate, confirmed choice", async ({
    page,
  }) => {
    test.slow();
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await expect(page.getByText(/already has 3 pages with words\. A new outline does not change them/)).toBeVisible();
    await page.goto("/admin.html#books/esther/manuscript/outline");
    // Nothing to write: no $0.00 button, and Next is the filled one.
    await expect(page.getByText("All pages are written.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Write the pages \(/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next: Read the pages" })).toHaveClass(/primary/);
    await page.getByRole("button", { name: "Write these pages again" }).click();
    const box = page.getByRole("group", { name: "Write the pages again?" });
    await expect(box).toContainText("This writes 3 pages (0 approved) again from the outline.");
    await expect(box).toContainText("takes back their approval");
    await expect(page.getByRole("button", { name: "Keep my pages" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
    expect(posted(ps, "projects/esther/run")).toHaveLength(0);
    await page.getByRole("button", { name: "Write these pages again" }).click();
    await page.getByRole("button", { name: /^Yes, write 3 pages again \(about/ }).click();
    await expect.poll(() => posted(ps, "projects/esther/run")).toHaveLength(1);
    expect(posted(ps, "projects/esther/run")[0]?.body).toMatchObject({ stage: "drafts", pages: [1, 2, 3], redo: true });
  });

  test("a locked text says how rewriting unlocks it", async ({ page }) => {
    const ps = newProjects();
    const locked = drafted();
    locked.pages = [0, 1, 2, 3].map((n) => mockPage(n, true));
    ps.items.push(locked);
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await expect(page.getByText(/The text is locked now, because every page is approved/)).toBeVisible();
  });

  test("an upload over pages asks first, keeps the pages when cancelled and sends nothing", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/upload");
    await expect(
      page.getByText(/The book has 4 pages \(0 approved\)\. Uploading a file replaces all of them/),
    ).toBeVisible();
    await page.getByLabel("Manuscript file (.docx or .odt)").setInputFiles({
      name: "story.odt",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("x"),
    });
    await page.getByRole("button", { name: "Upload the file" }).click();
    const box = page.getByRole("group", { name: "Replace the pages?" });
    await expect(box).toContainText(
      "This replaces all 4 pages (0 approved) with the pages of story.odt. Replace them?",
    );
    await expect(page.getByRole("button", { name: "Keep my pages" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
    await expect(page.getByRole("button", { name: "Upload the file" })).toBeFocused();
    expect(puts(ps, "projects/esther/manuscript")).toHaveLength(0);
    await page.getByRole("button", { name: "Upload the file" }).click();
    await page.getByRole("button", { name: "Yes, replace the pages" }).click();
    await expect(page.getByText("The file was read. Here are its pages.")).toBeVisible();
    expect(puts(ps, "projects/esther/manuscript")).toHaveLength(1);
  });

  test('the title "New", a taken web name on leaving the title, and letters like ß and ø', async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/new");
    await page.getByLabel("What is the book called?").fill("Straße Østergård");
    await expect(page.getByText("Web name: strasse-ostergard")).toBeVisible();
    await page.getByLabel("What is the book called?").fill("Esther");
    await page.getByLabel("Subtitle (optional)").focus();
    await expect(page.getByText(/A book with this web name already exists/)).toBeVisible();
    await page.getByLabel("What is the book called?").fill("New");
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByText(/Add a word to the title, or change the web name/)).toBeVisible();
    expect(posted(ps, "projects")).toHaveLength(0);
  });

  test("a book started with a file and no pages reopens on Upload; the open page is in the address", async ({
    page,
  }) => {
    const ps = newProjects();
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/new");
    await page.getByLabel("What is the book called?").fill("Our File");
    await page.getByRole("radio", { name: /^Yes, I have a Word or LibreOffice file/ }).check();
    await page.getByRole("button", { name: "Start the book" }).click();
    await expect(page.getByRole("heading", { name: "Part 1 of 3: Upload your file" })).toBeVisible();
    await page.goto("/admin.html#books/our-file/manuscript");
    await expect(page.getByRole("heading", { name: "Part 1 of 3: Upload your file" })).toBeVisible();
    // Part 3: the page that is open stays after a reload.
    ps.items.push(drafted());
    await page.goto("/admin.html#books/esther/manuscript/pages");
    await page.getByRole("button", { name: /^Page 2(?!\d)/ }).click();
    await expect.poll(() => hash(page)).toBe("#books/esther/manuscript/pages/2");
    await page.reload();
    await expect(page.getByLabel("Words of Page 2", { exact: true })).toBeVisible();
  });

  test("save then run: a conflict and a refused limit start nothing and keep the words", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(mockProject({ id: "esther", title: "Esther" }));
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/describe");
    await page.getByLabel("What the book is about").fill("A queen and a king.");
    ps.conflictNext = true;
    await page.getByRole("button", { name: /^Write the outline \(about/ }).click();
    await expect(page.getByText("Not saved.")).toBeVisible();
    expect(posted(ps, "projects/esther/run")).toHaveLength(0);
    await expect(page.getByLabel("What the book is about")).toHaveValue("A queen and a king.");
    await page.getByRole("button", { name: "Reload the newest version" }).click();
    ps.capRefuseNext = true;
    await page.getByRole("button", { name: /^Write the outline \(about/ }).click();
    await expect(page.getByRole("region", { name: "Spending limit reached" })).toBeVisible();
    expect(puts(ps, "projects/esther/brief").length).toBeGreaterThan(0);
    await expect(runBox(page).getByRole("progressbar")).toHaveCount(0);
    await expect(page.getByLabel("What the book is about")).toHaveValue("A queen and a king.");
  });

  test("two quick saves: moving on while a save goes saves once, and both pages keep their words", async ({ page }) => {
    test.slow();
    const ps = newProjects();
    ps.items.push(drafted());
    ps.delayMs = 700;
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/pages");
    await page.getByRole("button", { name: /^Page 1(?!\d)/ }).click();
    await page.getByLabel("Words of Page 1", { exact: true }).fill("First, typed.");
    await page.getByRole("button", { name: "Save the words of Page 1" }).click();
    await page.getByRole("button", { name: "Next page" }).click();
    await page.getByLabel("Words of Page 2", { exact: true }).fill("Second, typed.");
    await page.getByRole("button", { name: "Save the words of Page 2" }).click();
    await expect(page.getByText("Saved Page 2.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(puts(ps, "projects/esther/pages/1")).toHaveLength(1);
    expect(puts(ps, "projects/esther/pages/2")).toHaveLength(1);
    await expect(page.getByLabel("Words of Page 2", { exact: true })).toHaveValue("Second, typed.");
    ps.delayMs = 0;
    await page.getByRole("button", { name: /^Page 1(?!\d)/ }).click();
    await expect(page.getByLabel("Words of Page 1", { exact: true })).toHaveValue("First, typed.");
  });

  test("books list: every action of every row is fully inside the window from 360 to 1280 px", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    const listed = (id: string, status: string) => ({
      id,
      title: `A long title for the book ${id}`,
      language: "en",
      status,
      sortOrder: 1,
      version: "1.0.0",
      personalizable: false,
      bundle: { kind: "static", bookUrl: `/books/${id}/book.json` },
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    await mockAdmin(page, { projects: ps, catalog: [listed("purim-tale", "published"), listed("hanukkah", "draft")] });
    for (const width of [360, 390, 834, 990, 1100, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/admin.html#books");
      await expect(page.getByRole("table", { name: "Books and drafts" })).toBeVisible();
      const rows = page.getByRole("table", { name: "Books and drafts" }).locator("tbody tr");
      expect(await rows.count()).toBeGreaterThan(2);
      const outside = await page.evaluate(() => {
        const bad: string[] = [];
        for (const el of Array.from(document.querySelectorAll(".books-card-actions .btn, .books-actions .btn"))) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.left < 0 || r.right > window.innerWidth + 0.5)
            bad.push(`${el.textContent} ${Math.round(r.left)}-${Math.round(r.right)}`);
        }
        return {
          bad,
          sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      expect(outside.bad, `${width}px`).toEqual([]);
      expect(outside.sideways, `${width}px scrolls sideways`).toBe(false);
    }
  });

  test("only a visible button is filled: typing in an item makes Save the outline the filled one", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/outline");
    await expect(page.getByText("All pages are written.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next: Read the pages" })).toHaveClass(/primary/);
    await page.locator(".books-item > summary").first().click();
    await page.getByLabel("Title of outline item 1", { exact: true }).fill("A new title");
    const filled = page.locator("button.primary");
    await expect(filled).toHaveCount(1);
    await expect(filled).toHaveText("Save the outline");
    await expect(filled).toBeVisible();
    // The question about writing pages again takes the filled button while it is asked, and gives it back.
    await page.getByRole("button", { name: "Write these pages again" }).click();
    await expect(filled).toHaveText("Keep my pages");
    await expect(filled).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(filled).toHaveText("Save the outline");
  });

  test("the upload question has one filled button, and Escape works however often it was asked", async ({ page }) => {
    const ps = newProjects();
    ps.items.push(drafted());
    await mockAdmin(page, { projects: ps });
    await page.goto("/admin.html#books/esther/manuscript/upload");
    await page.getByLabel("Manuscript file (.docx or .odt)").setInputFiles({
      name: "story.odt",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("x"),
    });
    const filled = page.locator("button.primary");
    // The pages are there, so the way on is the filled one until the question is asked.
    await expect(filled).toHaveText("Next: Read the pages");
    for (let i = 0; i < 3; i++) {
      await page.getByRole("button", { name: "Upload the file" }).click();
      await expect(filled).toHaveCount(1);
      await expect(filled).toHaveText("Keep my pages");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("group", { name: "Replace the pages?" })).toBeHidden();
      await expect(filled).toHaveText("Next: Read the pages");
    }
    expect(puts(ps, "projects/esther/manuscript")).toHaveLength(0);
    await page.getByRole("button", { name: "Upload the file" }).click();
    await page.getByRole("button", { name: "Yes, replace the pages" }).click();
    await expect.poll(() => puts(ps, "projects/esther/manuscript")).toHaveLength(1);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`the book screens have readable text and no sideways scroll (${scheme})`, async ({ page }) => {
      const ps = newProjects();
      ps.items.push(drafted());
      const listed = {
        id: "esther",
        title: "Esther",
        language: "en",
        status: "published",
        sortOrder: 1,
        version: "1.0.0",
        personalizable: false,
        bundle: { kind: "static", bookUrl: "/books/esther/book.json" },
        updatedAt: "2026-12-01T09:00:00.000Z",
      };
      await mockAdmin(page, { projects: ps, catalog: [listed] });
      await page.emulateMedia({ colorScheme: scheme });
      const shots = process.env.WIZARD_SHOTS;
      const addresses: Array<[string, RegExp]> = [
        ["#books/new", /Do you already have the story written\?/],
        ["#books/esther/manuscript/describe", /Part 1 of 3: Describe the book/],
        ["#books/esther/manuscript/upload", /Part 1 of 3: Upload your file/],
        ["#books/esther/manuscript/outline", /Part 2 of 3/],
        ["#books/esther/manuscript/pages", /Part 3 of 3/],
        ["#books/esther/approve", /Step 2 of 5/],
        ["#books/esther/edit", /Library listing of esther/],
      ];
      for (const [i, [at, seen]] of addresses.entries()) {
        await page.goto(`/admin.html${at}`);
        await expect(page.locator("main")).toContainText(seen);
        if (at.endsWith("outline")) await page.locator(".books-item > summary").first().click();
        const low = await page.evaluate(() => {
          const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number);
          const lum = ([r = 0, g = 0, b = 0]: number[]): number => {
            const f = (v: number): number => {
              const x = v / 255;
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const backdrop = (el: Element): number[] => {
            for (let n: Element | null = el; n; n = n.parentElement) {
              const c = rgb(getComputedStyle(n).backgroundColor);
              if (c.length >= 3 && (c[3] ?? 1) > 0.9) return c;
            }
            return [255, 255, 255];
          };
          const bad: string[] = [];
          for (const el of Array.from(document.querySelectorAll("main *"))) {
            if (!(el instanceof HTMLElement) || !el.checkVisibility()) continue;
            if (el.closest(":disabled, .locked, .sr-only, [hidden]")) continue;
            const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim());
            if (!own) continue;
            const fg = rgb(getComputedStyle(el).color);
            const a = lum(fg);
            const b = lum(backdrop(el));
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            if (ratio < 4.5)
              bad.push(`${el.tagName} "${(el.textContent ?? "").trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
          }
          return { bad, sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth };
        });
        expect(low.bad, `${at} ${scheme}`).toEqual([]);
        expect(low.sideways, `${at} ${scheme} scrolls sideways`).toBe(false);
        if (shots)
          await page.screenshot({ path: `${shots}/${scheme}-${page.viewportSize()?.width}-${i}.png`, fullPage: true });
      }
    });
  }
});
