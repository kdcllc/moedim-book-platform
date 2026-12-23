import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const { version } = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };

test("opens the book on the cover and turns a page", async ({ page }) => {
  await page.goto("/");
  const indicator = page.locator("#page-indicator");
  await expect(indicator).toHaveText("Cover");
  await page.keyboard.press("ArrowRight");
  await expect(indicator).toHaveText(/^Page 1 of \d+$/);
});

test("contents drawer opens, lists the pages and the ancient books, and closes", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await expect(page.locator("#toc-list li").first()).toBeVisible();
  await expect(page.locator("#sources-list a").first()).toHaveAttribute("href", /^https:\/\//);
  await page.locator("#btn-toc-close").click();
  await expect(page.locator("#toc")).toBeHidden();
});

test("a story page links its references to the text online", async ({ page }) => {
  const book = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
    pages: { number: number; references?: unknown[] }[];
  };
  const withRefs = book.pages.find((p) => p.number !== 0 && Array.isArray(p.references) && p.references.length > 0);
  if (!withRefs) throw new Error("book has no page with references");
  await page.goto(`/#p=${withRefs.number}`);
  await expect(page.locator("#page-indicator")).toHaveText(new RegExp(`^Page ${withRefs.number} of`));
  const link = page.locator('.page[data-offset="0"] .refs a.ref-link').first();
  await expect(link).toHaveAttribute("href", /^https:\/\/www\.(bible\.com|sefaria\.org)\//);
});

test("the service worker carries the app version, which names the offline caches", async ({ request }) => {
  const sw = await (await request.get("/sw.js")).text();
  expect(sw).toContain(`const VERSION = "${version}";`);
  expect(sw).not.toContain("__APP_VERSION__");
});

test("a new version removes the caches of older versions", async ({ page }) => {
  // A same-origin file that does not start the service worker: leave behind caches from "older versions".
  await page.goto("/manifest.webmanifest");
  await page.evaluate(async () => {
    await caches.open("maccabees-content-v1");
    await caches.open("maccabees-shell-0.0.1");
    await caches.open("someone-elses-cache");
  });

  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain("maccabees-content-v1");
  const keys = await page.evaluate(() => caches.keys());
  expect(keys).not.toContain("maccabees-shell-0.0.1");
  expect(keys).toContain("someone-elses-cache");
  expect(keys).toContain(`maccabees-shell-${version}`);
});

test("a page turn is announced as the page number and title, not the whole page", async ({ page }) => {
  const book = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
    pages: { number: number; title: string }[];
  };
  const first = book.pages.find((p) => p.number === 1);
  if (!first) throw new Error("book has no page 1");
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect(page.locator("#book")).not.toHaveAttribute("aria-live", /./);
  await page.keyboard.press("ArrowRight");
  const status = page.locator("p.sr-only[role=status]");
  await expect(status).toHaveText(
    new RegExp(`^Page 1 of \\d+: ${first.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  );
});

test("the page-turn buttons can be seen and tapped on a touch screen", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch, "touch screens only");
  await page.goto("/#p=1");
  await expect(page.locator("#page-indicator")).toHaveText(/^Page 1 of/);
  const next = page.locator("#btn-next");
  await expect(next).toBeVisible();
  await next.tap();
  await expect(page.locator("#page-indicator")).toHaveText(/^Page 2 of/);
});

test("with reduced motion a page turns at once, with no slide", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.keyboard.press("ArrowRight");
  // No time passes: the turn must not wait for the slide timer.
  expect(await page.locator("#page-indicator").textContent()).toMatch(/^Page 1 of \d+$/);
  expect(await page.locator(".track").evaluate((n) => n.classList.contains("animating"))).toBe(false);
});

test("a touch swipe turns the page and blocks text selection while dragging", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium" || !info.project.use.hasTouch, "touch emulation through Chromium only");
  await page.goto("/#p=1");
  await expect(page.locator("#page-indicator")).toHaveText(/^Page 1 of/);
  const cdp = await page.context().newCDPSession(page);
  const vp = page.viewportSize();
  if (!vp) throw new Error("no viewport");
  // Start on the picture (top on a phone, left column on a tablet), away from the scrolling text.
  const y = Math.round(vp.height * 0.3);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const start = Math.round(vp.width * 0.45);
  await touch("touchStart", start);
  for (let i = 1; i <= 6; i++) await touch("touchMove", start - i * Math.round(vp.width * 0.06));
  expect(await page.locator(".stage").evaluate((n) => n.classList.contains("dragging"))).toBe(true);
  await touch("touchEnd", 0);
  await expect(page.locator(".stage")).not.toHaveClass(/dragging/);
  await expect(page.locator("#page-indicator")).toHaveText(/^Page 2 of/);
});

test("the first Tab stop is the Skip to the story link, and it moves focus to the book without a ring around it", async ({
  page,
}) => {
  await page.goto("/#p=1");
  await expect(page.locator("#page-indicator")).toHaveText(/^Page 1 of/);
  await page.keyboard.press("Tab");
  const skip = page.locator(".skip-link");
  await expect(skip).toBeFocused();
  await expect(skip).toHaveText("Skip to the story");
  await page.keyboard.press("Enter");
  await expect(page.locator("#book")).toBeFocused();
  expect(await page.locator("#book").evaluate((n) => getComputedStyle(n).outlineStyle)).toBe("none");
});

test("the page indicator stays on one line on a narrow phone", async ({ page }) => {
  const book = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/books/hanukkah/book.json"), "utf8")) as {
    pages: { number: number }[];
  };
  const last = Math.max(...book.pages.map((p) => p.number));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/#p=${last}`);
  await expect(page.locator("#page-indicator")).toHaveText(new RegExp(`^Page ${last} of`));
  const { height, line } = await page.locator("#page-indicator").evaluate((n) => {
    // Squeeze it as a crowded bar would (bigger text, more buttons): it must still not wrap.
    (n as HTMLElement).style.maxWidth = "3em";
    (n as HTMLElement).style.minWidth = "0";
    const c = getComputedStyle(n);
    return { height: n.getBoundingClientRect().height, line: parseFloat(c.lineHeight) || parseFloat(c.fontSize) * 1.2 };
  });
  expect(height).toBeLessThan(line * 1.5);
});

test("the plain reader build has no 'Make your own family book' link and no wizard address in its page", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect(page.getByRole("link", { name: "Make your own family book" })).toHaveCount(0);
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await expect(page.getByRole("link", { name: "Make your own family book" })).toHaveCount(0);
  await expect(page.locator('a[href="/create.html"]')).toHaveCount(0);
});

test("a ?share= address with no valid token shows the notice, never the foundation book or a sign-in", async ({
  page,
}) => {
  await page.goto("/?share=nope");
  await expect(
    page.getByText("This link does not work any more. Ask the person who shared it for a new one."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Read the Hanukkah book" })).toBeVisible();
  await expect(page.getByText("Sign in", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Make a book" })).toHaveCount(0); // wizard-less build
});
