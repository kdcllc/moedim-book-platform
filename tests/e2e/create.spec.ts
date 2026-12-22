// The family-book wizard (create.html) against the Vite dev server with the fake runner (see playwright.config.ts).
// Every test makes its own order. Photos are drawn in the page; nothing leaves localhost.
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
const SLOW = { timeout: 45_000 };

const h1 = (page: Page, step: keyof typeof TITLES) =>
  page.getByRole("heading", { level: 1, name: TITLES[step], exact: true });

/** A PNG of the given size, drawn in the page with a canvas. */
async function makePng(page: Page, width: number, height: number): Promise<Buffer> {
  const b64 = await page.evaluate(
    ([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w!;
      c.height = h!;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#c08040";
      ctx.fillRect(0, 0, w!, h!);
      ctx.fillStyle = "#204080";
      ctx.fillRect(w! / 4, h! / 4, w! / 2, h! / 2);
      return c.toDataURL("image/png").split(",")[1]!;
    },
    [width, height] as const,
  );
  return Buffer.from(b64, "base64");
}

/** Width and height of a JPEG, read from its SOF marker. */
function jpegSize(buf: Buffer): { width: number; height: number } {
  expect(buf[0]).toBe(0xff);
  expect(buf[1]).toBe(0xd8);
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error("no SOF marker in the JPEG");
}

async function noHorizontalScroll(page: Page, where: string): Promise<void> {
  // On a phone a too-wide page widens the layout viewport (innerWidth grows with it), so compare with the
  // configured device width as well as innerWidth; body's overflow-x:hidden must not hide anything.
  const width = page.viewportSize()?.width ?? 0;
  const over = await page.evaluate(
    (w) => document.documentElement.scrollWidth - Math.min(window.innerWidth, w || window.innerWidth),
    width,
  );
  expect(over, `horizontal overflow on ${where}`).toBeLessThanOrEqual(0);
}

const savedOrderId = (page: Page) => page.evaluate(() => localStorage.getItem("create:orderId"));

async function tickConsent(page: Page): Promise<void> {
  await page.getByLabel("I am an adult").check();
  await page.getByLabel(/I have the right to use every photo/).check();
}

async function doStart(page: Page): Promise<void> {
  await page.goto("/create.html");
  await expect(h1(page, "start")).toBeVisible();
  await tickConsent(page);
  await page.getByRole("button", { name: "Start" }).click();
  await expect(h1(page, "family")).toBeVisible();
}

async function doFamily(page: Page, name = "Dana"): Promise<void> {
  await page.getByLabel("First name").fill(name);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(h1(page, "photos")).toBeVisible();
}

async function doPhotos(page: Page, name = "Dana", onAdded?: () => Promise<void>): Promise<void> {
  await page.getByLabel(`Add photos of ${name}`).setInputFiles({
    name: "dana.png",
    mimeType: "image/png",
    buffer: await makePng(page, 200, 150),
  });
  await expect(page.getByText("1 of 3 added")).toBeVisible();
  await onAdded?.();
  await page.getByRole("button", { name: "Check my photos" }).click();
  await expect(h1(page, "describe")).toBeVisible();
}

async function doDescribe(page: Page, name = "Dana"): Promise<void> {
  await expect(page.getByLabel(`How should we draw ${name}?`)).toBeVisible(SLOW);
  await page.getByRole("button", { name: "Draw the characters" }).click();
  await expect(h1(page, "characters")).toBeVisible();
}

async function doCharacters(page: Page, name = "Dana"): Promise<void> {
  await expect(page.getByRole("img", { name: `${name}, as drawn for the book` })).toBeVisible(SLOW);
  await page.getByRole("button", { name: "These look right" }).click();
  await expect(h1(page, "dedication")).toBeVisible();
}

async function doDedication(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Next" }).click();
  await expect(h1(page, "summary")).toBeVisible();
}

async function doSummary(page: Page): Promise<void> {
  await expect(page.getByText(/The pictures will cost about/)).toBeVisible(SLOW);
  await page.getByRole("button", { name: "Make my book" }).click();
  await expect(h1(page, "progress")).toBeVisible();
}

const ORDER_STEPS = [
  "start",
  "family",
  "photos",
  "describe",
  "characters",
  "dedication",
  "summary",
  "progress",
  "review",
  "delivery",
] as const;

/** Walks the wizard from the start to `target`, calling `visit` on every step shown (including the last). */
async function walkTo(
  page: Page,
  target: (typeof ORDER_STEPS)[number],
  visit?: (step: string) => Promise<void>,
  onPhotosAdded?: () => Promise<void>,
): Promise<void> {
  const actions: Record<string, (p: Page) => Promise<void>> = {
    start: doStart,
    family: (p) => doFamily(p),
    photos: (p) => doPhotos(p, "Dana", onPhotosAdded),
    describe: (p) => doDescribe(p),
    characters: (p) => doCharacters(p),
    dedication: doDedication,
    summary: doSummary,
    progress: async (p) => {
      await expect(h1(p, "review")).toBeVisible(SLOW);
    },
    review: async (p) => {
      await p.getByRole("button", { name: "Looks good" }).click();
      await expect(h1(p, "delivery")).toBeVisible();
    },
  };
  for (const step of ORDER_STEPS) {
    if (step === "start") await page.goto("/create.html");
    await expect(h1(page, step)).toBeVisible(step === "start" ? undefined : SLOW);
    await visit?.(step);
    if (step === target) return;
    await actions[step]!(page);
  }
}

// ---------------------------------------------------------------- tests
test("(a) the whole flow: start to delivery, with edits and redraws, then delete everything", async ({ page }) => {
  await doStart(page);
  await doFamily(page);
  await doPhotos(page);

  // describe: one edit
  const desc = page.getByLabel("How should we draw Dana?");
  await expect(desc).toBeVisible(SLOW);
  await desc.fill("Dana has a round face, short grey hair and round glasses.");
  await page.getByRole("button", { name: "Save the description for Dana" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Draw the characters" }).click();
  await expect(h1(page, "characters")).toBeVisible();

  // characters: one redraw makes a different picture
  const sheet = page.getByRole("img", { name: "Dana, as drawn for the book" });
  await expect(sheet).toBeVisible(SLOW);
  await expect(page.getByText("0 of 3 redraws used")).toBeVisible();
  const before = await (await page.request.get((await sheet.getAttribute("src"))!)).body();
  await page.getByRole("button", { name: "Redraw Dana" }).click();
  await expect(page.getByText("1 of 3 redraws used")).toBeVisible(SLOW);
  const after = await (await page.request.get((await sheet.getAttribute("src"))!)).body();
  expect(after.equals(before), "the redrawn sheet differs from the first").toBe(false);
  await page.getByRole("button", { name: "These look right" }).click();

  // title and dedication
  await expect(h1(page, "dedication")).toBeVisible();
  await page.getByLabel("Title line (optional)").fill("The Story of Hanukkah, for the Levy Family");
  await page.getByLabel("Dedication (optional)").fill("For Noa, with love.");
  await page.getByRole("button", { name: "Next" }).click();

  // summary: the estimate, and what was typed
  await expect(h1(page, "summary")).toBeVisible();
  await expect(
    page.getByText(
      "The pictures will cost about $4.20, at most $9.80 with redraws. This book stops before spending more than $20.00.",
    ),
  ).toBeVisible(SLOW);
  await expect(page.getByText("Title line: The Story of Hanukkah, for the Levy Family")).toBeVisible();
  await expect(page.getByText("Dedication: For Noa, with love.")).toBeVisible();
  await page.getByRole("button", { name: "Make my book" }).click();

  // progress to review
  await expect(h1(page, "progress")).toBeVisible();
  await expect(h1(page, "review")).toBeVisible(SLOW);
  const firstPage = page.locator("li.page-card").first();
  await expect(firstPage.getByRole("img")).toBeVisible();
  await expect(firstPage.getByText("0 of 2 redraws used")).toBeVisible();

  // one page redraw
  const pageImg = firstPage.getByRole("img");
  const pageBefore = await (await page.request.get((await pageImg.getAttribute("src"))!)).body();
  await firstPage.getByRole("button", { name: /^Redraw (page|cover)/ }).click();
  await expect(h1(page, "progress")).toBeVisible();
  await expect(h1(page, "review")).toBeVisible(SLOW);
  const firstAgain = page.locator("li.page-card").first();
  await expect(firstAgain.getByText("1 of 2 redraws used")).toBeVisible();
  const pageAfter = await (await page.request.get((await firstAgain.getByRole("img").getAttribute("src"))!)).body();
  expect(pageAfter.equals(pageBefore), "the redrawn page differs from the first").toBe(false);

  // delivery: the PDF
  await page.getByRole("button", { name: "Looks good" }).click();
  await expect(h1(page, "delivery")).toBeVisible();
  const pdfHref = await page.getByRole("link", { name: "Download the print PDF" }).getAttribute("href");
  expect(pdfHref).toBeTruthy();
  const pdf = await page.request.get(pdfHref!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  await expect(page.getByRole("link", { name: "Read your book" })).toHaveAttribute("href", /^\/\?order=.+/);

  // delete everything
  const orderId = await savedOrderId(page);
  expect(orderId).toBeTruthy();
  await page.getByRole("button", { name: "Delete everything" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(h1(page, "start")).toBeVisible();
  await expect(page.getByText("Everything was deleted: the photos, the pictures and the book.").first()).toBeVisible();
  expect(await savedOrderId(page)).toBeNull();
  expect((await page.request.get(`/api/orders/${orderId}`)).status()).toBe(404);
  expect((await page.request.get(pdfHref!)).status()).toBe(404);
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
});

test("(b) a fresh visit to /create.html returns to the saved step of the same order", async ({ page }) => {
  await walkTo(page, "characters");
  await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
  const orderId = await savedOrderId(page);
  expect(orderId).toBeTruthy();
  await expect
    .poll(async () => (await (await page.request.get(`/api/orders/${orderId}`)).json()).step)
    .toBe("characters");

  await page.goto("/create.html"); // no hash
  await expect(h1(page, "characters")).toBeVisible(SLOW);
  await expect(page).toHaveURL(/#\/characters$/);
  expect(await savedOrderId(page)).toBe(orderId);
  await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
});

test("(c) Start stays disabled until both consent boxes are ticked", async ({ page }) => {
  await page.goto("/create.html");
  const start = page.getByRole("button", { name: "Start", exact: true });
  const adult = page.getByLabel("I am an adult");
  const rights = page.getByLabel(/I have the right to use every photo/);
  await expect(start).toBeDisabled();
  await adult.check();
  await expect(start).toBeDisabled();
  await adult.uncheck();
  await rights.check();
  await expect(start).toBeDisabled();
  await adult.check();
  await expect(start).toBeEnabled();
  await rights.uncheck();
  await expect(start).toBeDisabled();
  expect(await savedOrderId(page)).toBeNull(); // nothing was made
});

test("(d) family validation: an empty name shows a linked error; a 9th person cannot be added", async ({ page }) => {
  await doStart(page);
  const name = page.getByLabel("First name");
  await page.getByRole("button", { name: "Next" }).click();
  const error = page.getByText("Enter a first name.");
  await expect(error).toBeVisible();
  await expect(h1(page, "family")).toBeVisible(); // did not move on
  await expect(name).toHaveAttribute("aria-invalid", "true");
  const describedBy = (await name.getAttribute("aria-describedby"))!;
  const errId = await error.getAttribute("id");
  expect(describedBy.split(" ")).toContain(errId);
  await expect(page.locator(`#${errId}`)).toHaveText("Enter a first name.");
  // typing clears it
  await name.fill("Dana");
  await expect(error).toBeHidden();
  await expect(name).not.toHaveAttribute("aria-invalid", "true");

  // up to 8 people, then the button is off
  const add = page.getByRole("button", { name: "Add a person" });
  for (let i = 1; i < 8; i += 1) await add.click();
  await expect(page.locator("fieldset.person")).toHaveCount(8);
  await expect(add).toBeDisabled();
  await add.click({ force: true }).catch(() => undefined);
  await expect(page.locator("fieldset.person")).toHaveCount(8);
  // removing one frees a place
  await page.getByRole("button", { name: "Remove person 8" }).click();
  await expect(page.locator("fieldset.person")).toHaveCount(7);
  await expect(add).toBeEnabled();
});

test("(e) photo prep: a 3000x2000 upload is stored as a JPEG of at most 1600 px; a non-image is refused", async ({
  page,
}) => {
  await doStart(page);
  await doFamily(page);
  const input = page.getByLabel("Add photos of Dana");
  await input.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: await makePng(page, 3000, 2000) });
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  const src = await page.getByRole("img", { name: "Photo 1 of Dana" }).getAttribute("src");
  expect(src).toContain("/files/photos/");
  const res = await page.request.get(src!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
  const { width, height } = jpegSize(await res.body());
  expect(Math.max(width, height)).toBeLessThanOrEqual(1600);
  expect(Math.max(width, height)).toBe(1600); // scaled down to the limit, not smaller
  expect(Math.abs(width / height - 3000 / 2000)).toBeLessThan(0.01); // same shape

  // a small picture is never made bigger
  await input.setInputFiles({ name: "small.png", mimeType: "image/png", buffer: await makePng(page, 300, 200) });
  await expect(page.getByText("2 of 3 added")).toBeVisible(SLOW);
  const small = await (
    await page.request.get((await page.getByRole("img", { name: "Photo 2 of Dana" }).getAttribute("src"))!)
  ).body();
  expect(jpegSize(small)).toEqual({ width: 300, height: 200 });

  // not a picture
  await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("That file is not a picture. Choose a JPEG or PNG photo.")).toBeVisible();
  await expect(page.getByText("2 of 3 added")).toBeVisible(); // nothing was saved
});

test("(f) redo limits: after 3 redraws of a character the button is off and the API says 422", async ({ page }) => {
  await walkTo(page, "characters");
  await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
  const redraw = page.getByRole("button", { name: "Redraw Dana" });
  for (let used = 1; used <= 3; used += 1) {
    await expect(redraw).toBeEnabled();
    await redraw.click();
    await expect(page.getByText(`${used} of 3 redraws used`)).toBeVisible(SLOW);
  }
  await expect(redraw).toBeDisabled();
  const orderId = await savedOrderId(page);
  const res = await page.request.post(`/api/orders/${orderId}/run`, {
    data: { until: "sheets", redo: { sheets: ["dana"] } },
  });
  expect(res.status()).toBe(422);
  expect((await res.json()).error).toMatch(/already drawn again 3 times/);
  await page.reload();
  await expect(page.getByText("3 of 3 redraws used")).toBeVisible(SLOW);
  await expect(page.getByRole("button", { name: "Redraw Dana" })).toBeDisabled();
});

test("(g) keyboard: the start step by keys alone; labelled inputs; focus on the heading after Next", async ({
  page,
}) => {
  await page.goto("/create.html");
  await expect(h1(page, "start")).toBeVisible();
  const adult = page.getByLabel("I am an adult");
  const rights = page.getByLabel(/I have the right to use every photo/);
  const start = page.getByRole("button", { name: "Start", exact: true });

  await page.keyboard.press("Tab");
  await expect(adult).toBeFocused();
  await page.keyboard.press("Space");
  await expect(adult).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(rights).toBeFocused();
  await page.keyboard.press("Space");
  await expect(rights).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(start).toBeFocused();
  await expect(start).toBeEnabled();
  await page.keyboard.press("Enter");

  // family step: the heading has focus, and every field has a name
  await expect(h1(page, "family")).toBeFocused();
  const name = page.getByLabel("First name");
  await expect(name).toBeVisible();
  await expect(page.getByLabel("Role", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Age group")).toBeVisible();
  await expect(page.getByLabel(/Draw from a description only/)).toBeVisible();
  const controls = page.locator("input:visible, select:visible, textarea:visible");
  expect(await controls.count()).toBeGreaterThanOrEqual(4);
  for (const control of await controls.all()) {
    await expect(control).toHaveAccessibleName(/\S/);
  }

  await name.focus();
  await page.keyboard.type("Dana");
  await page.getByRole("button", { name: "Next" }).focus();
  await page.keyboard.press("Enter");
  await expect(h1(page, "photos")).toBeFocused();
  await expect(page.getByLabel("Add photos of Dana")).toBeVisible();
});

test("(h) no horizontal scroll on any step", async ({ page }) => {
  await walkTo(
    page,
    "delivery",
    async (step) => {
      await noHorizontalScroll(page, step);
    },
    async () => {
      // the photos step with a photo shown (thumbnail, Remove button, Choose photos label)
      await expect(page.getByRole("img", { name: /^Photo 1 of/ })).toBeVisible();
      await noHorizontalScroll(page, "photos (with a photo)");
    },
  );
  // the delete confirmation too
  await page.getByRole("button", { name: "Delete everything" }).click();
  await noHorizontalScroll(page, "delivery (confirm)");
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(h1(page, "start")).toBeVisible();
});

// ---------------------------------------------------------------- the progress stop screens
/** Makes an order up to the photos step, writes the pipeline's state.json with `status` into the fake root, and
 *  reopens the wizard on the progress step. */
async function openProgressWith(page: Page, status: string): Promise<string> {
  const root = process.env.FAMILY_UX_ROOT;
  expect(root, "FAMILY_UX_ROOT is set by playwright.config.ts").toBeTruthy();
  await doStart(page);
  await doFamily(page);
  const orderId = (await savedOrderId(page))!;
  expect(orderId).toBeTruthy();
  const dir = join(root!, "orders-work", orderId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, orderId, status, steps: {} }));
  const put = await page.request.put(`/api/orders/${orderId}/step`, { data: { step: "progress" } });
  expect(put.status()).toBe(204);
  await page.goto("/create.html");
  await expect(h1(page, "progress")).toBeVisible(SLOW);
  return orderId;
}

test("(i) a run that stopped at the spend cap offers to continue with a higher limit", async ({ page }) => {
  await openProgressWith(page, "stopped: spend cap");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("spending limit");
  await expect(alert).toContainText("Nothing is lost");
  await expect(page.getByRole("button", { name: /^Continue with a \$\d+\.\d{2} limit$/ })).toBeVisible();
  await noHorizontalScroll(page, "progress (spend cap)");
});

test("(j) a run that stopped for a missing key points at the .env file and shows no key", async ({ page }) => {
  await openProgressWith(page, "stopped: missing key");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(".env");
  await expect(alert).toContainText(".env.example");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/AZURE_|ANTHROPIC_|sk-[A-Za-z0-9]/);
});

test("(k) a failed print PDF offers Try again and Look at the book", async ({ page }) => {
  await openProgressWith(page, "pdf failed");
  await expect(page.getByRole("alert")).toContainText("print PDF could not be made");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  const look = page.getByRole("button", { name: "Look at the book" });
  await expect(look).toBeVisible();
  await look.click();
  await expect(h1(page, "review")).toBeVisible();
});

test("(l) the characters step shows a spend-cap stop with Try again, and Try again redraws them", async ({ page }) => {
  const root = process.env.FAMILY_UX_ROOT!;
  await walkTo(page, "characters");
  await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
  const orderId = (await savedOrderId(page))!;
  await expect
    .poll(async () => (await (await page.request.get(`/api/orders/${orderId}`)).json()).run.state)
    .not.toBe("running");
  writeFileSync(
    join(root, "orders-work", orderId, "state.json"),
    JSON.stringify({ version: 1, orderId, status: "stopped: spend cap", steps: {} }),
  );
  await page.goto("/create.html");
  await expect(h1(page, "characters")).toBeVisible(SLOW);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("spending limit", SLOW);
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await again.click();
  await expect(page.getByRole("button", { name: "These look right" })).toBeVisible(SLOW);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("(m) an idle order with no book on the progress step offers only Continue", async ({ page }) => {
  await doStart(page);
  await doFamily(page);
  const orderId = (await savedOrderId(page))!;
  const put = await page.request.put(`/api/orders/${orderId}/step`, { data: { step: "progress" } });
  expect(put.status()).toBe(204);
  await page.goto("/create.html");
  await expect(h1(page, "progress")).toBeVisible(SLOW);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The last run did not finish.");
  await expect(alert).toContainText("You can continue it from where it stopped.");
  await expect(alert).not.toContainText("look at the book");
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Look at the book" })).toHaveCount(0);
});

// ---------------------------------------------------------------- pictures, going back, live progress
/** Every <img> in the step has loaded (naturalWidth > 0) and none shows the could-not-load text. */
async function picturesLoaded(page: Page, where: string, atLeast = 1): Promise<void> {
  const imgs = page.locator(".wiz-body img");
  await expect.poll(async () => imgs.count(), { message: `pictures on ${where}` }).toBeGreaterThanOrEqual(atLeast);
  await expect
    .poll(
      async () =>
        imgs.evaluateAll((list) =>
          list.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0),
        ),
      {
        message: `every picture on ${where} has loaded`,
        timeout: 15_000,
      },
    )
    .toBe(true);
  await expect(page.getByText("This picture could not be shown")).toHaveCount(0);
}

test("(n) pictures show at photos, characters and review; a picture that fails shows a text and Reload", async ({
  page,
}) => {
  await walkTo(
    page,
    "delivery",
    async (step) => {
      if (step === "characters") await picturesLoaded(page, "characters");
      if (step === "review") await picturesLoaded(page, "review", 5);
    },
    async () => {
      await picturesLoaded(page, "photos");
    },
  );

  // a page picture that cannot be loaded: a visible text with Reload, never a blank box
  let fail = true;
  await page.route("**/files/images/**", (route) =>
    fail ? route.fulfill({ status: 404, body: "" }) : route.continue(),
  );
  await page.getByRole("button", { name: "Back to the pages" }).click();
  await expect(h1(page, "review")).toBeVisible();
  const failed = page.getByText("This picture could not be shown — try Reload").first();
  await expect(failed).toBeVisible();
  fail = false;
  await page
    .getByRole("button", { name: /^Reload the picture: / })
    .first()
    .click();
  await expect(page.locator("li.page-card").first().getByRole("img")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator("li.page-card")
        .first()
        .locator("img")
        .evaluate((i) => (i as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
});

test("(o) going back: the step list, the Back button, browser Back and Forward, and a reload keep the step", async ({
  page,
}) => {
  await walkTo(page, "characters");
  await expect(page.getByRole("button", { name: "These look right" })).toBeVisible(SLOW);
  const steps = page.getByRole("navigation", { name: "Steps" });
  await expect(steps.getByRole("listitem")).toHaveCount(10);
  await expect(steps.locator('[aria-current="step"]')).toHaveText("Characters");
  await expect(steps.getByRole("button", { name: "Step 6, Dedication" })).toHaveCount(0); // not reached yet

  // the step list opens an earlier step
  await steps.getByRole("button", { name: "Step 3, Photos" }).click();
  await expect(h1(page, "photos")).toBeVisible();
  await expect(page).toHaveURL(/#\/photos$/);
  // browser Back and Forward
  await page.goBack();
  await expect(h1(page, "characters")).toBeVisible(SLOW);
  await page.goForward();
  await expect(h1(page, "photos")).toBeVisible();
  // the Back button
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(h1(page, "family")).toBeVisible();
  // a reached later step stays a link, and a reload keeps an earlier step's hash
  await expect(steps.getByRole("button", { name: "Step 5, Characters" })).toBeVisible();
  await page.reload();
  await expect(h1(page, "family")).toBeVisible(SLOW);
  await steps.getByRole("button", { name: "Step 5, Characters" }).click();
  await expect(h1(page, "characters")).toBeVisible();
  await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
  // Back on the later steps
  await page.getByRole("button", { name: "These look right" }).click();
  await expect(h1(page, "dedication")).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(h1(page, "characters")).toBeVisible();
});

test("(p) while the book is made: indicator, stage, page counts, time and live pictures; earlier steps are paused", async ({
  page,
}) => {
  const root = process.env.FAMILY_UX_ROOT!;
  await walkTo(page, "summary");
  const orderId = (await savedOrderId(page))!;
  const hold = join(root, "orders-work", orderId, "fake-hold-pages");
  mkdirSync(join(root, "orders-work", orderId), { recursive: true });
  writeFileSync(hold, ""); // the fake runner waits after each page while this file exists
  try {
    await expect(page.getByText(/The pictures will cost about/)).toBeVisible(SLOW);
    await page.getByRole("button", { name: "Make my book" }).click();
    await expect(h1(page, "progress")).toBeVisible();
    const wait = page.locator(".wait");
    await expect(wait.locator(".spinner")).toBeVisible();
    await expect(wait.getByText("Now: Drawing the pages")).toBeVisible(SLOW);
    await expect(wait.getByText(/^1 of \d+ pages drawn$/)).toBeVisible(SLOW);
    await expect(wait.getByText(/^Time so far: /)).toBeVisible();
    const live = wait.getByRole("list", { name: "Pictures drawn so far" }).getByRole("img");
    await expect(live).toHaveCount(1);
    await expect.poll(() => live.first().evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect((await (await page.request.get(`/api/orders/${orderId}`)).json()).run.state).toBe("running"); // before the end
    await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0); // no Back while running

    // an earlier step opens paused
    await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: "Step 4, Describe" }).click();
    await expect(h1(page, "describe")).toBeVisible();
    await expect(page.getByText("Your book is being made — changes are paused until it finishes")).toBeVisible();
    await expect(page.getByLabel("How should we draw Dana?")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Draw the characters" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "See how it is going" }).click();
    await expect(h1(page, "progress")).toBeVisible();
  } finally {
    rmSync(hold, { force: true });
  }
  await expect(h1(page, "review")).toBeVisible(SLOW);
});

test("(q) a saved order that no longer exists: a notice, and the start step", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("create:orderId", "fam-00000000"));
  await page.goto("/create.html");
  await expect(h1(page, "start")).toBeVisible(SLOW);
  await expect(
    page.getByText(/The book you started on this computer \(fam-00000000\) could not be found/).first(),
  ).toBeVisible();
  await expect(page.getByLabel("I am an adult")).toBeVisible();
});

test("(r) a typed hash for a step not reached yet does not open it", async ({ page }) => {
  await doStart(page);
  await doFamily(page); // now on photos; nothing later reached
  const orderId = (await savedOrderId(page))!;
  await page.evaluate(() => {
    location.hash = "#/review";
  });
  await expect(page).toHaveURL(/#\/photos$/);
  await expect(h1(page, "photos")).toBeVisible();
  await expect(h1(page, "review")).toHaveCount(0);
  expect((await (await page.request.get(`/api/orders/${orderId}`)).json()).step).toBe("photos");
  // an earlier step by hash still opens
  await page.evaluate(() => {
    location.hash = "#/family";
  });
  await expect(h1(page, "family")).toBeVisible();
});

test("(s) a 401 from the API shows one sign-in panel, whichever call got it, and nothing more is requested", async ({
  page,
}) => {
  await doStart(page); // the family step, with a real (fake-runner) order
  await expect(page.getByLabel("First name")).toBeVisible(); // the step is fully drawn before the API starts answering 401
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
  const apiCalls: string[] = [];
  await page.route("**/api/**", async (route) => {
    apiCalls.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ error: "sign in first" }),
    });
  });
  // Back saves the step (PUT step): a call that does not go through errorBox
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const heading = page.getByRole("heading", { level: 1, name: "Sign in or create a free account to make your book" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.locator(".signin-panel")).toHaveCount(1);
  await expect(page.locator(".signin-panel").getByText("any email address")).toBeVisible();
  await expect(page.locator(".signin-panel").getByText("6-digit code")).toBeVisible();
  await expect(page.locator(".signin-panel").getByText("No account? Create one")).toHaveCount(0);
  const link = page.locator(".signin-panel").getByRole("link", { name: "Sign in or create a free account" });
  await expect(link).toBeVisible();
  await expect(page.locator(".signin-panel").getByRole("link")).toHaveCount(1);
  const href = (await link.getAttribute("href"))!;
  expect(href.startsWith("/sign-in.html?next=")).toBe(true);
  expect(href.endsWith("%23%2Ffamily")).toBe(true); // comes back to the step it was on
  await expect(page.getByText(/not reachable/)).toHaveCount(0);
  expect(apiCalls.length).toBeGreaterThan(0);

  // after the panel: a header step click must not call the API again nor draw a second panel
  const seen = apiCalls.length;
  await page.getByRole("navigation", { name: "Steps" }).getByRole("button").first().click();
  await page.waitForTimeout(500);
  expect(apiCalls.length).toBe(seen);
  await expect(page.locator(".signin-panel")).toHaveCount(1);
  await expect(heading).toBeVisible();

  // browser history: each hash change re-enters the panel guard, still exactly one panel
  await page.goBack();
  await page.waitForTimeout(300);
  await expect(page.locator(".signin-panel")).toHaveCount(1);
  await page.goForward();
  await page.waitForTimeout(300);
  await expect(page.locator(".signin-panel")).toHaveCount(1);
  await expect(heading).toBeVisible();

  // a page load with the saved order (GET order at the start) gets the same single panel, not "not reachable"
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.locator(".signin-panel")).toHaveCount(1);
  await expect(page.getByText(/not reachable/)).toHaveCount(0);
});

test("(t) the header bar 'Step n of 10' is a progressbar with a value, a maximum and a visible label on every step", async ({
  page,
}) => {
  await walkTo(page, "delivery", async (step) => {
    const n = ORDER_STEPS.indexOf(step as (typeof ORDER_STEPS)[number]) + 1;
    const bar = page.locator(".pbar-track.step-bar");
    await expect(bar).toHaveAttribute("role", "progressbar");
    await expect(bar).toHaveAttribute("aria-valuenow", String(n));
    await expect(bar).toHaveAttribute("aria-valuemax", "10");
    await expect(bar).toHaveAttribute("aria-valuetext", new RegExp(`^Step ${n} of 10: .+`));
    await expect(page.locator("#step-label")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: new RegExp(`^Step ${n} of 10 — \\S.*$`) })).toHaveCount(1);
  });
});

// ---------------------------------------------------------------- support (Help)
const helpLink = (page: Page) => page.getByRole("link", { name: /^Help/ });

test("(u) Help is on every step; from the delivery step a book-linked thread is sent, answered, closed, reopened and a reply shows on the badge", async ({
  page,
}, info) => {
  const subject = `Delivery question ${info.project.name} ${Date.now()}`;
  await walkTo(page, "delivery", async () => {
    await expect(helpLink(page)).toBeVisible();
  });
  const orderId = (await savedOrderId(page))!;
  await noHorizontalScroll(page, "delivery step with Help");

  await page.getByRole("link", { name: "Ask for help with this book" }).click();
  await expect(page).toHaveURL(new RegExp(`#support/new/${orderId}$`));
  await expect(page.getByRole("heading", { level: 1, name: "New message" })).toBeFocused();
  await expect(page.getByRole("link", { name: "Back to my book" })).toBeVisible();
  await expect(page.getByLabel("About this book (optional)")).toHaveValue(orderId);
  expect((await (await page.request.get(`/api/orders/${orderId}`)).json()).step).toBe("delivery"); // the saved step is untouched
  await noHorizontalScroll(page, "new message form");

  // validation: errors next to the fields, focus on the first invalid one, counters tied to the fields
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByLabel("Subject")).toBeFocused();
  await expect(page.getByLabel("Subject")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("The subject cannot be empty.")).toBeVisible();
  await expect(page.getByText("The message cannot be empty.")).toBeVisible();
  await page.getByLabel("Subject").fill(subject);
  await expect(page.getByText(`${subject.length} of 120 characters`)).toBeVisible();
  expect(await page.getByLabel("Subject").getAttribute("aria-describedby")).toMatch(/count-\d+/);
  await page.getByLabel("Your message").fill("The last page looks odd.");
  await page.getByRole("button", { name: "Send message" }).click();

  // the new thread opens
  const title = page.getByRole("heading", { level: 1, name: subject });
  await expect(title).toBeVisible();
  await expect(page.getByText("The last page looks odd.")).toBeVisible();
  await expect(page.getByText("You", { exact: true })).toBeVisible();
  const tid = (await page.evaluate(() => location.hash)).replace("#support/", "");

  await page.getByLabel("Your reply").fill("One more thing.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("One more thing.")).toBeVisible();
  await page.getByRole("button", { name: "Close this conversation" }).click();
  await expect(page.getByText("Closed. Sending a reply opens it again.")).toBeVisible();
  await page.getByRole("button", { name: "Reopen this conversation" }).click();
  await expect(page.getByRole("button", { name: "Close this conversation" })).toBeVisible();

  // a reply from support (test-only route of the fake API) shows on the Help badge after returning to the book
  const fake = await page.request.post(`/api/support/threads/${tid}/__fake-reply`, {
    data: { body: "We will look at it." },
  });
  expect(fake.status()).toBe(201);
  await page.getByRole("link", { name: "Back to my book" }).click();
  await expect(h1(page, "delivery")).toBeVisible();
  await expect(helpLink(page).getByRole("img", { name: /unread repl/ })).toBeVisible();

  await helpLink(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(subject) })).toContainText("New reply");
  await page.getByRole("link", { name: new RegExp(subject) }).click();
  await expect(page.getByText("Support", { exact: true })).toBeVisible();
  await expect(page.getByText("We will look at it.")).toBeVisible();

  // the browser's Back returns to the list; the order's saved step is still the delivery step
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  expect((await (await page.request.get(`/api/orders/${orderId}`)).json()).step).toBe("delivery");
});

test("(v) a server error offers Ask for help with this book; too many messages (429) gets a friendly line", async ({
  page,
}) => {
  await doStart(page);
  const orderId = (await savedOrderId(page))!;
  await page.route("**/api/orders/*/family", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
  });
  await page.getByLabel("First name").fill("Dana");
  await page.getByRole("button", { name: "Next" }).click();
  const ask = page.locator(".error-box").getByRole("link", { name: "Ask for help with this book" });
  await expect(ask).toHaveCount(1);
  await ask.click();
  await expect(page.getByLabel("About this book (optional)")).toHaveValue(orderId);

  await page.route("**/api/support/threads", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 429,
      contentType: "application/json",
      body: JSON.stringify({ error: "too many messages; try again later" }),
    });
  });
  await page.getByLabel("Subject").fill("Too many");
  await page.getByLabel("Your message").fill("Hello");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("You have sent many messages in the last hour. Please try again later.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await noHorizontalScroll(page, "support form after 429");
});

test("(w) a failing Help badge request is silent, and Help works with no open order", async ({ page }) => {
  await page.route("**/api/support/threads", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "down" }) });
  });
  await page.goto("/create.html");
  await expect(h1(page, "start")).toBeVisible();
  await expect(helpLink(page)).toHaveText("Help");
  await expect(page.locator(".help-badge")).toBeHidden();
  await expect(page.locator(".error-box")).toHaveCount(0);
  await helpLink(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await expect(page.locator(".error-box")).toHaveCount(1); // the list itself failed: shown here, not on the steps
  await page.getByRole("link", { name: "Back to my book" }).click();
  await expect(h1(page, "start")).toBeVisible();
});
