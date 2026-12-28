// The last three engine steps of /admin.html (Characters and scenes, Pictures, Publish) against the hosted-admin mock
// (tests/e2e/admin-mock.ts): sheets approved, pictures accepted and redone, use previous, the spending limit reached
// and raised, publish blocked then done, restore, and no sideways scroll. Nothing leaves localhost; synthetic books.
import { expect, type Page, test } from "@playwright/test";
import {
  type MockCast,
  type MockProject,
  type MockProjects,
  mockAdmin,
  mockColoring,
  mockPage,
  mockPicture,
  mockProject,
  newProjects,
} from "./admin-mock";

const STYLE = { imageStyle: "Soft watercolor.", coloringStyle: "Clean outlines.", promptRules: ["No text."] };
const cast = (over: Partial<MockCast> = {}): MockCast => ({
  id: "maya",
  description: "A girl with a lamp.",
  main: true,
  sheet: null,
  approved: false,
  previous: null,
  ...over,
});

/** Four approved pages (the cover and three), nothing else yet. */
const approved = (over: Partial<MockProject> = {}): MockProject =>
  mockProject({
    id: "sukkot",
    title: "The Sukkot Story",
    pages: [0, 1, 2, 3].map((n) => mockPage(n, true)),
    ...over,
  });

/** With the style, an approved character and a scene on every page: the Pictures step is open. */
const readyForPictures = (): MockProject => {
  const p = approved({ style: STYLE, cast: [cast({ sheet: "maya-0.png", approved: true })] });
  for (const pg of p.pages)
    pg.scene = { prompt: `Scene ${pg.number}.`, alt: `Alt text of page ${pg.number}.`, cast: ["maya"] };
  return p;
};

/** Every picture accepted and every coloring page made, so the book is complete. */
const complete = (): MockProject => {
  const p = readyForPictures();
  for (const pg of p.pages) {
    mockPicture(pg, `p${pg.number}-a.jpg`);
    if (pg.number !== 0) mockColoring(pg, `p${pg.number}-c.png`);
  }
  return p;
};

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

async function open(page: Page, projects: MockProjects, hash: string, catalog: unknown[] = []) {
  const m = await mockAdmin(page, { projects, catalog });
  await page.goto(`/admin.html${hash}`);
  await expect(page.getByRole("heading", { level: 3 }).first()).toBeVisible();
  return m;
}
const withProject = (p: MockProject): MockProjects => {
  const ps = newProjects();
  ps.items.push(p);
  return ps;
};
const sent = (ps: MockProjects, method: string, path: string) =>
  ps.calls.filter((c) => c.method === method && c.path === path);
const runBox = (page: Page) => page.getByRole("region", { name: "Work in progress" });

test("setup: propose, draw sheets, redo with a note, use the earlier sheet and approve", async ({ page }) => {
  test.slow();
  const ps = withProject(approved());
  await open(page, ps, "#books/sukkot/setup");
  await expect(page.getByText(/still to come/)).toBeVisible();
  await page.getByRole("button", { name: /^Propose the style, characters and scenes \(about/ }).click();
  await expect(page.getByLabel("Style of the pictures")).toHaveValue("Soft watercolor.", { timeout: 20000 });
  await openPage(page, "Scenes", "Page 1");
  await expect(page.getByLabel("Scene of Page 1", { exact: true })).toHaveValue("Scene of page 1.");

  await page.getByRole("button", { name: /^Draw the missing character sheets \(about/ }).click();
  await expect(page.getByRole("img", { name: "Character sheet of maya" })).toBeVisible({ timeout: 25000 });
  await expect(page.getByRole("button", { name: /^Draw the missing character sheets/ })).toBeDisabled({
    timeout: 20000,
  });

  await page.getByRole("button", { name: "Redo the sheet of maya with a note" }).click();
  await page.getByLabel("Note for redrawing maya").fill("Make the lamp bigger");
  await page.getByRole("button", { name: /^Redo maya \(about/ }).click();
  await expect(page.getByRole("button", { name: "Use the previous sheet of maya" })).toBeVisible({ timeout: 25000 });
  const runs = sent(ps, "POST", "projects/sukkot/run");
  expect(runs.at(-1)?.body).toMatchObject({
    stage: "sheets",
    cast: ["maya"],
    redo: true,
    note: "Make the lamp bigger",
  });

  await page.getByRole("button", { name: "Use the previous sheet of maya" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/cast/maya/sheet")).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Use the previous sheet of maya" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next: Pictures" })).toBeDisabled();
  await page.getByRole("button", { name: "Approve the sheet of maya" }).click();
  await expect(page.getByRole("button", { name: "Next: Pictures" })).toBeEnabled();
  expect(sent(ps, "PUT", "projects/sukkot/cast/maya/approval")[0]?.body).toMatchObject({ approved: true });
});

test("setup: style, characters and scenes are edited and saved as they are typed", async ({ page }) => {
  const p = readyForPictures();
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/setup");
  await page.getByLabel("Style of the pictures").fill("Bold ink.");
  await page.getByLabel("Description of maya").fill("A girl with a big lamp.");
  await page.getByRole("button", { name: "Save the style and characters" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/setup")).toHaveLength(1);
  expect(sent(ps, "PUT", "projects/sukkot/setup")[0]?.body).toMatchObject({
    style: { imageStyle: "Bold ink." },
    cast: [{ id: "maya", description: "A girl with a big lamp.", main: true }],
  });
  await openPage(page, "Scenes", "Page 1");
  await page.getByLabel("Scene of Page 1", { exact: true }).fill("A booth under stars.");
  await page.getByRole("group", { name: "Characters in the picture of Page 1" }).getByLabel("maya").uncheck();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/pages/1/scene")).toHaveLength(1);
  expect(sent(ps, "PUT", "projects/sukkot/pages/1/scene").slice(-1)[0]?.body).toMatchObject({
    prompt: "A booth under stars.",
    cast: [],
  });
});

test("setup: a tick changed while another save is on its way is not lost", async ({ page }) => {
  const ps = withProject(readyForPictures());
  await open(page, ps, "#books/sukkot/setup");
  await openPage(page, "Scenes", "Page 1");
  const group = page.getByRole("group", { name: "Characters in the picture of Page 1" });
  await page.getByLabel("Scene of Page 1", { exact: true }).fill("A booth under stars.");
  // The first scene save is held back; the tick changes while it is on its way.
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  let first = true;
  await page.route("**/api/admin/projects/sukkot/pages/1/scene", async (route) => {
    if (first) {
      first = false;
      await held;
    }
    await route.fallback();
  });
  const arrived = page.waitForRequest((q) => q.method() === "PUT" && q.url().endsWith("/pages/1/scene"));
  await page.getByRole("button", { name: "Save the scene of Page 1" }).click();
  await arrived;
  await group.getByLabel("maya").uncheck();
  release();
  await expect
    .poll(() => sent(ps, "PUT", "projects/sukkot/pages/1/scene").slice(-1)[0]?.body)
    .toMatchObject({
      cast: [],
    });
  await expect(group.getByLabel("maya")).not.toBeChecked();
  await expect(page.getByText(/That did not work/)).toHaveCount(0);
});

test("setup: a hero tick that is not saved yet survives another save", async ({ page }) => {
  const p = readyForPictures();
  p.family = { setting: "A town.", clothing: "Robes.", heroes: [], notes: [], mouse: { name: "Mo", look: "Small." } };
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/setup");
  const hero = page.getByRole("group", { name: /shown with a face/ }).getByLabel("maya");
  await hero.check();
  // Another save redraws the step; the unsaved tick stays.
  await openPage(page, "Scenes", "Page 1");
  await page.getByLabel("Scene of Page 1", { exact: true }).fill("A booth under stars.");
  await page.getByRole("button", { name: "Save the scene of Page 1" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/pages/1/scene")).toHaveLength(1);
  await expect(page.getByText(/Saved .*Page 1/).first()).toBeVisible();
  await expect(hero).toBeChecked();
});

test("pictures: they appear as they are made; accept, redo with a note, use the earlier one", async ({ page }) => {
  test.slow();
  const ps = withProject(readyForPictures());
  await open(page, ps, "#books/sukkot/pictures");
  await page.getByRole("button", { name: /^Draw the missing pictures \(about \$1\.60\)/ }).click();
  const first = page.getByRole("img", { name: "Alt text of page 0." });
  await expect(first).toBeVisible({ timeout: 20000 });
  await expect(first).toHaveAttribute("loading", "lazy");
  await expect(
    runBox(page)
      .getByText(/Drawing the pictures/)
      .first(),
  ).toBeVisible();
  await openPage(page, "Pictures", "Page 3");
  await expect(page.getByRole("img", { name: "Alt text of page 3." })).toBeVisible({ timeout: 30000 });
  await expect(page.getByText("New", { exact: true })).toHaveCount(4);

  await openPage(page, "Pictures", "Page 1");
  await page.getByRole("button", { name: "Accept the picture of Page 1" }).click();
  await expect(page.getByText("Accepted", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Accept the picture of Page 1" })).toHaveCount(0);

  await openPage(page, "Pictures", "Page 2");
  await page.getByRole("button", { name: "Redo the picture of Page 2 with a note" }).click();
  await page.getByLabel("Note for redrawing Page 2").fill("More stars");
  await page.getByRole("button", { name: /^Redo Page 2 \(about/ }).click();
  await expect(page.getByRole("button", { name: "Use the previous picture of Page 2" })).toBeVisible({
    timeout: 25000,
  });
  expect(sent(ps, "POST", "projects/sukkot/run").at(-1)?.body).toMatchObject({
    stage: "pictures",
    pages: [2],
    redo: true,
    note: "More stars",
  });
  await page.getByRole("button", { name: "Use the previous picture of Page 2" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/pages/2/picture")).toHaveLength(1);
  expect(sent(ps, "PUT", "projects/sukkot/pages/2/picture")[0]?.body).toMatchObject({
    target: "image",
    usePrevious: true,
  });
});

test("coloring pages open for each accepted picture", async ({ page }) => {
  test.slow();
  const p = readyForPictures();
  for (const pg of p.pages) mockPicture(pg, `p${pg.number}-a.jpg`, pg.number === 1);
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/pictures");
  await openPage(page, "Pictures", "Page 1");
  await expect(page.getByRole("list", { name: "Coloring pages" }).getByRole("listitem")).toHaveCount(1);
  await expect(
    page.getByText("Page 2 and Page 3 get their coloring pages after their pictures are accepted."),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Make the missing coloring pages \(about/ }).click();
  await expect(page.getByRole("img", { name: "Coloring page for Page 1" })).toBeVisible({ timeout: 25000 });
  expect(sent(ps, "POST", "projects/sukkot/run").at(-1)?.body).toMatchObject({ stage: "coloring" });
});

test("the spending limit: the page says what was finished and the limit can be raised", async ({ page }) => {
  test.slow();
  const ps = withProject(readyForPictures());
  ps.capItems = 2;
  await open(page, ps, "#books/sukkot/pictures");
  await page.getByRole("button", { name: /^Draw the missing pictures \(about/ }).click();
  const notice = page.getByRole("region", { name: "Spending limit reached" });
  await expect(notice).toBeVisible({ timeout: 30000 });
  await expect(notice.getByText(/2 of 4 pictures and 0 of 0 coloring pages are made/)).toBeVisible();
  await notice.getByLabel("New limit for this book, in dollars").fill("30");
  await notice.getByRole("button", { name: "Raise the limit" }).click();
  await expect(page.getByText("The limit for this book is now $30.00.")).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(sent(ps, "PUT", "projects/sukkot")[0]?.body).toMatchObject({ capUsd: 30 });
  await expect(page.getByText(/of the \$30\.00 limit for this book/).first()).toBeVisible();
  await page.getByRole("button", { name: /^Draw the missing pictures \(about/ }).click();
  await openPage(page, "Pictures", "Page 3");
  await expect(page.getByRole("img", { name: "Alt text of page 3." })).toBeVisible({ timeout: 30000 });
});

test("a picture that fails offers Reload, and pictures have alt text and load lazily", async ({ page }) => {
  const ps = withProject(complete());
  ps.failFiles = ["p1-a.jpg"];
  await open(page, ps, "#books/sukkot/pictures");
  await openPage(page, "Pictures", "Page 1");
  await expect(page.getByText("This picture could not be shown")).toBeVisible();
  await page.getByRole("button", { name: /^Reload the picture/ }).click();
  const img = page.getByRole("img", { name: "Alt text of page 1." });
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute("loading", "lazy");
});

test("publish: blocked with links to what is missing, then done; a new version asks first; restore asks first", async ({
  page,
}) => {
  test.slow();
  const p = complete();
  const missing = p.pages[2];
  if (!missing) throw new Error("no page");
  missing.coloring = undefined;
  p.step = "publish";
  const ps = withProject(p);
  const entry = {
    id: "sukkot",
    title: "The Sukkot Story",
    language: "en",
    status: "published",
    sortOrder: 5,
    version: "1.0.0",
    personalizable: false,
    bundle: { kind: "stored", bookUrl: "/api/books/sukkot/book.json" },
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
  const m = await mockAdmin(page, { projects: ps, catalog: [entry] });
  await page.goto("/admin.html#books/sukkot/publish");
  await expect(page.getByText("1 thing is missing:")).toBeVisible();
  const link = page.getByRole("link", { name: "Fix it (Pictures)" });
  await expect(link).toHaveAttribute("href", "#books/sukkot/pictures");
  await expect(page.getByText("Page 2: no coloring page")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Publish version 1\.0\.0/ })).toBeDisabled();

  // Fixed elsewhere: the book is complete now.
  mockColoring(missing, "p2-c.png");
  await page.reload();
  await expect(page.getByText("Nothing is missing. The book can be published.")).toBeVisible();
  await page.getByText("Preview of the book").click();
  await expect(page.getByRole("img", { name: "Alt text of page 1." })).toBeVisible();
  await page.getByRole("button", { name: "Publish version 1.0.0 (first publish)" }).click();
  await expect(page.getByText("Published. Readers get the new version now.")).toBeVisible();
  expect(sent(ps, "POST", "projects/sukkot/publish")).toHaveLength(1);
  await expect(page.getByRole("listitem").filter({ hasText: "Version 1.0.0" }).getByText("Live")).toBeVisible();

  await page.getByRole("button", { name: "Publish version 1.0.1" }).click();
  await expect(page.getByText("Version 1.0.0 is live. Publish version 1.0.1 over it?")).toBeVisible();
  expect(sent(ps, "POST", "projects/sukkot/publish")).toHaveLength(1);
  await page.getByRole("button", { name: "Do not publish now" }).click();
  await expect(page.getByRole("button", { name: "Publish version 1.0.1" })).toBeVisible();
  await page.getByRole("button", { name: "Publish version 1.0.1" }).click();
  await page.getByRole("button", { name: "Yes, publish version 1.0.1" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Version 1.0.1" }).getByText("Live")).toBeVisible();
  expect(sent(ps, "POST", "projects/sukkot/publish")).toHaveLength(2);
  expect(sent(ps, "POST", "projects/sukkot/publish")[1]?.body).toMatchObject({ bump: "patch" });

  await page.getByRole("button", { name: "Restore version 1.0.0" }).click();
  expect(sent(ps, "POST", "projects/sukkot/restore")).toHaveLength(0);
  await page.getByRole("button", { name: "Yes, restore version 1.0.0" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Version 1.0.0" }).getByText("Live")).toBeVisible();
  expect(sent(ps, "POST", "projects/sukkot/restore")[0]?.body).toMatchObject({ version: "1.0.0" });

  await page.getByLabel("Families may order a personalized version of this book").check();
  await expect.poll(() => m.calls.filter((c) => c.method === "PUT" && c.path === "catalog/sukkot")).toHaveLength(1);
  expect(m.data.catalogWrites[0]).toEqual({
    title: "The Sukkot Story",
    language: "en",
    status: "published",
    sortOrder: 5,
    version: "1.0.0",
    personalizable: true,
    bundle: { kind: "stored", bookUrl: "/api/books/sukkot/book.json" },
    expectedUpdatedAt: "2026-12-01T09:00:00.000Z",
  });
});

for (const [w, h] of [
  [390, 844],
  [768, 1024],
  [1280, 800],
] as const) {
  test(`no sideways scroll on the new steps at ${w} px`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: w, height: h });
    const p = complete();
    p.step = "publish";
    p.versions = [{ version: "1.0.0", at: "2026-12-01T09:00:00.000Z", by: "owner" }];
    p.published = { version: "1.0.0", at: "2026-12-01T09:00:00.000Z" };
    const ps = withProject(p);
    await mockAdmin(page, { projects: ps });
    for (const step of ["setup", "pictures", "publish"]) {
      await page.goto(`/admin.html#books/sukkot/${step}`);
      await expect(page.getByRole("heading", { level: 3 }).first()).toBeVisible();
      await page
        .getByText("Preview of the book")
        .click({ timeout: 1000 })
        .catch(() => undefined);
      await expect(page.getByText(/Checking the book/)).toHaveCount(0);
      const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      expect(scroll).toBeLessThanOrEqual(inner);
    }
  });
}

test("a start refused for the spending limit shows the notice, keeps the note, and raising the limit removes it", async ({
  page,
}) => {
  test.slow();
  const p = complete();
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/pictures");
  await expect(page.getByRole("region", { name: "Spending limit reached" })).toHaveCount(0);
  await openPage(page, "Pictures", "Page 1");
  await page.getByRole("button", { name: "Redo the picture of Page 1 with a note" }).click();
  await page.getByLabel("Note for redrawing Page 1").fill("Keep this note");
  ps.capRefuseNext = true;
  await page.getByRole("button", { name: /^Redo Page 1 \(about/ }).click();
  const notice = page.getByRole("region", { name: "Spending limit reached" });
  await expect(notice).toBeVisible();
  await expect(page.getByLabel("Note for redrawing Page 1")).toHaveValue("Keep this note");
  await notice.getByLabel("New limit for this book, in dollars").fill("40");
  await notice.getByRole("button", { name: "Raise the limit" }).click();
  await expect(notice).toHaveCount(0);
  expect(sent(ps, "PUT", "projects/sukkot")[0]?.body).toMatchObject({ capUsd: 40 });
});

test("the notice shows on every step that starts paid work once the money is spent", async ({ page }) => {
  const p = approved({ spentUsd: 20 });
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/manuscript");
  await expect(page.getByRole("region", { name: "Spending limit reached" })).toBeVisible();
  await page.goto("/admin.html#books/sukkot/setup");
  await expect(page.getByRole("region", { name: "Spending limit reached" })).toBeVisible();
});

test("a style rule over 1000 characters is refused at the field and nothing is sent", async ({ page }) => {
  const ps = withProject(readyForPictures());
  await open(page, ps, "#books/sukkot/setup");
  await expect(page.getByLabel("Style of the pictures")).toHaveAttribute("maxlength", "1000");
  await page.getByLabel("Rules for every picture").fill(`ok\n${"x".repeat(1001)}`);
  await page.getByRole("button", { name: "Save the style and characters" }).click();
  await expect(page.getByText("Rule 2 is too long. Keep each rule to 1000 characters or fewer.")).toBeVisible();
  expect(sent(ps, "PUT", "projects/sukkot/setup")).toHaveLength(0);
});

test("several long rules, over 1000 characters in all, can be edited and saved", async ({ page }) => {
  const p = readyForPictures();
  const rules = ["a".repeat(640), "b".repeat(600), "c".repeat(656)];
  if (p.style) p.style.promptRules = rules;
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/setup");
  const box = page.getByLabel("Rules for every picture");
  await expect(box).toHaveAttribute("maxlength", String(20 * 1001));
  await expect(box).toHaveValue(rules.join("\n"));
  await box.fill([...rules, "d".repeat(1000)].join("\n"));
  await page.getByRole("button", { name: "Save the style and characters" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/sukkot/setup")).toHaveLength(1);
  expect(sent(ps, "PUT", "projects/sukkot/setup")[0]?.body).toMatchObject({
    style: { promptRules: [...rules, "d".repeat(1000)] },
  });
});

test("open redo forms and the publish question are forgotten when another book is opened", async ({ page }) => {
  const a = complete();
  const b = complete();
  b.id = "purim";
  b.title = "The Purim Story";
  for (const x of [a, b]) {
    x.versions = [{ version: "1.0.0", at: "2026-12-01T09:00:00.000Z", by: "owner" }];
    x.published = { version: "1.0.0", at: "2026-12-01T09:00:00.000Z" };
    x.step = "publish";
  }
  const ps = newProjects();
  ps.items.push(a, b);
  await open(page, ps, "#books/sukkot/pictures");
  await openPage(page, "Pictures", "Page 1");
  await page.getByRole("button", { name: "Redo the picture of Page 1 with a note" }).click();
  await expect(page.getByLabel("Note for redrawing Page 1")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "#books/purim/pictures";
  });
  await expect(page.getByRole("heading", { name: "The Purim Story" })).toBeVisible();
  await openPage(page, "Pictures", "Page 1");
  await expect(page.getByRole("button", { name: "Redo the picture of Page 1 with a note" })).toBeVisible();
  await expect(page.getByLabel("Note for redrawing Page 1")).toHaveCount(0);

  await page.evaluate(() => {
    window.location.hash = "#books/sukkot/publish";
  });
  await page.getByRole("button", { name: "Publish version 1.0.1" }).click();
  await expect(page.getByText("Version 1.0.0 is live. Publish version 1.0.1 over it?")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "#books/purim/publish";
  });
  await expect(page.getByRole("button", { name: "Publish version 1.0.1" })).toBeVisible();
  await expect(page.getByText("Publish version 1.0.1 over it?")).toHaveCount(0);
});

test("pictures: a page that could not be drawn is shown with its page and a plain reason, and drawing it again clears it", async ({
  page,
}) => {
  test.slow();
  const ps = withProject(readyForPictures());
  ps.refusePages = [2];
  await open(page, ps, "#books/sukkot/pictures");
  await page.getByRole("button", { name: /^Draw the missing pictures \(about/ }).click();
  const notDrawn = page.getByRole("region", { name: "Not drawn" });
  await expect(notDrawn).toBeVisible({ timeout: 30000 });
  await expect(notDrawn.getByRole("heading", { name: "1 picture could not be drawn" })).toBeVisible();
  await expect(
    notDrawn.getByText(/^Page 2: Its description holds a word the image service refuses \(blood\)/),
  ).toBeVisible();
  await openPage(page, "Pictures", "Page 1");
  await expect(page.getByRole("img", { name: "Alt text of page 1." })).toBeVisible();
  await expect(page.getByRole("img", { name: "Alt text of page 2." })).toHaveCount(0);
  // one run note, no leftover "started" line, no price on a button that has nothing to do, and a way forward
  await expect(page.getByText("The work has started.")).toHaveCount(0);
  await expect(runBox(page).getByText(/^The last run finished/)).toHaveCount(1);
  await expect(notDrawn.getByText(/Page 2 has no picture yet\./)).toBeVisible();
  // the run said "done", but the page is not silent about it; a new run starts with none
  await page.getByRole("button", { name: /^Draw the missing pictures \(about/ }).click();
  await openPage(page, "Pictures", "Page 2");
  await expect(page.getByRole("img", { name: "Alt text of page 2." })).toBeVisible({ timeout: 30000 });
  await expect(notDrawn).toHaveCount(0);
});

test("setup: the family facts are edited and saved, and the page says which pages show the family", async ({
  page,
}) => {
  const p = readyForPictures();
  p.cast.push(cast({ id: "family", description: "An ordinary family of that time.", main: false }));
  const one = p.pages[1];
  if (!one?.scene) throw new Error("no scene");
  one.scene.cast = ["maya", "family"];
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/setup");
  await expect(page.getByText(/Not ready for families: the book has no family profile/)).toBeVisible();

  await page.getByLabel("Where and when the story happens").fill("a village by the sea, about 30 AD");
  await page.getByLabel("What an ordinary Jewish family of that time and place wears").fill("Long robes and sandals.");
  await page.getByLabel("Facts of that time that a picture must respect").fill("Boats are of wood.\nNets are of flax.");
  await page.getByLabel("Name of the hidden mouse").fill("Galilee mouse");
  await page.getByLabel("How the hidden mouse looks").fill("A small sandy mouse.");
  await page.getByRole("group", { name: "Characters of the story shown with a face" }).getByLabel("maya").check();
  await page.getByRole("button", { name: "Save the family facts" }).click();
  await expect(page.getByText(/^Ready for families\. The family is in Page 1\./)).toBeVisible();
  expect(sent(ps, "PUT", "projects/sukkot/setup")[0]?.body).toMatchObject({
    family: {
      setting: "a village by the sea, about 30 AD",
      clothing: "Long robes and sandals.",
      heroes: ["maya"],
      notes: ["Boats are of wood.", "Nets are of flax."],
      mouse: { name: "Galilee mouse", look: "A small sandy mouse." },
    },
  });
  // the typed words are what the API now holds
  await page.reload();
  await expect(page.getByLabel("Name of the hidden mouse")).toHaveValue("Galilee mouse");
  await expect(page.getByLabel("Facts of that time that a picture must respect")).toHaveValue(
    "Boats are of wood.\nNets are of flax.",
  );
  // a half-filled form is refused at the field and nothing more is sent
  await page.getByLabel("Name of the hidden mouse").fill("");
  await page.getByRole("button", { name: "Save the family facts" }).click();
  await expect(page.getByText("Give the hidden mouse a name and a look.")).toBeVisible();
  expect(sent(ps, "PUT", "projects/sukkot/setup")).toHaveLength(1);
});

test("publish: the families tick is refused with the reason, and the box goes back to unticked", async ({ page }) => {
  test.slow();
  const p = complete();
  p.step = "publish";
  p.published = { version: "1.0.0", at: "2026-12-01T09:00:00.000Z" };
  p.versions = [{ version: "1.0.0", at: "2026-12-01T09:00:00.000Z", by: "owner" }];
  const entry = {
    id: "sukkot",
    title: "The Sukkot Story",
    language: "en",
    status: "published",
    sortOrder: 5,
    version: "1.0.0",
    personalizable: false,
    bundle: { kind: "stored", bookUrl: "/api/books/sukkot/book.json" },
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
  const m = await mockAdmin(page, {
    projects: withProject(p),
    catalog: [entry],
    familiesRefuse: "this book is not ready for families: the book has no family profile",
  });
  await page.goto("/admin.html#books/sukkot/publish");
  const tick = page.getByLabel("Families may order a personalized version of this book");
  await tick.check();
  await expect(page.getByRole("alert").filter({ hasText: "Families cannot order this book yet." })).toContainText(
    "the book has no family profile",
  );
  await expect(tick).not.toBeChecked();
  expect(m.data.catalogWrites).toHaveLength(1);
  // the refusal was for that one try: ticking again goes through
  await tick.check();
  await expect.poll(() => m.data.catalogWrites.length).toBe(2);
  await expect(page.getByRole("alert").filter({ hasText: "Families cannot order this book yet." })).toBeHidden();
});

test("setup: Hanukkah shows the family editor and the lampstand box, and the save carries checks", async ({ page }) => {
  const p = readyForPictures();
  p.id = "hanukkah";
  p.cast.push(cast({ id: "family", description: "An ordinary family of that time.", main: false }));
  const one = p.pages[1];
  if (!one?.scene) throw new Error("no scene");
  one.scene.cast = ["maya", "family"];
  const ps = withProject(p);
  await open(page, ps, "#books/hanukkah/setup");
  await expect(page.getByText(/^Ready for families\. The family is in Page 1\./)).toBeVisible();
  await expect(page.getByLabel("Where and when the story happens")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save the family facts" })).toBeVisible();
  const lampstand = page.getByLabel("Check the Temple lampstand (seven branches) in the pictures");
  await expect(lampstand).not.toBeChecked();
  await lampstand.check();
  await page.getByRole("button", { name: "Save the style and characters" }).click();
  await expect.poll(() => sent(ps, "PUT", "projects/hanukkah/setup")).toHaveLength(1);
  expect(sent(ps, "PUT", "projects/hanukkah/setup")[0]?.body).toMatchObject({ checks: { lampstand: true } });
  await page.reload();
  await expect(lampstand).toBeChecked();
});

test("a refused redo keeps the earlier picture and says how to try again; nothing shows $0.00; the run note stays on its step", async ({
  page,
}) => {
  test.slow();
  const ps = withProject(complete());
  ps.refusePages = [1];
  await open(page, ps, "#books/sukkot/pictures");
  await expect(page.getByText(/About \$0\.00|about \$0\.00/)).toHaveCount(0);
  await expect(page.getByText(/0 items/)).toHaveCount(0);
  await openPage(page, "Pictures", "Page 1");
  await page.getByRole("button", { name: "Redo the picture of Page 1 with a note" }).click();
  await page.getByRole("button", { name: /^Redo Page 1 \(about/ }).click();
  const notDrawn = page.getByRole("region", { name: "Not drawn" });
  await expect(notDrawn).toBeVisible({ timeout: 30000 });
  await expect(
    notDrawn.getByText(/Page 1 still has its earlier picture\. Use Redo with a note on Page 1 to try again\./),
  ).toBeVisible();
  await expect(page.getByText("The work has started.")).toHaveCount(0);
  await expect(runBox(page).getByText(/^The last run finished/)).toHaveCount(1);
  await page.evaluate(() => {
    window.location.hash = "#books/sukkot/approve";
  });
  await expect(page.getByRole("heading", { name: "Approve text" })).toBeVisible();
  await expect(runBox(page).getByText(/^The last run finished/)).toHaveCount(0);
  // after a reload the step of the run is unknown: this note tells of refused items, so it still shows
  await page.reload();
  await expect(runBox(page).getByText(/^The last run finished/)).toBeVisible();
});

test("Approve text has no 'Approve all 0 remaining pages' button once every page is approved", async ({ page }) => {
  const ps = withProject(readyForPictures());
  await open(page, ps, "#books/sukkot/approve");
  await expect(page.getByText("All 4 pages are approved.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Approve all|Approve the last page/ })).toHaveCount(0);
});

test("coloring says which pages wait for their picture, in one line, and has no $0.00 button", async ({ page }) => {
  const p = readyForPictures();
  for (const pg of p.pages) mockPicture(pg, `p${pg.number}-a.jpg`, pg.number === 1);
  const ps = withProject(p);
  await open(page, ps, "#books/sukkot/pictures");
  await expect(
    page.getByText("Page 2 and Page 3 get their coloring pages after their pictures are accepted."),
  ).toBeVisible();
  await expect(page.getByText(/waiting for one/)).toHaveCount(0);
});

test("refused advice names the real button: a character sheet and a coloring page", async ({ page }) => {
  test.slow();
  const p = readyForPictures();
  const maya = p.cast[0];
  if (maya) maya.sheet = null;
  const ps = withProject(p);
  ps.refuseCast = ["maya"];
  await open(page, ps, "#books/sukkot/setup");
  await page.getByRole("button", { name: /^Draw the missing character sheets \(about/ }).click();
  const sheets = page.getByRole("region", { name: "Not drawn" });
  await expect(sheets).toBeVisible({ timeout: 30000 });
  await expect(
    sheets.getByText(
      'Character maya has no sheet yet. Change its description, then use "Draw the missing character sheets" to try again.',
    ),
  ).toBeVisible();

  const q = complete();
  for (const pg of q.pages) pg.coloring = undefined;
  const ps2 = withProject(q);
  ps2.refusePages = [1];
  await open(page, ps2, "#books/sukkot/pictures");
  await page.getByRole("button", { name: /^Make the missing coloring pages \(about/ }).click();
  const col = page.getByRole("region", { name: "Not drawn" });
  await expect(col).toBeVisible({ timeout: 30000 });
  await expect(
    col.getByText('Page 1 has no coloring page yet. Use "Make the missing coloring pages" to try again.'),
  ).toBeVisible();
});

test("a plain finished note stays off a step when the run's step is unknown, but a problem note shows", async ({
  page,
}) => {
  const done = withProject(readyForPictures());
  const a = done.items[0];
  if (a)
    a.run = { state: "done", status: null, startedAt: "s", finishedAt: "f", spentUsd: 1.22, error: null, refused: [] };
  await open(page, done, "#books/sukkot/approve");
  await expect(page.getByRole("heading", { name: "Approve text" })).toBeVisible();
  await expect(runBox(page).getByText(/^The last run finished/)).toHaveCount(0);

  const failed = withProject(readyForPictures());
  const b = failed.items[0];
  if (b)
    b.run = {
      state: "failed",
      status: null,
      startedAt: "s",
      finishedAt: "f",
      spentUsd: 0,
      error: "the model did not answer",
      refused: [],
    };
  const second = await page.context().newPage();
  await open(second, failed, "#books/sukkot/approve");
  await expect(second.getByRole("heading", { name: "Approve text" })).toBeVisible();
  await expect(runBox(second).getByText(/^The last run did not finish/)).toBeVisible();
});
