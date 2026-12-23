import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- book data (disk, only to choose pages)
interface BookPage {
  number: number;
  title: string;
  text: string[];
  image: { file: string; alt: string };
}

const book = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  pages: BookPage[];
};
const COVER = book.pages.find((p) => p.number === 0);
const STORY = book.pages.find((p) => p.number !== 0 && p.text.length > 0);
if (!COVER || !STORY) throw new Error("book needs a cover and a story page with text");

const hashFor = (n: number): string => `/#p=${n}`;
const CURRENT = ".page[data-offset='0']";
const IMG = `${CURRENT} img.page-image`;

const SIZES = [
  { width: 412, height: 839 },
  { width: 375, height: 667 },
];

async function openPicture(page: Page, n: number): Promise<void> {
  await page.goto(hashFor(n));
  await expect(page.locator(CURRENT)).toBeVisible();
  await page.waitForFunction((sel) => {
    const i = document.querySelector<HTMLImageElement>(sel);
    return !!i && i.complete && i.naturalWidth > 0;
  }, IMG);
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Fit {
  objectFit: string;
  drawn: Rect;
  figure: Rect;
  page: Rect;
  scrollTop: number;
}

/** Shared helper: the content rectangle an `object-fit: contain` image draws inside its element box,
 *  from the box and the natural size (scale = min(w/nw, h/nh), centered). */
async function measureFit(page: Page): Promise<Fit> {
  return page.evaluate((sel) => {
    const img = document.querySelector<HTMLImageElement>(sel);
    const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
    const fig = img?.closest<HTMLElement>(".page-figure");
    if (!img || !pg || !fig) throw new Error("missing picture elements");
    const box = img.getBoundingClientRect();
    const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
    const w = img.naturalWidth * scale,
      h = img.naturalHeight * scale;
    const left = box.left + (box.width - w) / 2,
      top = box.top + (box.height - h) / 2;
    const r = (b: DOMRect): { left: number; top: number; right: number; bottom: number } => ({
      left: b.left,
      top: b.top,
      right: b.right,
      bottom: b.bottom,
    });
    return {
      objectFit: getComputedStyle(img).objectFit,
      drawn: { left, top, right: left + w, bottom: top + h },
      figure: r(fig.getBoundingClientRect()),
      page: r(pg.getBoundingClientRect()),
      scrollTop: pg.scrollTop,
    };
  }, IMG);
}

function expectInside(inner: Rect, outer: Rect, what: string): void {
  expect(inner.left, `${what} left`).toBeGreaterThanOrEqual(outer.left - 1);
  expect(inner.top, `${what} top`).toBeGreaterThanOrEqual(outer.top - 1);
  expect(inner.right, `${what} right`).toBeLessThanOrEqual(outer.right + 1);
  expect(inner.bottom, `${what} bottom`).toBeLessThanOrEqual(outer.bottom + 1);
}

async function expectWholePicture(page: Page): Promise<void> {
  const m = await measureFit(page);
  expect(m.scrollTop, "measured at scroll 0").toBe(0);
  // (a) the picture is contained, not cropped
  expect(m.objectFit).toBe("contain");
  // (b) the drawn picture lies inside its frame and inside the visible page
  expectInside(m.drawn, m.figure, "drawn picture in figure");
  expectInside(m.drawn, m.page, "drawn picture in page");
  // (c) it fills the frame in at least one direction, so a tiny picture cannot pass
  const dw = m.drawn.right - m.drawn.left,
    dh = m.drawn.bottom - m.drawn.top;
  const fw = m.figure.right - m.figure.left,
    fh = m.figure.bottom - m.figure.top;
  expect(dw, "drawn width is positive").toBeGreaterThan(0);
  expect(
    dw >= 0.98 * fw || dh >= 0.98 * fh,
    `drawn ${dw.toFixed(1)}x${dh.toFixed(1)} fills figure ${fw.toFixed(1)}x${fh.toFixed(1)}`,
  ).toBe(true);
}

// ---------------------------------------------------------------- fit on each project's default viewport
for (const [label, pg] of [
  ["cover", COVER],
  ["story page", STORY],
] as const) {
  test(`the whole ${label} picture is shown at the default viewport`, async ({ page }) => {
    await openPicture(page, pg.number);
    await expectWholePicture(page);
  });
}

// ---------------------------------------------------------------- fit and peek at the two phone sizes
test.describe("phone sizes", () => {
  for (const size of SIZES) {
    const at = `${size.width}x${size.height}`;

    for (const [label, pg] of [
      ["cover", COVER],
      ["story page", STORY],
    ] as const) {
      test(`the whole ${label} picture is shown at ${at}`, async ({ page }, testInfo) => {
        test.skip(testInfo.project.name !== "phone", "phone sizes only apply to the phone project");
        await page.setViewportSize(size);
        await openPicture(page, pg.number);
        await expectWholePicture(page);
      });
    }

    test(`the story title peeks above the page bottom at ${at}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "phone", "the text peek is a phone-only promise");
      await page.setViewportSize(size);
      await openPicture(page, STORY.number);
      const m = await page.evaluate(() => {
        const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
        const title = pg?.querySelector<HTMLElement>(".page-title");
        if (!pg || !title) throw new Error("missing page or title");
        return {
          titleTop: title.getBoundingClientRect().top,
          pageBottom: pg.getBoundingClientRect().bottom,
          scrollTop: pg.scrollTop,
        };
      });
      expect(m.scrollTop).toBe(0);
      expect(m.pageBottom - m.titleTop, "title peek in px").toBeGreaterThanOrEqual(24);
    });

    test(`the cover title and swipe hint are fully visible at ${at}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "phone", "the text peek is a phone-only promise");
      await page.setViewportSize(size);
      await openPicture(page, COVER.number);
      const m = await page.evaluate(() => {
        const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
        const title = pg?.querySelector<HTMLElement>(".page-title")?.getBoundingClientRect();
        const hint = pg?.querySelector<HTMLElement>(".swipe-hint")?.getBoundingClientRect();
        if (!pg || !title || !hint) throw new Error("missing cover elements");
        const box = pg.getBoundingClientRect();
        const r = (b: DOMRect): { left: number; top: number; right: number; bottom: number } => ({
          left: b.left,
          top: b.top,
          right: b.right,
          bottom: b.bottom,
        });
        return { page: r(box), title: r(title), hint: r(hint) };
      });
      expect(m.title.bottom - m.title.top).toBeGreaterThan(0);
      expect(m.hint.bottom - m.hint.top).toBeGreaterThan(0);
      expectInside(m.title, m.page, "cover title");
      expectInside(m.hint, m.page, "swipe hint");
    });

    test(`the picture does not scroll sideways at ${at}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "phone", "the sideways check is a phone-only promise");
      await page.setViewportSize(size);
      await openPicture(page, STORY.number);
      // the window width widens on isMobile projects, so the check uses clientWidth
      const m = await page.evaluate(() => {
        const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
        const fig = pg?.querySelector<HTMLElement>(".page-figure");
        if (!pg || !fig) throw new Error("missing page or figure");
        const p = pg.getBoundingClientRect(),
          f = fig.getBoundingClientRect();
        return {
          cw: document.documentElement.clientWidth,
          page: { left: p.left, right: p.right, w: p.width, h: p.height },
          figure: { left: f.left, right: f.right, w: f.width, h: f.height },
          pageScrollWidth: pg.scrollWidth,
          pageClientWidth: pg.clientWidth,
        };
      });
      expect(m.cw).toBe(size.width);
      expect(m.page.w).toBeGreaterThan(0);
      expect(m.page.h).toBeGreaterThan(0);
      expect(m.figure.w).toBeGreaterThan(0);
      expect(m.figure.h).toBeGreaterThan(0);
      for (const [name, b] of [
        ["page", m.page],
        ["figure", m.figure],
      ] as const) {
        expect(b.left, `${name} left`).toBeGreaterThanOrEqual(-1);
        expect(b.right, `${name} right`).toBeLessThanOrEqual(m.cw + 1);
      }
      expect(m.pageScrollWidth).toBeLessThanOrEqual(m.pageClientWidth);
    });
  }
});

// ---------------------------------------------------------------- backdrop
test("the blurred backdrop uses the page's own picture and adds nothing to the accessibility tree", async ({
  page,
}) => {
  await openPicture(page, STORY.number);
  const fileName = STORY.image.file.split("/").pop() ?? STORY.image.file;
  const style = await page.locator(`${CURRENT} .page-figure`).evaluate((fig) => {
    const cs = getComputedStyle(fig, "::before");
    return { backgroundImage: cs.backgroundImage, filter: cs.filter };
  });
  expect(style.backgroundImage).toContain(fileName);
  expect(style.filter).toContain("blur(");
  // only the img, with its book.json alt, is exposed
  await expect(page.locator(`${CURRENT} .page-figure`)).toMatchAriaSnapshot(
    `- /children: equal\n- img ${JSON.stringify(STORY.image.alt)}`,
  );
  expect(await page.locator(`${CURRENT} .page-figure`).evaluate((fig) => fig.children.length)).toBe(1);
});

// ---------------------------------------------------------------- failures (route based)
test.describe("without a service worker", () => {
  test.use({ serviceWorkers: "block" });

  test("a picture that fails to load hides its frame", async ({ page }) => {
    await page.route("**/images/**", (route) => route.abort());
    await page.goto(hashFor(STORY.number));
    await expect(page.locator(CURRENT)).toBeVisible();
    const figure = page.locator(`${CURRENT} .page-figure`);
    await expect(figure).toHaveClass(/\bmissing\b/);
    expect(await figure.evaluate((f) => getComputedStyle(f).visibility)).toBe("hidden");
  });

  test("the frame has its height before the picture loads", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone", "the layout-shift check is phone-only");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/images/**", async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(hashFor(STORY.number));
    const figure = page.locator(`${CURRENT} .page-figure`);
    await expect(figure).toBeVisible();
    const before = await page.evaluate((sel) => {
      const i = document.querySelector<HTMLImageElement>(sel);
      return { loaded: !!i && i.complete && i.naturalWidth > 0 };
    }, IMG);
    expect(before.loaded, "picture still held").toBe(false);
    const heightBefore = (await figure.boundingBox())?.height ?? 0;
    expect(heightBefore).toBeGreaterThan(100);
    release();
    await page.waitForFunction((sel) => {
      const i = document.querySelector<HTMLImageElement>(sel);
      return !!i && i.complete && i.naturalWidth > 0;
    }, IMG);
    const heightAfter = (await figure.boundingBox())?.height ?? 0;
    expect(Math.abs(heightAfter - heightBefore), "frame height does not jump on load").toBeLessThanOrEqual(1);
  });
});
