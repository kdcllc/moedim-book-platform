// The share link and the progress bars of the family-book wizard (create.html) against the Vite dev server with the
// fake runner (see playwright.config.ts; the wizard projects match "create.spec.ts" in the file name). The reader is
// served by the same dev server, so a shared book is opened there. Every test makes its own order; nothing leaves localhost.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- helpers
const TITLES: Record<string, string> = {
  start: "Make your family's book",
  family: "Your family",
  photos: "Photos",
  describe: "Check the descriptions",
  characters: "Meet the characters",
  dedication: "Title and dedication",
  summary: "Ready to make your book",
  progress: "Making your book",
  review: "Look at your book",
  delivery: "Your book is ready",
};
const ORDER_STEPS = Object.keys(TITLES);
const SLOW = { timeout: 45_000 };
const NOT_WORKING = "This link does not work any more. Ask the person who shared it for a new one.";

const h1 = (page: Page, step: string) => page.getByRole("heading", { level: 1, name: TITLES[step] });

async function makePng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 200;
    c.height = 150;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#c08040";
    ctx.fillRect(0, 0, 200, 150);
    ctx.fillStyle = "#204080";
    ctx.fillRect(50, 37, 100, 75);
    return c.toDataURL("image/png").split(",")[1]!;
  });
  return Buffer.from(b64, "base64");
}

/** Walks the wizard from the start to `target`, calling `visit` on every step shown (including the last). */
async function walkTo(
  page: Page,
  target: string,
  visit?: (step: string) => Promise<void>,
  beforeMaking?: () => Promise<void>,
): Promise<void> {
  const actions: Record<string, () => Promise<void>> = {
    start: async () => {
      await page.getByLabel("I am an adult").check();
      await page.getByLabel(/I have the right to use every photo/).check();
      await page.getByRole("button", { name: "Start" }).click();
    },
    family: async () => {
      await page.getByLabel("First name").fill("Dana");
      await page.getByRole("button", { name: "Next" }).click();
    },
    photos: async () => {
      await page
        .getByLabel("Add photos of Dana")
        .setInputFiles({ name: "dana.png", mimeType: "image/png", buffer: await makePng(page) });
      await expect(page.getByText("1 of 3 added")).toBeVisible();
      await page.getByRole("button", { name: "Check my photos" }).click();
    },
    describe: async () => {
      await expect(page.getByLabel("How should we draw Dana?")).toBeVisible(SLOW);
      await page.getByRole("button", { name: "Draw the characters" }).click();
    },
    characters: async () => {
      await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
      await page.getByRole("button", { name: "These look right" }).click();
    },
    dedication: async () => {
      await page.getByRole("button", { name: "Next" }).click();
    },
    summary: async () => {
      await expect(page.getByText(/The pictures will cost about/)).toBeVisible(SLOW);
      await beforeMaking?.();
      await page.getByRole("button", { name: "Make my book" }).click();
    },
    progress: async () => {
      await expect(h1(page, "review")).toBeVisible(SLOW);
    },
    review: async () => {
      await page.getByRole("button", { name: "Looks good" }).click();
    },
  };
  for (const step of ORDER_STEPS) {
    if (step === "start") await page.goto("/create.html");
    await expect(h1(page, step)).toBeVisible(step === "start" ? undefined : SLOW);
    await visit?.(step);
    if (step === target) return;
    await actions[step]!();
  }
}

/** The header bar "Step n of 10": a progressbar with a value, a maximum, a value text and a visible label. */
async function expectStepBar(page: Page, step: string) {
  const n = ORDER_STEPS.indexOf(step) + 1;
  const bar = page.locator(".pbar-track.step-bar");
  await expect(bar, step).toHaveAttribute("role", "progressbar");
  await expect(bar, step).toHaveAttribute("aria-valuenow", String(n));
  await expect(bar, step).toHaveAttribute("aria-valuemax", "10");
  await expect(bar, step).toHaveAttribute("aria-valuetext", new RegExp(`^Step ${n} of 10: .+`));
  const label = page.locator("#step-label");
  await expect(label, step).toBeVisible();
  await expect(label, step).toHaveText(new RegExp(`^Step ${n} of 10 — \\S.*$`));
  await expect(page.getByRole("progressbar", { name: new RegExp(`^Step ${n} of 10`) })).toHaveCount(1);
}

// ---------------------------------------------------------------- tests
test("the header bar is a progressbar with a visible 'Step n of 10' label on every step", async ({ page }) => {
  await walkTo(page, "delivery", (step) => expectStepBar(page, step));
});

test("the making step's progressbar names real counts and its value rises as pictures are drawn", async ({ page }) => {
  const root = process.env.FAMILY_UX_ROOT!;
  let hold = "";
  try {
    await walkTo(page, "progress", undefined, async () => {
      const orderId = (await page.evaluate(() => localStorage.getItem("create:orderId")))!;
      hold = join(root, "orders-work", orderId, "fake-hold-pages");
      mkdirSync(join(root, "orders-work", orderId), { recursive: true });
      writeFileSync(hold, ""); // the fake runner waits after each page while this file exists
    });
    const bar = page.locator(".wait").getByRole("progressbar", { name: "Progress making the book" });
    await expect(bar).toBeVisible();
    // the drawing stage: "N of M pictures drawn"
    await expect(bar).toHaveAttribute("aria-valuetext", /^\d+ of \d+ pictures drawn$/, SLOW);
    const num = async (a: string) => Number(await bar.getAttribute(a));
    const first = await num("aria-valuenow");
    const max = await num("aria-valuemax");
    expect(max).toBeGreaterThan(1);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(first).toBeLessThanOrEqual(max);
    await expect(bar).toHaveAttribute("aria-valuetext", new RegExp(`^${first} of ${max} pictures drawn$`));
    rmSync(hold, { force: true }); // let the run go on
    // it rises within the drawing stage (the bar switches once, from steps to pictures, before this point)
    await expect
      .poll(async () => {
        if (!(await bar.count())) return max; // the run finished and the bar is gone
        const t = (await bar.getAttribute("aria-valuetext")) ?? "";
        return /pictures drawn$/.test(t) ? num("aria-valuenow") : first;
      }, SLOW)
      .toBeGreaterThan(first);
    await expect(h1(page, "review")).toBeVisible(SLOW);
  } finally {
    if (hold) rmSync(hold, { force: true });
  }
});

test("the foundation book's cover offers 'Make your own family book' as a real link in the dev site", async ({
  page,
}) => {
  // waitlist goal: "/" is the dev-site home, so the cover is opened by its book link
  await page.goto("/?book=hanukkah");
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  const link = page.locator('.page[data-offset="0"]').getByRole("link", { name: "Make your own family book" });
  await expect(link).toBeVisible();
  // waitlist goal: signed out, the make link goes to the waiting list
  await expect(link).toHaveAttribute("href", "/waitlist.html");
});

test("finish a book, create a link, read it in a fresh browser with no cookies, revoke it: the reader shows the notice", async ({
  page,
  browser,
}, testInfo) => {
  await walkTo(page, "delivery");
  const orderId = (await page.evaluate(() => localStorage.getItem("create:orderId")))!;
  const input = page.getByLabel("Link to the book");
  await expect(input).toHaveCount(0);
  await page.getByRole("button", { name: "Create a link" }).click();
  await expect(input).toBeVisible();
  await expect(page.locator(".share-status")).toHaveText("Link created.");
  const url = await input.inputValue();
  // biome-ignore lint/style/useNamingConvention: Playwright option name
  const baseURL = testInfo.project.use.baseURL!;
  expect(url).toMatch(new RegExp(`^${baseURL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\?share=[A-Za-z0-9_-]{32}$`));
  const token = new URL(url).searchParams.get("share")!;
  expect((await (await page.request.get(`/api/orders/${orderId}`)).json()).share.url).toBe(`/?share=${token}`);

  // a new context: no cookies, no storage, no wizard order
  // biome-ignore lint/style/useNamingConvention: Playwright option name
  const fresh = await browser.newContext({ baseURL });
  try {
    expect(await fresh.cookies()).toEqual([]);
    const reader = await fresh.newPage();
    await reader.goto(url);
    await expect(reader.locator("#page-indicator")).toHaveText("Cover", SLOW);
    await expect(reader.getByText("Sign in", { exact: false })).toHaveCount(0);
    await expect(reader.getByText(NOT_WORKING)).toHaveCount(0);
    expect(await reader.evaluate(() => localStorage.getItem("create:orderId"))).toBeNull();
    // the book's own pictures come through the share route
    const cover = reader.locator('.page[data-offset="0"] img').first();
    await expect(cover).toBeVisible();
    await expect.poll(() => cover.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await cover.getAttribute("src")).toContain(`/api/share/${token}/book/`);
    // other API routes still need the wizard's own session in the hosted build; here the share route is the only one the reader used
    expect((await fresh.request.get(`/api/share/${token}/book/book.json`)).status()).toBe(200);

    // the owner revokes
    await page.getByRole("button", { name: "Stop sharing" }).click();
    await expect(page.getByText("Stop sharing?")).toBeVisible();
    expect((await fresh.request.get(`/api/share/${token}/book/book.json`)).status()).toBe(200); // not before the confirm
    await page.getByRole("button", { name: "Yes, stop sharing" }).click();
    await expect(page.getByRole("button", { name: "Create a link" })).toBeVisible();
    await expect(page.locator(".share-status")).toHaveText("Sharing stopped. The link no longer works.");
    expect((await fresh.request.get(`/api/share/${token}/book/book.json`)).status()).toBe(404);

    const again = await fresh.newPage();
    await again.goto(url);
    await expect(again.getByText(NOT_WORKING)).toBeVisible(SLOW);
    await expect(again.getByRole("link", { name: "Read the Hanukkah book" })).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test("a new link stops the old one; a bad or unknown ?share= shows the notice, not the foundation book", async ({
  page,
  browser,
}, testInfo) => {
  await walkTo(page, "delivery");
  await page.getByRole("button", { name: "Create a link" }).click();
  const input = page.getByLabel("Link to the book");
  await expect(input).toBeVisible();
  const url1 = await input.inputValue();
  await page.getByRole("button", { name: "Make a new link" }).click();
  await expect(page.locator(".share-status")).toHaveText("New link made. The old link no longer works.");
  await expect.poll(() => input.inputValue()).not.toBe(url1);
  const url2 = await input.inputValue();
  const tok = (u: string) => new URL(u).searchParams.get("share")!;
  // biome-ignore lint/style/useNamingConvention: Playwright option name
  const fresh = await browser.newContext({ baseURL: testInfo.project.use.baseURL! });
  try {
    expect((await fresh.request.get(`/api/share/${tok(url1)}/book/book.json`)).status()).toBe(404);
    expect((await fresh.request.get(`/api/share/${tok(url2)}/book/book.json`)).status()).toBe(200);
    for (const bad of ["?share=bad", `?share=${"Z".repeat(40)}`]) {
      const p = await fresh.newPage();
      await p.goto(`/${bad}`);
      await expect(p.getByText(NOT_WORKING)).toBeVisible(SLOW);
      await expect(p.locator("#page-indicator")).not.toHaveText("Cover");
      await p.close();
    }
  } finally {
    await fresh.close();
  }
});
