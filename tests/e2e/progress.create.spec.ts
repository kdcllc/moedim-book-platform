// The live progress of a running step in the family-book wizard (create.html): the now line, the estimate, the smoothly
// filling bar and the "Still working" heartbeat. GET /api/orders/<id> is answered by page.route with a running order
// that carries run.current, so no slow fake runner is needed; nothing leaves localhost. Synthetic people only.
import { expect, type Page, type Route, test } from "@playwright/test";

const ID = "fam-prog0001";
const SLOW = { timeout: 30_000 };
/** The wizard reads the order twice while it opens (boot, then the step change); later reads are the step's polls. */
const BOOT_GETS = 2;

function orderView(extra: { current?: unknown } = {}) {
  const now = Date.now();
  return {
    orderId: ID,
    step: "describe",
    family: {
      people: [
        { id: "dana", name: "Dana", role: "ima", ageGroup: "adult", mode: "described" },
        { id: "noam", name: "Noam", role: "abba", ageGroup: "adult", mode: "described" },
        { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
      ],
      titleLine: null,
      dedication: null,
    },
    photos: {},
    checks: null,
    descriptions: null,
    sheets: null,
    pages: null,
    pagesTotal: null,
    run: {
      state: "running",
      status: "running",
      steps: {},
      logTail: [],
      until: "descriptions",
      startedAt: new Date(now - 60_000).toISOString(),
      redoPages: null,
      current:
        "current" in extra
          ? extra.current
          : {
              step: "descriptions",
              index: 1,
              total: 3,
              label: "Dana",
              itemStartedAt: new Date(now - 10_000).toISOString(),
              avgItemMs: 20_000,
            },
    },
    cost: { spentUsd: 0, capUsd: 20 },
    readerUrl: null,
    pdfUrl: null,
    share: null,
  };
}

/** Opens the wizard on the describe step of a running order; every GET of the order is answered by `answer`. */
async function open(
  page: Page,
  answer: (route: Route, n: number) => Promise<void> | void,
): Promise<{ count(): number }> {
  let n = 0;
  await page.route(`**/api/orders/${ID}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await answer(route, ++n);
  });
  await page.addInitScript((id) => localStorage.setItem("create:orderId", id), ID);
  await page.goto("/create.html");
  return { count: () => n };
}
const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

test("a running step shows the now line, a bar that is already filling, and an estimate", async ({ page }) => {
  await open(page, (route) => json(route, orderView()));
  await expect(page.getByRole("heading", { level: 1, name: "Check the descriptions" })).toBeVisible(SLOW);

  await expect(page.locator(".wait-now")).toHaveText("Now: Describing Dana (1 of 3)", SLOW);
  // whole counts: nobody is described yet, even though the bar has moved
  await expect(page.locator(".pbar-text").filter({ hasText: /^0 of 3 people described$/ })).toBeVisible();
  const track = page.getByRole("progressbar", { name: "Progress describing the people" });
  await expect(track).toHaveAttribute("aria-valuenow", "0");
  await expect(track).toHaveAttribute("aria-valuemax", "3");
  await expect(track).toHaveAttribute("aria-valuetext", "0 of 3 people described");
  // 10 s of a 20 s item: about 0.5 of 3 people, so the visible fill is clearly above zero (the width eases in over 0.4 s)
  const fillWidth = () => page.locator(".wait .pbar-fill").evaluate((el) => parseFloat(getComputedStyle(el).width));
  await expect.poll(fillWidth, SLOW).toBeGreaterThan(1);
  const trackWidth = await track.evaluate((el) => el.getBoundingClientRect().width);
  expect(await fillWidth()).toBeLessThan(trackWidth * 0.5); // well short of "one person done" (a third)... and never full

  const eta = page.locator(".wait-eta");
  await expect(eta).toBeVisible();
  await expect(eta).toHaveText(/(left|longer than usual)/);
  // the now line is not a live region (the bar's live text is the only one that speaks)
  expect(
    await page
      .locator(".wait-now")
      .evaluate((el) => el.closest("[aria-live]") === null && !el.hasAttribute("aria-live")),
  ).toBe(true);
});

test("the bar keeps moving between polls while the order does not change", async ({ page }) => {
  await open(page, (route) => json(route, orderView()));
  await expect(page.locator(".wait-now")).toBeVisible(SLOW);
  const fillWidth = () => page.locator(".wait .pbar-fill").evaluate((el) => parseFloat(getComputedStyle(el).width));
  await expect.poll(fillWidth, SLOW).toBeGreaterThan(1);
  const first = await fillWidth();
  await expect.poll(fillWidth, { timeout: 6000 }).toBeGreaterThan(first); // time passes, the share of the item grows
});

test("without run.current there is no now line and the bar sits at zero", async ({ page }) => {
  await open(page, (route) => json(route, orderView({ current: null })));
  await expect(page.locator(".pbar-text").filter({ hasText: /^0 of 3 people described$/ })).toBeVisible(SLOW);
  await expect(page.locator(".wait-now")).toBeHidden();
  await expect
    .poll(() => page.locator(".wait .pbar-fill").evaluate((el) => parseFloat(getComputedStyle(el).width)))
    .toBe(0);
  // the typical-time line shows instead of an estimate
  await expect(page.locator(".wait-eta")).toHaveText("This usually takes about 2 minutes for 3 people");
});

test("the heartbeat is hidden until the first poll returns, then shows 'Still working' and changes", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const o = await open(page, async (route, n) => {
    if (n > BOOT_GETS) await gate; // the first answers open the step; every poll after them waits
    if (n > BOOT_GETS + 1) await new Promise((r) => setTimeout(r, 2500)); // slow polls: the age of the last update shows
    await json(route, orderView());
  });
  await expect(page.locator(".wait-now")).toBeVisible(SLOW); // the step is drawn
  await expect.poll(() => o.count()).toBeGreaterThan(BOOT_GETS); // and the first poll is on its way (held)
  await page.waitForTimeout(1500);
  await expect(page.locator(".wait-heartbeat")).toHaveJSProperty("hidden", true); // the attribute itself: an empty line would also look hidden

  release();
  const beat = page.locator(".wait-heartbeat");
  await expect(beat).toBeVisible(SLOW);
  await expect(beat).toHaveText(/^Still working — last update (just now|\d+ seconds ago)$/);
  const first = (await beat.textContent())!;
  await expect.poll(async () => (await beat.textContent())!, { timeout: 3000 }).not.toBe(first);
  await expect(beat).toHaveText(/^Still working — last update \d+ seconds ago$/);
});
