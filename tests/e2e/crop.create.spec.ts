// The "Crop from a family photo" tool on the Photos step of the wizard (create.html), against the Vite dev server
// with the fake runner (see playwright.config.ts). Every test makes its own order; pictures are drawn in the page
// with a canvas, with synthetic people only. Nothing leaves localhost.
import { expect, type Locator, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- helpers (copied from create.spec.ts)
const SLOW = { timeout: 45_000 };
const h1 = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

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

/** The page (documentElement) and the dialog do not scroll sideways; clientWidth, not innerWidth (isMobile projects). */
async function noSideScroll(page: Page, where: string): Promise<void> {
  const over = await page.evaluate(() => {
    const d = document.documentElement;
    const dlg = document.querySelector("dialog.crop-dialog") as HTMLElement | null;
    return { page: d.scrollWidth - d.clientWidth, dialog: dlg ? dlg.scrollWidth - dlg.clientWidth : 0 };
  });
  expect(over.page, `page overflows sideways on ${where}`).toBeLessThanOrEqual(0);
  expect(over.dialog, `dialog overflows sideways on ${where}`).toBeLessThanOrEqual(0);
}

/** Starts an order and fills the family step with `names`, ending on the Photos step. */
async function toPhotos(page: Page, names: string[] = ["Dana", "Noa"]): Promise<void> {
  await page.goto("/create.html");
  await expect(h1(page, "Make your family's book")).toBeVisible();
  await page.getByLabel("I am an adult").check();
  await page.getByLabel(/I have the right to use every photo/).check();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(h1(page, "Your family")).toBeVisible();
  await page.getByLabel("First name").first().fill(names[0]!);
  for (let i = 1; i < names.length; i += 1) {
    await page.getByRole("button", { name: "Add a person" }).click();
    await page.getByLabel("First name").nth(i).fill(names[i]!);
  }
  await page.getByRole("button", { name: "Next" }).click();
  await expect(h1(page, "Photos")).toBeVisible();
}

const entry = (page: Page) => page.getByLabel("Choose a family photo");
const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Crop a photo for each person" });

async function openCrop(page: Page, width: number, height: number): Promise<Locator> {
  await entry(page).setInputFiles({
    name: "family.png",
    mimeType: "image/png",
    buffer: await makePng(page, width, height),
  });
  const dlg = dialogOf(page);
  await expect(dlg).toBeVisible(SLOW);
  return dlg;
}

const sizeText = (dlg: Locator) => dlg.locator("p.crop-size");
const stageCanvas = (dlg: Locator) => dlg.locator("canvas.crop-image");
const cropBox = (dlg: Locator) => dlg.getByRole("group", { name: /Crop box/ });
const warning = (dlg: Locator) => dlg.locator("p.crop-warn");

async function readSize(dlg: Locator): Promise<{ width: number; height: number }> {
  const m = /^(\d+) × (\d+) pixels$/.exec((await sizeText(dlg).textContent()) ?? "");
  expect(m, "the size text reads 'W × H pixels'").not.toBeNull();
  return { width: Number(m![1]), height: Number(m![2]) };
}

async function rectOf(loc: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  expect(b).not.toBeNull();
  return b!;
}

/** A pointer drag with the mouse from (x0,y0) to (x1,y1) in page pixels. */
async function drag(page: Page, x0: number, y0: number, x1: number, y1: number): Promise<void> {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 6 });
  await page.mouse.up();
}

/** Draws a box over the stage, from (fx0,fy0) to (fx1,fy1) as fractions of the shown picture. */
async function drawBox(page: Page, dlg: Locator, fx0: number, fy0: number, fx1: number, fy1: number): Promise<void> {
  const c = await rectOf(stageCanvas(dlg));
  await drag(page, c.x + c.width * fx0, c.y + c.height * fy0, c.x + c.width * fx1, c.y + c.height * fy1);
}

async function jpegOfPhoto(page: Page, alt: string): Promise<{ width: number; height: number }> {
  const img = page.getByRole("img", { name: alt });
  await expect(img).toBeVisible(SLOW);
  const src = (await img.getAttribute("src"))!;
  expect(src).toContain("/files/photos/");
  const res = await page.request.get(src);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
  return jpegSize(await res.body());
}

// ---------------------------------------------------------------- tests
test("(1) the entry opens the dialog with the title, numbered steps, rules and the drawn example", async ({ page }) => {
  await toPhotos(page);
  await expect(page.getByText("Crop from a family photo", { exact: true })).toBeVisible();
  const dlg = await openCrop(page, 2400, 1600);
  await expect(dlg.getByRole("heading", { level: 2, name: "Crop a photo for each person" })).toBeVisible();
  await expect(dlg.locator("ol.crop-steps > li")).toHaveCount(6);
  await expect(dlg.locator("ol.crop-steps > li").first()).toHaveText("Pick the person.");
  await expect(dlg.locator("ol.crop-steps > li").last()).toHaveText("Press Done when everyone has a photo.");
  await expect(dlg.locator("ul.crop-rules > li")).toHaveCount(6);
  await expect(dlg.locator("ul.crop-rules > li").first()).toHaveText("Include the whole head and the shoulders.");

  const art = dlg.getByRole("img");
  await expect(art).toHaveCount(3);
  await expect(art.nth(0)).toHaveAccessibleName(/one person with a box around the whole head and the shoulders/);
  await expect(art.nth(1)).toHaveAccessibleName(/small box that covers only the middle of the face/);
  await expect(art.nth(2)).toHaveAccessibleName(/two people standing side by side/);
  const captions = dlg.locator(".crop-example figcaption strong");
  await expect(captions).toHaveText(["Good", "Too tight", "Two people"]);

  // the picker, the box and the buttons are there
  await expect(dlg.getByLabel("Person", { exact: true })).toBeVisible();
  await expect(dlg.getByLabel("Person", { exact: true }).locator("option")).toHaveText([
    "Dana — 0 of 3",
    "Noa — 0 of 3",
  ]);
  await expect(cropBox(dlg)).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Save for Dana" })).toBeEnabled();
  await expect(dlg.getByRole("button", { name: "Done" })).toBeVisible();
  await noSideScroll(page, "the open dialog");
});

test("(2) pointer: draw, move and resize the box; Save for the person adds the next photo", async ({ page }) => {
  await toPhotos(page);
  const dlg = await openCrop(page, 2400, 1600);
  // the default box: a centred square of half the shorter side
  await expect(sizeText(dlg)).toHaveText("800 × 800 pixels");

  // draw: roughly 30 % of the width by 50 % of the height of the 2400 x 1600 picture
  await drawBox(page, dlg, 0.1, 0.1, 0.4, 0.6);
  await expect.poll(async () => (await readSize(dlg)).width).toBeGreaterThan(660);
  const drawn = await readSize(dlg);
  expect(drawn.width).toBeLessThan(780);
  expect(drawn.height).toBeGreaterThan(740);
  expect(drawn.height).toBeLessThan(860);

  // the actions are sticky: Save is inside the viewport right after drawing (checked on the tablet, where the dialog scrolls)
  if (test.info().project.name === "create-tablet") {
    const vp = page.viewportSize()!;
    const sb = await dlg.getByRole("button", { name: "Save for Dana" }).boundingBox();
    expect(sb, "Save has a box").not.toBeNull();
    expect(sb!.y).toBeGreaterThanOrEqual(0);
    expect(sb!.y + sb!.height).toBeLessThanOrEqual(vp.height);
    expect(sb!.x).toBeGreaterThanOrEqual(0);
    expect(sb!.x + sb!.width).toBeLessThanOrEqual(vp.width);
  }

  // move: drag the box by 30 px to the right; the size is kept, the box follows the pointer
  const before = await rectOf(cropBox(dlg));
  await drag(
    page,
    before.x + before.width / 2,
    before.y + before.height / 2,
    before.x + before.width / 2 + 30,
    before.y + before.height / 2,
  );
  await expect.poll(async () => (await rectOf(cropBox(dlg))).x - before.x).toBeGreaterThan(25);
  const moved = await rectOf(cropBox(dlg));
  expect(moved.x - before.x).toBeLessThan(35);
  expect(Math.abs(moved.y - before.y)).toBeLessThan(2);
  await expect.poll(() => readSize(dlg)).toEqual(drawn);

  // resize by the bottom-right corner: dragging in and up makes the box smaller; the top-left corner stays
  const handle = await rectOf(cropBox(dlg).locator('[data-handle="se"]'));
  await drag(
    page,
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
    handle.x + handle.width / 2 - 20,
    handle.y + handle.height / 2 - 20,
  );
  await expect.poll(async () => (await readSize(dlg)).width).toBeLessThan(drawn.width - 20);
  const resized = await readSize(dlg);
  expect(resized.width).toBeLessThan(drawn.width - 20);
  expect(resized.height).toBeLessThan(drawn.height - 20);
  await expect.poll(async () => (await rectOf(cropBox(dlg))).width).toBeLessThan(moved.width - 15);
  const after = await rectOf(cropBox(dlg));
  expect(Math.abs(after.x - moved.x)).toBeLessThan(2);
  expect(Math.abs(after.y - moved.y)).toBeLessThan(2);
  expect(after.width).toBeLessThan(moved.width - 15);

  // save: the person card shows 1 of 3 added and a new thumbnail that loads
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await expect(dlg.getByLabel("Person", { exact: true }).locator("option").first()).toHaveText("Dana — 1 of 3", SLOW);
  await expect(page.getByText("1 of 3 added")).toBeVisible();
  // the visible confirmation names the next person, and clears when a new box is drawn
  const saved = dlg.locator("p.crop-saved");
  await expect(saved).toHaveText("Photo added for Dana. Now draw a box around Noa.");
  await expect(saved).toBeVisible();
  await drawBox(page, dlg, 0.5, 0.2, 0.8, 0.7);
  await expect(saved).toHaveText("");
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);
  const thumb = page.getByRole("img", { name: "Photo 1 of Dana" });
  await expect(thumb).toBeVisible();
  expect(await thumb.getAttribute("src")).toContain("/files/photos/");
  await expect.poll(() => thumb.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByText("0 of 3 added")).toBeVisible(); // Noa has none
});

test("(3) keyboard only: arrows move, R then arrows resize, Save by Enter, then the next person is selected", async ({
  page,
}) => {
  await toPhotos(page);
  const dlg = await openCrop(page, 2400, 1600);
  const box = cropBox(dlg);
  // the dialog opens with the title focused; the real tab order is the person picker, then the box
  await expect(dlg.getByRole("heading", { level: 2, name: "Crop a photo for each person" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dlg.getByLabel("Person", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(box).toBeFocused();
  await expect(sizeText(dlg)).toHaveText("800 × 800 pixels");
  const start = await rectOf(box);

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await rectOf(box)).x).toBeGreaterThan(start.x + 5);
  expect(await readSize(dlg)).toEqual({ width: 800, height: 800 }); // moving does not resize

  await page.keyboard.press("r");
  await expect(dlg.locator("p.crop-mode")).toHaveText(/^Mode: resize the box/); // text, not visibility: hidden on touch-only devices
  await page.keyboard.press("ArrowLeft"); // one step is 1 % of the longer side = 24 px
  await expect(sizeText(dlg)).toHaveText("776 × 800 pixels");
  await page.keyboard.press("ArrowUp");
  await expect(sizeText(dlg)).toHaveText("776 × 776 pixels");
  await page.keyboard.press("R");
  await expect(dlg.locator("p.crop-mode")).toHaveText(/^Mode: move the box\./);

  const save = dlg.getByRole("button", { name: "Save for Dana" });
  await save.focus();
  await page.keyboard.press("Enter");
  const picker = dlg.getByLabel("Person", { exact: true });
  await expect(picker.locator("option").first()).toHaveText("Dana — 1 of 3", SLOW);
  await expect(picker.locator("option:checked")).toHaveText("Noa — 0 of 3");
  await expect(dlg.getByRole("button", { name: "Save for Noa" })).toBeEnabled();
  await expect(dlg.locator("p.crop-saved")).toHaveText("Photo added for Dana. Now draw a box around Noa.");

  // Space works on the button too; the photo goes to Noa
  await dlg.getByRole("button", { name: "Save for Noa" }).focus();
  await page.keyboard.press("Space");
  await expect(picker.locator("option").nth(1)).toHaveText("Noa — 1 of 3", SLOW);
  await expect(dlg.locator("p.crop-saved")).toHaveText("Photo added for Noa. Now draw a box around Dana."); // Dana still has room
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(page.getByText("1 of 3 added")).toHaveCount(2);
});

test("(4) too small cannot be saved; a small box warns but can be saved", async ({ page }) => {
  await toPhotos(page, ["Dana"]);
  const dlg = await openCrop(page, 2400, 1600);
  const save = dlg.getByRole("button", { name: "Save for Dana" });
  await expect(save).toBeEnabled();
  await expect(warning(dlg)).toHaveText("");

  await cropBox(dlg).focus();
  await page.keyboard.press("r");
  await page.keyboard.press("Shift+ArrowLeft"); // 10 % of 2400 = 240 px
  await expect(sizeText(dlg)).toHaveText("560 × 800 pixels");
  await expect(warning(dlg)).toHaveText("");
  await expect(save).toBeEnabled();

  await page.keyboard.press("Shift+ArrowLeft"); // 320: under 512, over 256
  await expect(sizeText(dlg)).toHaveText("320 × 800 pixels");
  await expect(warning(dlg)).toContainText("Small: the face may not be recognised");
  await expect(warning(dlg)).not.toContainText("Too small");
  await expect(save).toBeEnabled();

  await page.keyboard.press("Shift+ArrowLeft"); // 80: under 256
  await expect(sizeText(dlg)).toHaveText("80 × 800 pixels");
  await expect(warning(dlg)).toContainText("Too small: draw a bigger box around the head and shoulders.");
  await expect(save).toBeDisabled();

  // nothing was uploaded by any of this
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("0 of 3 added")).toBeVisible();
  await expect(page.locator('img[src*="/files/photos/"]')).toHaveCount(0);
});

test("(5) full people: a person with 3 photos is a disabled option; when everyone is full the entry is off with its reason", async ({
  page,
}) => {
  await toPhotos(page);
  const input = page.getByLabel("Add photos of Dana");
  const pics = [1, 2, 3].map((i) => ({ name: `d${i}.png`, mimeType: "image/png", buffer: Buffer.alloc(0) as Buffer }));
  for (const p of pics) p.buffer = await makePng(page, 300 + pics.indexOf(p), 200);
  await input.setInputFiles(pics);
  await expect(page.getByText("3 of 3 added")).toBeVisible(SLOW);
  await expect(entry(page)).toBeEnabled();

  const dlg = await openCrop(page, 2400, 1600);
  const picker = dlg.getByLabel("Person", { exact: true });
  await expect(picker.locator("option").first()).toHaveText("Dana — 3 of 3");
  await expect(picker.locator("option").first()).toBeDisabled();
  await expect(picker.locator("option:checked")).toHaveText("Noa — 0 of 3");

  // fill Noa through the tool: the box stays; the third save makes everyone full
  for (let n = 1; n <= 3; n += 1) {
    await dlg.getByRole("button", { name: "Save for Noa" }).click();
    await expect(picker.locator("option").nth(1)).toHaveText(`Noa — ${n} of 3`, SLOW);
  }
  await expect(dlg.getByRole("button", { name: /^Save/ })).toBeDisabled();
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);

  await expect(entry(page)).toBeDisabled();
  await expect(page.getByText("Everyone already has 3 photos. Remove one first.")).toBeVisible();
  // focus goes to "Check my photos" when the entry is disabled
  await expect(page.getByRole("button", { name: "Check my photos" })).toBeFocused();

  // removing a photo gives the entry back
  await page.getByRole("button", { name: "Remove photo 1 of Noa" }).click();
  await expect(entry(page)).toBeEnabled();
  await expect(page.getByText("Everyone already has 3 photos. Remove one first.")).toHaveCount(0);
});

test("(6) Escape closes the dialog and returns focus to the entry; no sideways scroll", async ({ page }) => {
  await toPhotos(page);
  await noSideScroll(page, "the Photos step");
  const dlg = await openCrop(page, 2400, 1600);
  await noSideScroll(page, "the dialog");
  await drawBox(page, dlg, 0.05, 0.05, 0.95, 0.95);
  await noSideScroll(page, "the dialog with a large box");
  await expect(cropBox(dlg)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
  await noSideScroll(page, "the Photos step after closing");

  // Done returns focus the same way
  await openCrop(page, 2400, 1600);
  await dialogOf(page).getByRole("button", { name: "Done" }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
});

test("(7) the saved photo is a JPEG of at most 1600 px on its longer side", async ({ page }) => {
  await toPhotos(page, ["Dana"]);
  const dlg = await openCrop(page, 3200, 2400);
  // a box over nearly the whole 3200 x 2400 picture (start outside the default box so a new box is drawn)
  await drawBox(page, dlg, 0.003, 0.004, 0.997, 0.996);
  await expect.poll(async () => (await readSize(dlg)).width).toBeGreaterThan(3000);
  expect((await readSize(dlg)).height).toBeGreaterThan(2250);
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  await dlg.getByRole("button", { name: "Done" }).click();
  const { width, height } = await jpegOfPhoto(page, "Photo 1 of Dana");
  expect(Math.max(width, height)).toBe(1600); // scaled down to the limit, not smaller
  expect(Math.abs(width / height - 4 / 3)).toBeLessThan(0.02); // the shape of the box
});

test("(8a) bounded decode: a 5000x2500 picture is decoded at 4096x2048 (default box 1024 x 1024)", async ({ page }) => {
  await toPhotos(page, ["Dana"]);
  const dlg = await openCrop(page, 5000, 2500);
  await expect(sizeText(dlg)).toHaveText("1024 × 1024 pixels"); // not 1250 x 1250 from the full size
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  await dlg.getByRole("button", { name: "Done" }).click();
  const { width, height } = await jpegOfPhoto(page, "Photo 1 of Dana");
  expect(Math.max(width, height)).toBeLessThanOrEqual(1600);
  expect({ width, height }).toEqual({ width: 1024, height: 1024 });
});

test("(8b) bounded decode: a 2500x5000 portrait picture is decoded at 2048x4096 (default box 1024 x 1024)", async ({
  page,
}) => {
  await toPhotos(page, ["Dana"]);
  const dlg = await openCrop(page, 2500, 5000);
  await expect(sizeText(dlg)).toHaveText("1024 × 1024 pixels"); // not 1250 x 1250 from the full size
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  await dlg.getByRole("button", { name: "Done" }).click();
  const { width, height } = await jpegOfPhoto(page, "Photo 1 of Dana");
  expect(Math.max(width, height)).toBeLessThanOrEqual(1600);
  expect({ width, height }).toEqual({ width: 1024, height: 1024 });
});

/** Holds the first photo upload (PUT .../photos/...) for `ms`; `sent` resolves when the request has been sent. */
async function holdPhotoPut(page: Page, ms: number): Promise<{ sent: Promise<void>; finished: Promise<void> }> {
  let hitNow!: () => void;
  const hit = new Promise<void>((resolve) => {
    hitNow = resolve;
  });
  const finished = page
    .waitForResponse((r) => r.request().method() === "PUT" && /\/photos\//.test(r.url()))
    .then(
      () => undefined,
      () => undefined,
    );
  let held = false;
  await page.route(/\/api\/orders\/[^/]+\/photos\/.+/, async (route) => {
    if (route.request().method() !== "PUT" || held) {
      await route.continue();
      return;
    }
    held = true;
    hitNow();
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
  return { sent: hit, finished };
}

test("(9) a save that finishes after Done still adds the photo to the Photos step", async ({ page }) => {
  await toPhotos(page, ["Dana"]);
  const { sent } = await holdPhotoPut(page, 800);
  const dlg = await openCrop(page, 2400, 1600);
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await sent; // the upload is on its way and held
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByText("0 of 3 added")).toBeVisible(); // not saved yet
  // the upload finishes with the dialog gone: the card and the thumbnail still appear
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  const thumb = page.getByRole("img", { name: "Photo 1 of Dana" });
  await expect(thumb).toBeVisible();
  await expect.poll(() => thumb.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(dialogOf(page)).toHaveCount(0);
});

test("(10) leaving the Photos step while a save is held: the photo is there when the step is shown again", async ({
  page,
}) => {
  await toPhotos(page, ["Dana"]);
  const { sent, finished } = await holdPhotoPut(page, 800);
  const dlg = await openCrop(page, 2400, 1600);
  await dlg.getByRole("button", { name: "Save for Dana" }).click();
  await sent;
  await page.goBack(); // the family step; the dialog is closed with the step
  await expect(h1(page, "Your family")).toBeVisible();
  await expect(dialogOf(page)).toHaveCount(0);
  await finished; // the upload has gone through to the server
  await page.goForward();
  await expect(h1(page, "Photos")).toBeVisible();
  await expect(page.getByText("1 of 3 added")).toBeVisible(SLOW);
  await expect(page.getByRole("img", { name: "Photo 1 of Dana" })).toBeVisible();
  await expect(dialogOf(page)).toHaveCount(0);
});
