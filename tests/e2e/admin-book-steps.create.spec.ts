// Suggested questions, the page list of Characters and scenes and Pictures, and the Preview link on every step of
// /admin.html, against the hosted-admin mock (tests/e2e/admin-mock.ts). Nothing leaves localhost; synthetic books.
import { expect, type Page, test } from "@playwright/test";
import {
  type MockProject,
  mockAdmin,
  mockColoring,
  mockPage,
  mockPicture,
  mockProject,
  newProjects,
} from "./admin-mock";

/** A cover and three approved pages with scenes, accepted pictures and coloring pages: every step is open. */
const complete = (): MockProject => {
  const p = mockProject({
    id: "sukkot",
    title: "The Sukkot Story",
    pages: [0, 1, 2, 3].map((n) => mockPage(n, true)),
    style: { imageStyle: "Soft watercolor.", coloringStyle: "Clean outlines.", promptRules: [] },
    cast: [{ id: "maya", description: "A girl.", main: true, sheet: "maya-0.png", approved: true, previous: null }],
  });
  for (const pg of p.pages) {
    pg.scene = { prompt: `Scene ${pg.number}.`, alt: `Alt of page ${pg.number}.`, cast: ["maya"] };
    mockPicture(pg, `p${pg.number}-a.jpg`);
    if (pg.number !== 0) mockColoring(pg, `p${pg.number}-c.png`);
  }
  return p;
};

async function open(page: Page, project: MockProject, hash: string) {
  const projects = newProjects();
  projects.items.push(project);
  await mockAdmin(page, { projects });
  await page.goto(`/admin.html${hash}`);
  await expect(page.getByRole("heading", { level: 3 }).first()).toBeVisible();
  return projects;
}

const runBodies = (ps: ReturnType<typeof newProjects>) =>
  ps.calls.filter((c) => c.method === "POST" && c.path === "projects/sukkot/run").map((c) => c.body);
const hashOfPage = (page: Page) => page.evaluate(() => location.hash);
const scene = (page: Page, n: number) => page.getByLabel(`Scene of Page ${n}`, { exact: true });
const rows = (page: Page, list: "Scenes" | "Pictures") =>
  page.getByRole("list", { name: list, exact: true }).getByRole("button");
const wide = (page: Page) => page.setViewportSize({ width: 1280, height: 900 });
const pageRow = (page: Page, n: number) =>
  page.getByRole("list", { name: "Pages", exact: true }).getByRole("button", { name: new RegExp(`^Page ${n}\\b`) });

test("suggest questions for every page that has none", async ({ page }) => {
  const ps = await open(page, complete(), "#books/sukkot/manuscript/pages");
  const block = page.getByRole("region", { name: "Suggested questions" });
  await expect(block).toContainText("3 pages have no questions for the reader yet.");
  await block.getByRole("button", { name: /^Suggest questions/ }).click();
  await expect(block).toHaveCount(0, { timeout: 20000 });
  expect(runBodies(ps)).toEqual([expect.objectContaining({ stage: "questions" })]);
  expect(runBodies(ps)[0]).not.toHaveProperty("pages");
  await pageRow(page, 1).click();
  await expect(page.getByLabel("Questions of Page 1")).toHaveValue(/What happens on page 1\?/);
});

test("suggest questions for one page resets its approval", async ({ page }) => {
  const ps = await open(page, complete(), "#books/sukkot/manuscript/pages");
  await pageRow(page, 2).click();
  await expect(pageRow(page, 2)).toContainText("Approved");
  await page
    .getByRole("group", { name: "Suggestions for Page 2" })
    .getByRole("button", { name: /^Suggest questions/ })
    .click();
  await expect(page.getByLabel("Questions of Page 2")).toHaveValue(/page 2/, { timeout: 20000 });
  await expect(pageRow(page, 2)).toContainText("Not approved");
  expect(runBodies(ps)).toEqual([expect.objectContaining({ stage: "questions", pages: [2] })]);
});

test("refused pages name the button each page shows", async ({ page }) => {
  const p = complete();
  const second = p.pages[2];
  if (second) second.questions = ["Who is there?"];
  const ps = await open(page, p, "#books/sukkot/manuscript/pages");
  ps.refusePages = [1];
  await page
    .getByRole("region", { name: "Suggested questions" })
    .getByRole("button", { name: /^Suggest questions/ })
    .click();
  const refused = page.getByRole("region", { name: "No questions" });
  await expect(refused).toContainText("1 page got no questions", { timeout: 20000 });
  await expect(refused).toContainText("Use Suggest questions on Page 1 to try again.");
  await expect(page.getByText(/could not be drawn/)).toHaveCount(0);

  ps.refusePages = [2];
  await pageRow(page, 2).click();
  await page
    .getByRole("group", { name: "Suggestions for Page 2" })
    .getByRole("button", { name: /^Suggest again/ })
    .click();
  await expect(refused).toContainText("Use Suggest again on Page 2 to try again.", { timeout: 20000 });
  await expect(page.getByText(/could not be drawn/)).toHaveCount(0);
});

test("scenes: three numbered parts, and Next saves the typed scene", async ({ page }) => {
  await wide(page);
  const ps = await open(page, complete(), "#books/sukkot/setup/1");
  for (const name of ["1. Style", "2. Characters", "3. Scenes"])
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await scene(page, 1).fill("A booth under stars.");
  await page.getByRole("button", { name: "Next: Page 2", exact: true }).click();
  await expect(scene(page, 2)).toBeVisible();
  const saves = ps.calls.filter((c) => c.method === "PUT" && c.path === "projects/sukkot/pages/1/scene");
  expect(saves.map((c) => c.body)).toEqual([expect.objectContaining({ prompt: "A booth under stars." })]);
});

for (const status of [409, 500]) {
  test(`scenes: a save answering ${status} keeps the scene open with the error`, async ({ page }) => {
    await wide(page);
    await open(page, complete(), "#books/sukkot/setup/1");
    await page.route("**/api/admin/projects/sukkot/pages/1/scene", (route) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: "Not saved" }) }),
    );
    await scene(page, 1).fill("A booth under stars.");
    await page.getByRole("button", { name: "Next: Page 2", exact: true }).click();
    await expect(page.getByText("This scene was not saved, so it stays open.")).toBeVisible();
    await expect(scene(page, 1)).toHaveValue("A booth under stars.");
    await expect(scene(page, 1)).toHaveAttribute("aria-invalid", "true");
    await expect(scene(page, 1)).toHaveAccessibleDescription(/This scene was not saved, so it stays open\./);
    await expect(scene(page, 2)).toHaveCount(0);
    await expect(rows(page, "Scenes").nth(1)).toHaveAttribute("aria-current", "page");
  });
}

test("deep links open page 3 of Characters and scenes and of Pictures", async ({ page }) => {
  await wide(page);
  await open(page, complete(), "#books/sukkot/setup/3");
  await expect(scene(page, 3)).toHaveValue("Scene 3.");
  await expect(rows(page, "Scenes").nth(3)).toHaveAttribute("aria-current", "page");
  await page.goto("/admin.html#books/sukkot/pictures/3");
  await expect(page.getByRole("heading", { name: "Page 3: Page 3 title" })).toBeVisible();
  await expect(rows(page, "Pictures").nth(3)).toHaveAttribute("aria-current", "page");
});

for (const [step, list] of [
  ["setup", "Scenes"],
  ["pictures", "Pictures"],
] as const) {
  test(`${step}: the list marks the open page, moves with arrow keys, and stops at the ends`, async ({ page }) => {
    await wide(page);
    await open(page, complete(), `#books/sukkot/${step}`);
    const row = rows(page, list);
    await expect(row.nth(0)).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("button", { name: "Previous: no page", exact: true })).toBeDisabled();
    await row.nth(0).focus();
    await page.keyboard.press("ArrowDown");
    await expect(row.nth(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(row.nth(3)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(row.nth(2)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(row.nth(0)).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(row.nth(3)).toHaveAttribute("aria-current", "page");
    await expect(row.nth(0)).not.toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("button", { name: "Next: no page", exact: true })).toBeDisabled();
  });

  test(`${step}: a 390px screen uses the page picker without sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, complete(), `#books/sukkot/${step}`);
    const picker = page.getByRole("combobox", { name: "Page to show" });
    await expect(picker).toBeVisible();
    await expect(page.getByRole("list", { name: list, exact: true })).toBeHidden();
    await expect(picker.getByRole("option").nth(3)).toHaveText(/^Page 3: Page 3 title — \S.*/);
    await picker.selectOption("3");
    await expect.poll(() => hashOfPage(page)).toBe(`#books/sukkot/${step}/3`);
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
  });
}

test("pictures: a late Accept answer leaves the address of the step gone to", async ({ page }) => {
  await wide(page);
  const p = complete();
  const second = p.pages[2];
  if (second?.image) second.image.accepted = false;
  const ps = await open(page, p, "#books/sukkot/pictures/2");
  ps.delayMs = 1500;
  const answer = page.waitForResponse((r) => r.url().endsWith("/projects/sukkot/pages/2/picture"));
  const asked = page.waitForRequest((r) => r.url().endsWith("/projects/sukkot/pages/2/picture"));
  await page.getByRole("button", { name: "Accept the picture of Page 2" }).click();
  await asked;
  await page.getByRole("button", { name: "Back: Characters and scenes" }).click();
  await expect(page.getByRole("heading", { name: "Characters and scenes" })).toBeVisible();
  expect(await hashOfPage(page)).toBe("#books/sukkot/setup");
  // The left step is not on screen any more, so nothing shows the answer: let the page finish handling it.
  await (await answer).finished();
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  expect(await hashOfPage(page)).toBe("#books/sukkot/setup");
});

test("every step links to the preview of the book", async ({ page }) => {
  await open(page, complete(), "#books/sukkot/manuscript/pages");
  for (const step of ["manuscript/pages", "approve", "setup", "pictures", "publish"]) {
    await page.goto(`/admin.html#books/sukkot/${step}`);
    await expect(page.getByText(/^Step \d of 5/)).toBeVisible();
    const link = page.getByRole("link", { name: "Preview the book (opens in a new tab)" });
    await expect(link).toHaveAttribute("href", "/?preview=sukkot");
    await expect(link).toHaveAttribute("target", "_blank");
  }
});
