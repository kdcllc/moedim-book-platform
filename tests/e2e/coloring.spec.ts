import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- book data (disk, only to choose pages)
interface BookPage {
  number: number;
  title: string;
  coloring?: { file: string };
}

const book = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  title: string;
  pages: BookPage[];
};

const withColoring = book.pages.filter((p) => p.number !== 0 && p.coloring);
const PAGE = withColoring[0];
const OTHER = withColoring[1];
if (!PAGE?.coloring || !OTHER) throw new Error("book needs two pages with a coloring page");
const FILE = PAGE.coloring.file;

const hashFor = (n: number): string => `/#p=${n}`;
const sheet = (page: Page) => page.locator("#coloring-sheet");
const button = (page: Page) => page.locator("#btn-coloring");

async function openBook(page: Page, n: number): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed++;
    };
  });
  await page.goto(hashFor(n));
  await expect(page.locator("#page-indicator")).not.toHaveText("");
}

async function openSheet(page: Page): Promise<void> {
  await button(page).click();
  await expect(sheet(page)).toBeVisible();
}

const activeId = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id ?? "");
const activeText = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.textContent ?? "");

// ---------------------------------------------------------------- button
test("the Color button is inside the viewport on page 1 without scrolling", async ({ page }) => {
  await openBook(page, PAGE.number);
  await expect(button(page)).toBeVisible();
  const box = await button(page).boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) throw new Error("no box");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expect(button(page)).toHaveText("Color");
  await expect(button(page)).toHaveAttribute("aria-label", "Coloring page");
  await expect(button(page)).toHaveAttribute("aria-haspopup", "dialog");
  await expect(button(page)).toHaveAttribute("aria-controls", "coloring-sheet");
  await expect(button(page)).toHaveAttribute("aria-expanded", "false");
});

test("the Color button is hidden on the cover", async ({ page }) => {
  await openBook(page, 0);
  await expect(button(page)).toBeHidden();
  await expect(button(page)).toHaveAttribute("hidden", "");
});

test("no page renders the old coloring card", async ({ page }) => {
  await openBook(page, 0);
  for (const p of book.pages) {
    await page.evaluate((n) => {
      location.hash = `#p=${n}`;
    }, p.number);
    await expect(page.locator(".page[data-offset='0']")).toBeVisible();
    await expect(page.locator(".coloring-box")).toHaveCount(0);
    if (p.number !== 0) await expect(button(page)).toBeVisible({ visible: !!p.coloring });
  }
});

// ---------------------------------------------------------------- sheet contents
test("the sheet shows the title, picture and three buttons", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await expect(sheet(page)).toHaveAttribute("role", "dialog");
  await expect(sheet(page)).toHaveAttribute("aria-modal", "true");
  await expect(page.locator("#coloring-sheet-title")).toHaveText("Coloring page");
  await expect(sheet(page)).toHaveAttribute("aria-labelledby", "coloring-sheet-title");
  await expect(sheet(page)).toContainText(PAGE.title);
  const img = sheet(page).locator("img");
  await expect(img).toHaveAttribute("alt", `Coloring page: ${PAGE.title}`);
  await expect(img).toHaveAttribute("src", `/api/books/hanukkah/${FILE.replace(/^\//, "")}`);
  await expect(sheet(page).getByRole("button", { name: "Download" })).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "Print" })).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "Close" })).toBeVisible();
  await expect(button(page)).toHaveAttribute("aria-expanded", "true");
  expect(await activeText(page)).toBe("Download");
});

test("Download saves moedim-dev-books-coloring-pNN.png", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    sheet(page).getByRole("button", { name: "Download" }).click(),
  ]);
  const ext = FILE.match(/\.(\w+)$/)?.[1] ?? "png";
  expect(download.suggestedFilename()).toBe(
    `moedim-dev-books-coloring-p${String(PAGE.number).padStart(2, "0")}.${ext}`,
  );
});

test("Print fills the print sheet and calls window.print", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body")).toHaveClass(/printing/);
  await expect(page.locator("#print-sheet .print-title")).toHaveText(PAGE.title);
  await expect(page.locator("#print-sheet .print-book")).toHaveText(book.title);
  await expect(page.locator("#print-sheet img")).toHaveAttribute("alt", `Coloring page: ${PAGE.title}`);
  expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
});

// ---------------------------------------------------------------- closing and focus
test("Close returns focus to the Color button", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).getByRole("button", { name: "Close" }).click();
  await expect(sheet(page)).toBeHidden();
  expect(await activeId(page)).toBe("btn-coloring");
  await expect(button(page)).toHaveAttribute("aria-expanded", "false");
});

test("Escape closes the sheet, returns focus and does not turn the page", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE.number);
  await page.clock.pauseAt(Date.now() + 60_000);
  await openSheet(page);
  const before = await page.locator("#page-indicator").textContent();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  expect(await activeId(page)).toBe("btn-coloring");
  await page.clock.runFor(1000);
  await expect(page.locator("#page-indicator")).toHaveText(before ?? "");
});

test("a click on the backdrop closes the sheet; a click inside does not", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).locator(".sheet-page").click();
  await expect(sheet(page)).toBeVisible();
  await page.locator(".sheet-backdrop").click({ position: { x: 4, y: 4 } });
  await expect(sheet(page)).toBeHidden();
  expect(await activeId(page)).toBe("btn-coloring");
});

// One test per spot, so each is checked on its own (B38).
for (const target of [".bottombar .progress", "#page-indicator"]) {
  test(`a tap on the bottom bar outside the Color button (${target}) closes the sheet`, async ({ page }) => {
    await openBook(page, PAGE.number);
    await openSheet(page);
    await page.locator(target).click();
    await expect(sheet(page)).toBeHidden();
    expect(await activeId(page)).toBe("btn-coloring");
  });
}

test("Tab and Shift+Tab stay inside the sheet", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  const order = ["Download", "Print", "Close", "Download", "Print"];
  for (const name of order.slice(1)) {
    await page.keyboard.press("Tab");
    expect(await activeText(page)).toBe(name);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await activeText(page)).toBe("Download");
  await page.keyboard.press("Shift+Tab");
  expect(await activeText(page)).toBe("Close");
});

test("page-turn keys do nothing while the sheet is open", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE.number);
  await page.clock.pauseAt(Date.now() + 60_000);
  await openSheet(page);
  const before = await page.locator("#page-indicator").textContent();
  for (const key of ["ArrowRight", "ArrowLeft", "PageDown", "PageUp", "End", "Home"]) await page.keyboard.press(key);
  await page.clock.runFor(1500);
  await expect(page.locator("#page-indicator")).toHaveText(before ?? "");
  await expect(sheet(page)).toBeVisible();
});

// ---------------------------------------------------------------- other panels
test("opening the sheet closes the read-aloud panel and the contents drawer", async ({ page }) => {
  await openBook(page, PAGE.number);
  const settings = page.locator("#btn-read-settings");
  test.skip(!(await settings.isVisible()), "no speech synthesis in this browser");
  await settings.click();
  await expect(page.locator("#read-panel")).toBeVisible();
  await openSheet(page);
  await expect(page.locator("#read-panel")).toBeHidden();
  await page.keyboard.press("Escape");
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await page.locator("#btn-toc-close").click();
  await page.locator("#btn-toc").click();
  await expect(page.locator("#toc")).toBeVisible();
  await button(page).focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeVisible();
  await expect(page.locator("#toc")).toBeHidden();
});

test("opening the drawer or the read-aloud panel closes the sheet", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await page.locator("#btn-toc").click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.locator("#toc")).toBeVisible();
  await page.locator("#btn-toc-close").click();

  const settings = page.locator("#btn-read-settings");
  if (await settings.isVisible()) {
    await openSheet(page);
    await settings.click();
    await expect(sheet(page)).toBeHidden();
    await expect(page.locator("#read-panel")).toBeVisible();
  }
});

test("opening the glossary closes the sheet", async ({ page }) => {
  await openBook(page, PAGE.number);
  const term = page.locator(".page[data-offset='0'] .gloss").first();
  for (const p of withColoring) {
    if ((await term.count()) > 0) break;
    await page.evaluate((n) => {
      location.hash = `#p=${n}`;
    }, p.number);
    await expect(page.locator(".page[data-offset='0']")).toBeVisible();
  }
  expect(await term.count()).toBeGreaterThan(0);
  await openSheet(page);
  await term.evaluate((n) => (n as HTMLElement).click());
  await expect(sheet(page)).toBeHidden();
});

test("turning the page closes the sheet", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await page.evaluate((n) => {
    location.hash = `#p=${n}`;
  }, OTHER.number);
  await expect(sheet(page)).toBeHidden();
  await expect(button(page)).toHaveAttribute("aria-expanded", "false");
});

// ---------------------------------------------------------------- failures and layout
test.describe("without a service worker", () => {
  test.use({ serviceWorkers: "block" });
  test("a missing coloring picture shows a message, turns off Download and Print, and keeps focus on Close", async ({
    page,
  }) => {
    await page.route(`**/${FILE.replace(/^\//, "")}`, (route) => route.fulfill({ status: 404, body: "" }));
    await openBook(page, PAGE.number);
    await openSheet(page);
    await expect(
      sheet(page).getByText("The picture can't be shown right now. Connect to the internet to download or print it."),
    ).toBeVisible();
    await expect(sheet(page).locator("img")).toBeHidden();
    await expect(sheet(page).getByRole("button", { name: "Download" })).toBeDisabled();
    await expect(sheet(page).getByRole("button", { name: "Print" })).toBeDisabled();
    await expect.poll(() => activeText(page)).toBe("Close");
    // Tab stays on the one button that works.
    await page.keyboard.press("Tab");
    expect(await activeText(page)).toBe("Close");
    await page.keyboard.press("Shift+Tab");
    expect(await activeText(page)).toBe("Close");
  });
});

test("the sheet is a bottom sheet on a phone and a centered card on a wide screen", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
  const box = await sheet(page).boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) throw new Error("no box");
  if (vp.width < 600) {
    expect(box.height).toBeLessThanOrEqual(vp.height * 0.85 + 1);
    expect(box.width).toBeGreaterThanOrEqual(vp.width - 2);
    const bar = await page.locator(".bottombar").boundingBox();
    if (!bar) throw new Error("no bar");
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y + 1);
  } else {
    expect(box.width).toBeLessThanOrEqual(420);
    expect(Math.abs(box.x + box.width / 2 - vp.width / 2)).toBeLessThanOrEqual(2);
  }
});

// ---------------------------------------------------------------- neighbour pages stay out of the focus order
test("Tab never reaches the hidden neighbour pages", async ({ page }) => {
  await openBook(page, 1);
  await expect(page.locator(".page[data-offset='1']")).toHaveCount(1);
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press("Tab");
    const inNeighbour = await page.evaluate(() => {
      const a = document.activeElement;
      return !!a?.closest(".page[data-offset='1'], .page[data-offset='-1']");
    });
    expect(inNeighbour).toBe(false);
  }
  expect(await page.locator(".stage").evaluate((n) => n.scrollLeft)).toBe(0);
  await expect(page.locator("#page-indicator")).toContainText("Page 1 of");
});

test("Tab reaches the current page's links and words, never the neighbours'", async ({ page }) => {
  const withLinks = book.pages.find(
    (p) => p.number > 1 && p.number < book.pages.length - 1 && (p as { references?: unknown[] }).references?.length,
  );
  if (!withLinks) throw new Error("book has no middle page with references");
  await openBook(page, withLinks.number);
  await expect(page.locator(".page[data-offset='-1']")).toHaveCount(1);
  await expect(page.locator(".page[data-offset='1']")).toHaveCount(1);
  let reachedCurrent = false;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const where = await page.evaluate(() => {
      const a = document.activeElement;
      if (a?.closest(".page[data-offset='1'], .page[data-offset='-1']")) return "neighbour";
      if (a?.closest(".page[data-offset='0']")?.querySelector(".ref-link, .gloss") && a.matches(".ref-link, .gloss"))
        return "current";
      return "other";
    });
    expect(where).not.toBe("neighbour");
    if (where === "current") reachedCurrent = true;
  }
  expect(reachedCurrent).toBe(true);
});

// ---------------------------------------------------------------- the read note gives way to the sheet
test("opening the sheet hides the online-voice fallback note", async ({ page, context }) => {
  await page.addInitScript(() => {
    const voices = [
      { name: "Alpha", voiceURI: "fake-en-us", lang: "en-US", localService: true, default: true },
      { name: "Delta Online", voiceURI: "fake-en-online", lang: "en-US", localService: false, default: false },
    ];
    interface U {
      onstart?: (() => void) | null;
    }
    const synth = {
      speaking: false,
      pending: false,
      paused: false,
      onvoiceschanged: null,
      getVoices: () => voices,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      speak: (u: U) => {
        synth.speaking = true;
        queueMicrotask(() => u.onstart?.());
      },
      cancel: () => {
        synth.speaking = false;
      },
    };
    class FakeUtterance {
      text: string;
      voice: unknown = null;
      lang = "";
      rate = 1;
      pitch = 1;
      volume = 1;
      constructor(t: string) {
        this.text = t;
      }
    }
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: FakeUtterance,
      configurable: true,
      writable: true,
    });
    localStorage.setItem("maccabees.readAloud", JSON.stringify({ voiceURI: "fake-en-online", speed: "normal" }));
  });
  await openBook(page, PAGE.number);
  await context.setOffline(true);
  await page.locator("#btn-read").click();
  await expect(page.locator(".read-note")).toBeVisible();
  // Open the sheet without a pointer click so the check does not depend on layout; the 1 s bound
  // must beat the note's own 4 s timer, so it proves the sheet hid the note.
  await button(page).evaluate((b) => (b as HTMLButtonElement).click());
  await expect(sheet(page)).toBeVisible();
  await expect(page.locator(".read-note")).toBeHidden({ timeout: 1000 });
});

// ---------------------------------------------------------------- after printing, page turns, short screens
test("after printing the sheet closes and focus goes back to the Color button", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body")).toHaveClass(/printing/);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("body")).not.toHaveClass(/printing/);
  await expect(sheet(page)).toBeHidden();
  expect(await activeId(page)).toBe("btn-coloring");
});

test("a page turn with focus in the sheet moves focus to the Color button", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#coloring-sheet"))).toBe(true);
  await page.evaluate((n) => {
    location.hash = `#p=${n}`;
  }, OTHER.number);
  await expect(sheet(page)).toBeHidden();
  await expect.poll(() => activeId(page)).toBe("btn-coloring");
});

test("a page turn to a page without a coloring page moves focus to the book", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#coloring-sheet"))).toBe(true);
  await page.evaluate(() => {
    location.hash = "#p=0";
  });
  await expect(page.locator("#page-indicator")).toHaveText("Cover");
  await expect.poll(() => activeId(page)).toBe("book");
});

test("on a phone held sideways the sheet's buttons are in view without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 839, height: 412 });
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
  await expect
    .poll(() =>
      sheet(page)
        .locator("img")
        .evaluate((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0),
    )
    .toBe(true);
  // The whole card fits: no scrolling inside the sheet to reach the buttons.
  const { scroll, client } = await sheet(page).evaluate((n) => ({ scroll: n.scrollHeight, client: n.clientHeight }));
  expect(scroll).toBeLessThanOrEqual(client + 1);
  const card = await sheet(page).boundingBox();
  if (!card) throw new Error("no card box");
  for (const name of ["Download", "Print", "Close"]) {
    const box = await sheet(page).getByRole("button", { name }).boundingBox();
    if (!box) throw new Error(`no ${name} box`);
    expect(box.y + box.height, `${name} bottom`).toBeLessThanOrEqual(card.y + card.height + 1);
    expect(box.y, `${name} top`).toBeGreaterThanOrEqual(0);
  }
});

test("without an afterprint event, the end of print media closes the sheet too", async ({ page }) => {
  // Stub the "print" media query before the app loads, so the test can say when printing ends.
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    const printMq = Object.assign(new EventTarget(), { matches: false, media: "print", onchange: null });
    (window as unknown as { __printMq: EventTarget }).__printMq = printMq;
    window.matchMedia = (q: string) => (q === "print" ? (printMq as unknown as MediaQueryList) : real(q));
  });
  await openBook(page, PAGE.number);
  await openSheet(page);
  await sheet(page).getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body")).toHaveClass(/printing/);
  await page.evaluate(() => {
    const mq = (window as unknown as { __printMq: EventTarget }).__printMq;
    mq.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  });
  await expect(page.locator("body")).not.toHaveClass(/printing/);
  await expect(sheet(page)).toBeHidden();
  expect(await activeId(page)).toBe("btn-coloring");
});

test("a sheet taller than the screen stops at 85% of the height and scrolls inside", async ({ page }) => {
  await openBook(page, PAGE.number);
  await openSheet(page);
  // Make the card's content much taller than the screen.
  await sheet(page).evaluate((n) => {
    const filler = document.createElement("div");
    filler.style.height = "2000px";
    n.prepend(filler);
  });
  const vp = page.viewportSize();
  const box = await sheet(page).boundingBox();
  if (!vp || !box) throw new Error("no box");
  expect(box.height).toBeLessThanOrEqual(vp.height * 0.85 + 1);
  expect(box.height).toBeGreaterThan(vp.height * 0.5);
  const { scroll, client } = await sheet(page).evaluate((n) => ({ scroll: n.scrollHeight, client: n.clientHeight }));
  expect(scroll).toBeGreaterThan(client);
});
