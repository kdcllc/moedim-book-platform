import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- book data (disk, only to choose pages)
interface BookPage {
  number: number;
  title: string;
  text: string[];
  coloring?: { file: string };
}

const book = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  pages: BookPage[];
};
const PAGE = book.pages.find((p) => p.number !== 0 && p.text.length > 0 && p.coloring);
if (!PAGE) throw new Error("book needs a story page with text and a coloring page");
const GLOSS_PAGE = book.pages.find((p) => p.number !== 0 && p.text.length > 0 && p.text.some((t) => /\S/.test(t)));
if (!GLOSS_PAGE) throw new Error("book has no story page");

const hashFor = (n: number): string => `/#p=${n}`;
const sheet = (page: Page) => page.locator("#coloring-sheet");

// ---------------------------------------------------------------- fake speech (nothing is ever spoken)
async function installFakeSpeech(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const voices = [
      { name: "Alpha English US", voiceURI: "fake-en-us", lang: "en-US", localService: true, default: true },
      { name: "Beta English UK", voiceURI: "fake-en-gb", lang: "en-GB", localService: true, default: false },
    ];
    const synth = {
      speaking: false,
      pending: false,
      paused: false,
      onvoiceschanged: null,
      getVoices: () => voices,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      speak: () => undefined,
      cancel: () => undefined,
    };
    class FakeUtterance {
      text: string;
      voice: unknown = null;
      lang = "";
      rate = 1;
      pitch = 1;
      volume = 1;
      onstart = null;
      onboundary = null;
      onend = null;
      onerror = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: FakeUtterance,
      configurable: true,
      writable: true,
    });
  });
}

async function openBook(page: Page, n: number): Promise<void> {
  await installFakeSpeech(page);
  await page.goto(hashFor(n));
  await expect(page.locator("#page-indicator")).not.toHaveText("");
  await expect(page.locator(".page[data-offset='0']")).toBeVisible();
}

async function openSheet(page: Page): Promise<void> {
  await page.locator("#btn-coloring").click();
  await expect(sheet(page)).toBeVisible();
  // wait for the slide-up animation so measurements are final
  await sheet(page).evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
}

async function openPanel(page: Page): Promise<void> {
  await page.locator("#btn-read-settings").click();
  await expect(page.locator("#read-panel")).toBeVisible();
}

// ---------------------------------------------------------------- colour maths (WCAG 2.x)
function parseColor(css: string): [number, number, number] {
  const hex = css.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex?.[1]) {
    const h =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((c) => c + c)
            .join("")
        : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = css.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/);
  if (rgb) {
    // A see-through colour has no single contrast ratio: refuse it rather than measure it wrongly.
    const a = rgb[4] === undefined ? 1 : rgb[4].endsWith("%") ? parseFloat(rgb[4]) / 100 : Number(rgb[4]);
    if (a < 1) throw new Error(`colour is not opaque: ${css}`);
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  throw new Error(`cannot parse colour: ${css}`);
}
function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: string, b: string): number {
  const la = luminance(parseColor(a)),
    lb = luminance(parseColor(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test("the contrast helper matches known WCAG ratios", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 1);
  expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  expect(contrast("rgb(255, 255, 255)", "rgb(255, 255, 255)")).toBeCloseTo(1, 5);
  expect(contrast("rgba(0, 0, 0, 1)", "#ffffff")).toBeCloseTo(21, 1);
  expect(() => contrast("rgba(0, 0, 0, 0.5)", "#ffffff")).toThrow(/not opaque/);
});

// ---------------------------------------------------------------- R1 first screen
test("the Color button, title and first line of the story are visible without scrolling", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 600, "R1 is a phone-only promise");
  await openBook(page, 1);
  const vp = page.viewportSize();
  if (!vp) throw new Error("no viewport");
  await expect(page.locator("#btn-coloring")).toBeVisible();

  const m = await page.evaluate(() => {
    const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
    if (!pg) throw new Error("no current page");
    const btn = document.querySelector<HTMLElement>("#btn-coloring")?.getBoundingClientRect();
    const title = pg.querySelector<HTMLElement>(".page-title")?.getBoundingClientRect();
    const p = pg.querySelector<HTMLElement>(".page-text p");
    if (!p || !btn || !title) throw new Error("missing elements");
    // first line = rects of the text after the drop cap, whose top is the smallest
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    while (walker.nextNode()) {
      const t = walker.currentNode as Text;
      if ((t.textContent ?? "").trim().length > 1) {
        node = t;
        break;
      }
    }
    if (!node) throw new Error("no text");
    const r = document.createRange();
    r.setStart(node, 1);
    r.setEnd(node, node.length);
    const rects = [...r.getClientRects()].filter((x) => x.width > 0);
    const top = Math.min(...rects.map((x) => x.top));
    const first = rects.filter((x) => Math.abs(x.top - top) < 4);
    const line = { top, bottom: Math.max(...first.map((x) => x.bottom)) };
    const pr = pg.getBoundingClientRect();
    return {
      btn: { top: btn.top, bottom: btn.bottom, left: btn.left, right: btn.right },
      title: { top: title.top, bottom: title.bottom },
      line,
      pageTop: pr.top,
      pageBottom: pr.bottom,
      scrollTop: pg.scrollTop,
      scrollY: window.scrollY,
    };
  });

  expect(m.scrollTop).toBe(0);
  expect(m.scrollY).toBe(0);
  expect(m.btn.top).toBeGreaterThanOrEqual(0);
  expect(m.btn.bottom).toBeLessThanOrEqual(vp.height);
  expect(m.btn.left).toBeGreaterThanOrEqual(0);
  expect(m.btn.right).toBeLessThanOrEqual(vp.width);

  // the visible part of the page: the page box clipped by the bottom bar and the viewport
  const bar = await page.locator(".bottombar").boundingBox();
  if (!bar) throw new Error("no bottom bar");
  const visibleBottom = Math.min(vp.height, m.pageBottom, bar.y);
  const visibleTop = Math.max(0, m.pageTop);
  expect(m.title.top).toBeGreaterThanOrEqual(visibleTop);
  expect(m.title.bottom).toBeLessThanOrEqual(visibleBottom);
  expect(m.line.top).toBeGreaterThanOrEqual(visibleTop);
  expect(m.line.bottom).toBeLessThanOrEqual(visibleBottom);
  expect(m.line.bottom).toBeGreaterThan(m.title.bottom);
});

// ---------------------------------------------------------------- R2 target sizes
const INTERACTIVE = "button, a, select, [role=button]";

async function tooSmall(page: Page, scope: string): Promise<string[]> {
  return page.evaluate(
    ([s, sel]) => {
      const out: string[] = [];
      for (const root of document.querySelectorAll(s ?? "")) {
        for (const el of root.querySelectorAll<HTMLElement>(sel ?? "")) {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (el.hidden || cs.display === "none" || cs.visibility === "hidden" || r.width === 0 || r.height === 0)
            continue;
          if (r.width < 44 - 0.01 || r.height < 44 - 0.01) {
            out.push(
              `${s} ${el.tagName.toLowerCase()}#${el.id}.${el.className} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`,
            );
          }
        }
      }
      return out;
    },
    [scope, INTERACTIVE],
  );
}

async function expectBig(page: Page, scope: string): Promise<void> {
  const count = await page.locator(`${scope} :is(${INTERACTIVE})`).evaluateAll(
    (els) =>
      els.filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length,
  );
  expect(count, `${scope} has visible controls`).toBeGreaterThan(0);
  expect(await tooSmall(page, scope)).toEqual([]);
}

test("top bar and bottom bar controls are at least 44x44", async ({ page }) => {
  await openBook(page, PAGE.number);
  await expect(page.locator("#btn-coloring")).toBeVisible();
  await expectBig(page, ".topbar");
  await expectBig(page, ".bottombar");
  const btn = await page.locator("#btn-coloring").boundingBox();
  expect(btn?.width).toBeGreaterThanOrEqual(44);
  expect(btn?.height).toBeGreaterThanOrEqual(44);
});

test("the read-aloud panel controls are at least 44x44", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openPanel(page);
  await expectBig(page, "#read-panel");
});

test("the coloring sheet controls are at least 44x44", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await expectBig(page, "#coloring-sheet");
});

test("the contents drawer controls are at least 44x44", async ({ page }) => {
  await openBook(page, PAGE.number);
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await expect(page.locator("#toc-list button").first()).toBeVisible();
  await expectBig(page, "#toc");
});

test("the glossary popover controls are at least 44x44", async ({ page }) => {
  await openBook(page, GLOSS_PAGE.number);
  let found = false;
  for (const p of book.pages.filter((x) => x.number !== 0)) {
    await page.evaluate((n) => {
      location.hash = `#p=${n}`;
    }, p.number);
    await expect(page.locator(".page[data-offset='0']")).toBeVisible();
    if ((await page.locator(".page[data-offset='0'] .gloss").count()) > 0) {
      found = true;
      break;
    }
  }
  expect(found, "some page has a glossary term").toBe(true);
  await page
    .locator(".page[data-offset='0'] .gloss")
    .first()
    .evaluate((n) => (n as HTMLElement).click());
  await expect(page.locator("#popover")).toBeVisible();
  await expectBig(page, "#popover");
});

// ---------------------------------------------------------------- R3 no sideways scroll at 360x740
test.describe("at 360x740", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  const SURFACES = [".topbar", ".bottombar", ".page[data-offset='0']", "#read-panel", "#coloring-sheet"];

  // innerWidth widens to the content width on isMobile projects, so compare with clientWidth;
  // fixed surfaces never reach documentElement.scrollWidth, so each rendered one is measured itself.
  const noSideways = async (page: Page, expectRendered: string[]): Promise<void> => {
    const m = await page.evaluate((sels) => {
      const de = document.documentElement;
      const surfaces = sels.map((sel) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || el.hidden) return { sel, rendered: false, left: 0, right: 0, sw: 0, cw: 0 };
        const r = el.getBoundingClientRect();
        const rendered = getComputedStyle(el).display !== "none" && r.width > 0;
        return { sel, rendered, left: r.left, right: r.right, sw: el.scrollWidth, cw: el.clientWidth };
      });
      return { cw: de.clientWidth, sw: de.scrollWidth, surfaces };
    }, SURFACES);
    expect(m.cw).toBe(360);
    expect(m.sw).toBeLessThanOrEqual(m.cw);
    const rendered = m.surfaces.filter((x) => x.rendered);
    for (const sel of expectRendered)
      expect(
        rendered.map((x) => x.sel),
        `${sel} is rendered`,
      ).toContain(sel);
    for (const x of rendered) {
      expect(x.left, `${x.sel} left`).toBeGreaterThanOrEqual(-0.5);
      expect(x.right, `${x.sel} right`).toBeLessThanOrEqual(m.cw + 0.5);
      expect(x.sw, `${x.sel} scrollWidth`).toBeLessThanOrEqual(x.cw);
    }
  };

  test("the cover does not scroll sideways", async ({ page }) => {
    await openBook(page, 0);
    await noSideways(page, [".topbar", ".bottombar", ".page[data-offset='0']"]);
  });
  test("page 1 does not scroll sideways", async ({ page }) => {
    await openBook(page, 1);
    await noSideways(page, [".topbar", ".bottombar", ".page[data-offset='0']"]);
  });
  test("the read-aloud panel does not scroll sideways", async ({ page }) => {
    await openBook(page, 1);
    await openPanel(page);
    await noSideways(page, [".topbar", ".bottombar", ".page[data-offset='0']", "#read-panel"]);
  });
  test("the coloring sheet does not scroll sideways", async ({ page }) => {
    await openBook(page, PAGE.number);
    await openSheet(page);
    await noSideways(page, [".topbar", ".bottombar", ".page[data-offset='0']", "#coloring-sheet"]);
  });
});

// ---------------------------------------------------------------- R4 focus ring
type Ring = { outlineStyle: string; outlineWidth: string; boxShadow: string };
const ring = (page: Page, sel: string): Promise<Ring> =>
  page.locator(sel).evaluate((n) => {
    const c = getComputedStyle(n);
    return { outlineStyle: c.outlineStyle, outlineWidth: c.outlineWidth, boxShadow: c.boxShadow };
  });

function expectRing(unfocused: Ring, focused: Ring): void {
  const outline = focused.outlineStyle !== "none" && parseFloat(focused.outlineWidth) > 0;
  const shadow = focused.boxShadow !== "none";
  expect(outline || shadow, `focused ring: ${JSON.stringify(focused)}`).toBe(true);
  expect(JSON.stringify(focused)).not.toBe(JSON.stringify(unfocused));
}

async function tabTo(page: Page, id: string): Promise<void> {
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    if ((await page.evaluate(() => document.activeElement?.id ?? "")) === id) return;
  }
  throw new Error(`Tab never reached #${id}`);
}

test("Tab focus on the Color and Read buttons shows a focus ring", async ({ page }) => {
  await openBook(page, PAGE.number);
  for (const id of ["btn-coloring", "btn-read"]) {
    const before = await ring(page, `#${id}`);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, id);
    await expect(page.locator(`#${id}`)).toBeFocused();
    expectRing(before, await ring(page, `#${id}`));
  }
});

test("the app's own focus ring is used, with at least 3:1 contrast on the bar and on paper", async ({ page }) => {
  await openBook(page, PAGE.number);
  const styleOf = (sel: string) =>
    page.locator(sel).evaluate((n) => {
      const c = getComputedStyle(n);
      return { style: c.outlineStyle, width: c.outlineWidth, color: c.outlineColor };
    });
  await tabTo(page, "btn-coloring");
  const bar = await page.locator(".bottombar").evaluate((n) => getComputedStyle(n).backgroundColor);
  const onBar = await styleOf("#btn-coloring");
  // "auto" would be the browser's own ring, which the app does not control.
  expect(onBar.style).toBe("solid");
  expect(onBar.width).toBe("3px");
  expect(contrast(onBar.color, bar)).toBeGreaterThanOrEqual(3);

  await openSheet(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const paper = await sheet(page).evaluate((n) => getComputedStyle(n).backgroundColor);
  const onPaper = await styleOf("#coloring-sheet .sheet-btn >> nth=0");
  expect(onPaper.style).toBe("solid");
  expect(contrast(onPaper.color, paper)).toBeGreaterThanOrEqual(3);
});

test("Tab focus on the sheet's Download button shows a focus ring", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  const download = sheet(page).getByRole("button", { name: "Download" });
  // the sheet focuses Download on open; Tab to Print (Download unfocused), then Shift+Tab back
  await page.keyboard.press("Tab");
  const unfocused = await ring(page, "#coloring-sheet .sheet-btn >> nth=0");
  await page.keyboard.press("Shift+Tab");
  await expect(download).toBeFocused();
  expectRing(unfocused, await ring(page, "#coloring-sheet .sheet-btn >> nth=0"));
});

// ---------------------------------------------------------------- R5 contrast
test("story text and the page indicator have at least 4.5:1 contrast", async ({ page }) => {
  await openBook(page, PAGE.number);
  const c = await page.evaluate(() => {
    const pg = document.querySelector<HTMLElement>(".page[data-offset='0']");
    const p = pg?.querySelector<HTMLElement>(".page-text p");
    const bar = document.querySelector<HTMLElement>(".bottombar");
    const ind = document.querySelector<HTMLElement>("#page-indicator");
    if (!pg || !p || !bar || !ind) throw new Error("missing elements");
    return {
      text: getComputedStyle(p).color,
      paper: getComputedStyle(pg).getPropertyValue("--paper"),
      indicator: getComputedStyle(ind).color,
      bar: getComputedStyle(bar).backgroundColor,
    };
  });
  expect(contrast(c.text, c.paper)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.indicator, c.bar)).toBeGreaterThanOrEqual(4.5);
});

// ---------------------------------------------------------------- R6 reduced motion
test("with reduced motion the coloring sheet has no running animation or transition", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openBook(page, PAGE.number);
  await page.locator("#btn-coloring").click();
  await expect(sheet(page)).toBeVisible();
  const running = await sheet(page).evaluate((n) => n.getAnimations().length);
  expect(running).toBe(0);
  const backdrop = await page.locator(".sheet-backdrop").evaluate((n) => n.getAnimations({ subtree: true }).length);
  expect(backdrop).toBe(0);
});
