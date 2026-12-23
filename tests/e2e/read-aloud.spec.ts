import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ---------------------------------------------------------------- book data (disk, only to choose a page)
interface BookPage {
  number: number;
  title: string;
  text: string[];
}

const book = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  pages: BookPage[];
};

interface Choice {
  number: number;
  title: string;
  firstParagraph: string;
}

/** The first story page with text; fails clearly when there is none. */
function choosePage(): Choice {
  const p = book.pages.find((x) => x.number !== 0 && x.text.length > 0);
  if (!p) throw new Error("book has no story page with text");
  return { number: p.number, title: p.title, firstParagraph: p.text[0] ?? "" };
}

const PAGE = choosePage();

const hashFor = (c: Choice): string => `/#p=${c.number}`;
const STORAGE_KEY = "maccabees.readAloud";
const PREVIEW_TEXT = "Hello! I will read the story to you.";

// ---------------------------------------------------------------- fake speech
interface Spoken {
  text: string;
  voiceURI: string | undefined;
  rate: number;
  lang: string;
}
interface FakeOptions {
  lateVoices?: boolean;
  none?: boolean;
  savedVoiceURI?: string;
}

/** Replaces speechSynthesis / SpeechSynthesisUtterance before the app loads. Nothing is ever spoken. */
async function installFakeSpeech(page: Page, options: FakeOptions = {}): Promise<void> {
  await page.addInitScript((opts: FakeOptions) => {
    const w = window as unknown as Record<string, unknown>;
    if (opts.none) {
      delete (Window.prototype as unknown as Record<string, unknown>).speechSynthesis;
      delete w.speechSynthesis;
    } else {
      const voices = [
        { name: "Alpha English US", voiceURI: "fake-en-us", lang: "en-US", localService: true, default: true },
        { name: "Beta English UK", voiceURI: "fake-en-gb", lang: "en-GB", localService: true, default: false },
        { name: "Gamma Francais", voiceURI: "fake-fr-fr", lang: "fr-FR", localService: true, default: false },
        {
          name: "Delta Online English",
          voiceURI: "fake-en-online",
          lang: "en-US",
          localService: false,
          default: false,
        },
      ];
      w.__spoken = [];
      w.__cancelCount = 0;
      w.__pauseCount = 0;
      w.__resumeCount = 0;
      w.__voicesReady = !opts.lateVoices;
      const listeners: (() => void)[] = [];
      interface FakeU {
        voice?: { voiceURI: string; localService?: boolean } | null;
        onstart?: ((e: unknown) => void) | null;
        onboundary?: ((e: unknown) => void) | null;
        onend?: (() => void) | null;
        onerror?: ((e: { error: string }) => void) | null;
      }
      let current: FakeU | null = null;
      w.__mode = "start"; // what an online voice does after speak(): "start" | "error" | "silent"
      w.__errorValue = "network";
      const synth = {
        speaking: false,
        pending: false,
        paused: false,
        onvoiceschanged: null as (() => void) | null,
        getVoices: () => (w.__voicesReady ? voices : []),
        addEventListener: (type: string, fn: () => void) => {
          if (type === "voiceschanged") listeners.push(fn);
        },
        removeEventListener: () => undefined,
        speak: (u: FakeU & { text: string; rate: number; lang: string }) => {
          (w.__spoken as unknown[]).push({ text: u.text, voiceURI: u.voice?.voiceURI, rate: u.rate, lang: u.lang });
          current = u;
          synth.speaking = true;
          const mode = u.voice?.localService === false ? (w.__mode as string) : "start";
          if (mode === "start")
            queueMicrotask(() => {
              if (current === u) u.onstart?.({});
            });
          else if (mode === "error") {
            queueMicrotask(() => {
              if (current !== u) return;
              synth.speaking = false;
              u.onerror?.({ error: w.__errorValue as string });
            });
          }
        },
        cancel: () => {
          w.__cancelCount = (w.__cancelCount as number) + 1;
          synth.speaking = false;
          current = null;
        },
        pause: () => {
          w.__pauseCount = (w.__pauseCount as number) + 1;
          synth.paused = true;
        },
        resume: () => {
          w.__resumeCount = (w.__resumeCount as number) + 1;
          synth.paused = false;
        },
      };
      class FakeUtterance {
        text: string;
        voice: unknown = null;
        lang = "";
        rate = 1;
        pitch = 1;
        volume = 1;
        onstart: ((e: unknown) => void) | null = null;
        onboundary: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        onerror: ((e: { error: string }) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      w.__endSpeech = () => {
        const u = current;
        synth.speaking = false;
        current = null;
        u?.onend?.();
      };
      w.__fireError = (error: string) => {
        current?.onerror?.({ error });
      };
      w.__announceVoices = () => {
        w.__voicesReady = true;
        for (const fn of listeners) fn();
        synth.onvoiceschanged?.();
      };
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        value: FakeUtterance,
        configurable: true,
        writable: true,
      });
    }
    if (opts.savedVoiceURI) {
      localStorage.setItem("maccabees.readAloud", JSON.stringify({ voiceURI: opts.savedVoiceURI, speed: "normal" }));
    }
  }, options);
}

const spoken = (page: Page): Promise<Spoken[]> =>
  page.evaluate(() => (window as unknown as { __spoken: Spoken[] }).__spoken);
const cancelCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __cancelCount: number }).__cancelCount);
const endSpeech = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as { __endSpeech: () => void }).__endSpeech());

const setMode = (page: Page, mode: "start" | "error" | "silent", errorValue = "network"): Promise<void> =>
  page.evaluate(
    ([m, e]) => {
      const w = window as unknown as Record<string, unknown>;
      w.__mode = m;
      w.__errorValue = e;
    },
    [mode, errorValue],
  );
const fireError = (page: Page, error: string): Promise<void> =>
  page.evaluate((e) => (window as unknown as { __fireError: (x: string) => void }).__fireError(e), error);
const savedVoiceURI = (page: Page): Promise<string | null> =>
  page.evaluate(
    (k) => (JSON.parse(localStorage.getItem(k) ?? "{}") as { voiceURI?: string }).voiceURI ?? null,
    STORAGE_KEY,
  );
const note = (page: Page) => page.locator(".read-note");
/**
 * The note was never shown. Not `toBeHidden()`: that retries for 5 s and would pass once the
 * note's own 4 s timer hides it. A short real wait lets any pending show happen first.
 */
async function expectNoNote(page: Page): Promise<void> {
  await page.waitForTimeout(200);
  expect(await note(page).isVisible(), "the fallback note is not shown").toBe(false);
}
const keepAliveCounts = (page: Page): Promise<[number, number]> =>
  page.evaluate(() => {
    const w = window as unknown as { __pauseCount: number; __resumeCount: number };
    return [w.__pauseCount, w.__resumeCount];
  });
/** Makes the fake report that nothing is speaking, as a stalled online voice does. */
const stallSpeech = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { speechSynthesis: { speaking: boolean } }).speechSynthesis.speaking = false;
  });
const NOTE_TEXT = "Online voice not available, using device voice";

/** Clicks Read and returns the one new utterance it produced. */
async function readOnce(page: Page): Promise<Spoken> {
  const before = (await spoken(page)).length;
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(before + 1);
  const all = await spoken(page);
  const last = all[all.length - 1];
  if (!last) throw new Error("no utterance recorded");
  await endSpeech(page);
  await expect(page.locator("#btn-read")).not.toHaveClass(/speaking/);
  return last;
}

async function openBook(page: Page, choice: Choice, options: FakeOptions = {}): Promise<void> {
  await installFakeSpeech(page, options);
  await page.goto(hashFor(choice));
  await expect(page.locator("#page-indicator")).not.toHaveText("");
}

async function openPanel(page: Page): Promise<void> {
  await page.locator("#btn-read-settings").click();
  await expect(page.locator("#read-panel")).toBeVisible();
}

const voiceOptionLabels = (page: Page): Promise<string[]> =>
  page.locator("#read-voice option").evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).textContent ?? ""));

const EN_VOICE_LABELS = [
  "Default voice",
  "Alpha English US",
  "Beta English UK",
  "Delta Online English (needs internet)",
];

// ---------------------------------------------------------------- tests
test("voice list: Default voice, an On this device group, an Online voices group, and the help line", async ({
  page,
}) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await expect(page.locator("#read-voice option")).toHaveCount(4);
  expect(await voiceOptionLabels(page)).toEqual(EN_VOICE_LABELS);
  const values = await page
    .locator("#read-voice option")
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  expect(values).toEqual(["", "fake-en-us", "fake-en-gb", "fake-en-online"]);
  const groups = await page.locator("#read-voice > *").evaluateAll((nodes) =>
    nodes.map((n) => ({
      tag: n.tagName,
      label: n.tagName === "OPTGROUP" ? (n as HTMLOptGroupElement).label : "",
      options: [...n.querySelectorAll("option")].map((o) => o.value),
    })),
  );
  expect(groups).toEqual([
    { tag: "OPTION", label: "", options: [] },
    { tag: "OPTGROUP", label: "On this device", options: ["fake-en-us", "fake-en-gb"] },
    { tag: "OPTGROUP", label: "Online voices (need internet)", options: ["fake-en-online"] },
  ]);
  const help = page.locator("#read-voice-help");
  await expect(help).toBeVisible();
  await expect(help).toHaveText("Online voices need internet and send the page text to your browser's speech service.");
});

test("reads the story text of the page", async ({ page }) => {
  await openBook(page, PAGE);
  const u = await readOnce(page);
  expect(u.text).toContain(PAGE.firstParagraph);
});

test("voice and speed: the chosen voice and rate reach the utterance", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption("fake-en-gb");
  await page.locator('input[name="read-speed"][value="fast"]').check();
  const fast = await readOnce(page);
  expect(fast.voiceURI).toBe("fake-en-gb");
  expect(fast.lang).toBe("en-GB");
  expect(fast.rate).toBe(1.15);

  await page.locator('input[name="read-speed"][value="slow"]').check();
  const slow = await readOnce(page);
  expect(slow.voiceURI).toBe("fake-en-gb");
  expect(slow.rate).toBe(0.85);
});

test("default speed is normal", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await expect(page.locator('input[name="read-speed"]:checked')).toHaveValue("normal");
  expect((await readOnce(page)).rate).toBe(0.95);
});

test("preview speaks the sample sentence in the selected voice", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption("fake-en-us");
  await page.locator("#btn-voice-preview").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  const [u] = await spoken(page);
  expect(u?.text).toBe(PREVIEW_TEXT);
  expect(u?.voiceURI).toBe("fake-en-us");
});

test("remembered: choices survive a reload and are used by Read", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption("fake-en-gb");
  await page.locator('input[name="read-speed"][value="fast"]').check();
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toContain("fake-en-gb");

  await page.reload();
  await expect(page.locator("#page-indicator")).not.toHaveText("");
  await openPanel(page);
  await expect(page.locator("#read-voice")).toHaveValue("fake-en-gb");
  await expect(page.locator('input[name="read-speed"]:checked')).toHaveValue("fast");

  const u = await readOnce(page);
  expect(u.voiceURI).toBe("fake-en-gb");
  expect(u.rate).toBe(1.15);
});

test("missing saved voice falls back to the default voice without errors", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await openBook(page, PAGE, { savedVoiceURI: "fake-not-installed" });
  await openPanel(page);
  await expect(page.locator("#read-voice")).toHaveValue("");
  await expect(page.locator("#read-voice option:checked")).toHaveText("Default voice");
  const u = await readOnce(page);
  expect(u.voiceURI).toBeUndefined();
  expect(u.lang).toBe("en-US");
  expect(errors).toEqual([]);
  // A voice that is simply gone is not an online-voice fallback: no note.
  await expectNoNote(page);
});

test("late voices: the list fills when the device announces them", async ({ page }) => {
  await openBook(page, PAGE, { lateVoices: true });
  await openPanel(page);
  await expect(page.locator("#read-voice option")).toHaveCount(1);
  await expect(page.locator("#read-voice-help")).toBeHidden();
  await page.evaluate(() => (window as unknown as { __announceVoices: () => void }).__announceVoices());
  await expect(page.locator("#read-voice option")).toHaveCount(4);
  expect(await voiceOptionLabels(page)).toEqual(EN_VOICE_LABELS);
  await expect(page.locator("#read-voice-help")).toBeVisible();
});

test("panel keyboard and state: opens, ignores page-turn keys, Escape closes and returns focus", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  const panel = page.locator("#read-panel");
  const toggle = page.locator("#btn-read-settings");
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  const indicator = page.locator("#page-indicator");
  const before = (await indicator.textContent()) ?? "";
  await page.locator('input[name="read-speed"][value="normal"]').focus();
  await page.keyboard.press("ArrowRight");
  await page.clock.runFor(1000);
  // The key reached the radio group (it moved the selection) ...
  await expect(page.locator('input[name="read-speed"]:checked')).toHaveValue("fast");
  // ... but did not turn the page, even after the app had time to react.
  await expect(indicator).toHaveText(before);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
});

test("no speech support hides the read buttons and raises no errors", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await installFakeSpeech(page, { none: true });
  await page.goto(hashFor(PAGE));
  await expect(page.locator("#page-indicator")).not.toHaveText("");
  expect(await page.evaluate(() => "speechSynthesis" in window)).toBe(false);
  await expect(page.locator("#btn-read")).toBeHidden();
  await expect(page.locator("#btn-read-settings")).toBeHidden();
  expect(errors).toEqual([]);
});

test("narrow screen: no sideways scroll and touch targets are at least 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openBook(page, PAGE);
  await openPanel(page);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fits).toBe(true);

  const targets = [
    "#btn-read-settings",
    "#read-voice",
    "#btn-voice-preview",
    "#btn-read-panel-close",
    "#read-panel label.read-row",
  ];
  for (const selector of targets) {
    const loc = page.locator(selector);
    const count = await loc.count();
    expect(count, selector).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const box = await loc.nth(i).boundingBox();
      expect(box, `${selector} #${i} has a box`).not.toBeNull();
      expect(box?.width ?? 0, `${selector} #${i} width`).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0, `${selector} #${i} height`).toBeGreaterThanOrEqual(44);
    }
  }
  // 3 speed rows
  await expect(page.locator("#read-panel label.read-row")).toHaveCount(3);
});

test("changing a setting stops the reading", async ({ page }) => {
  await openBook(page, PAGE);
  const readBtn = page.locator("#btn-read");
  await openPanel(page);

  const startReading = async (): Promise<void> => {
    await readBtn.click();
    await expect(readBtn).toHaveClass(/speaking/);
    expect(await page.evaluate(() => speechSynthesis.speaking)).toBe(true);
  };
  const changes: { name: string; change: () => Promise<unknown> }[] = [
    { name: "voice", change: () => page.locator("#read-voice").selectOption("fake-en-gb") },
    { name: "speed", change: () => page.locator('input[name="read-speed"][value="fast"]').check() },
  ];
  for (const { name, change } of changes) {
    await startReading();
    const before = await cancelCount(page);
    await change();
    await expect.poll(() => cancelCount(page), { message: `${name} change cancels speech` }).toBeGreaterThan(before);
    await expect(readBtn, `${name} change clears speaking`).not.toHaveClass(/speaking/);
  }
});

// ---------------------------------------------------------------- online voices and the quiet fallback
const ONLINE = "fake-en-online";

test("online voice chosen: Read and the preview use it and show no note", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  expect(await savedVoiceURI(page)).toBe(ONLINE);
  const u = await readOnce(page);
  expect(u.voiceURI).toBe(ONLINE);
  expect(u.lang).toBe("en-US");
  await page.locator("#btn-voice-preview").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  expect((await spoken(page))[1]?.voiceURI).toBe(ONLINE);
  await expectNoNote(page);
});

test("online voice chosen while offline: Read uses the device default and the note shows", async ({
  page,
  context,
}) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await context.setOffline(true);
  const u = await readOnce(page);
  expect(u.voiceURI).toBeUndefined();
  expect(u.lang).toBe("en-US");
  await expect(note(page)).toBeVisible();
  await expect(note(page)).toHaveText(NOTE_TEXT);
  await expect(note(page)).toHaveAttribute("role", "status");
  await expect(note(page)).toHaveAttribute("aria-live", "polite");
  expect(await savedVoiceURI(page)).toBe(ONLINE);
  await expect(page.locator("#read-voice")).toHaveValue(ONLINE);
});

test("online voice chosen while offline: the preview falls back too", async ({ page, context }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await context.setOffline(true);
  await page.locator("#btn-voice-preview").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  expect((await spoken(page))[0]?.voiceURI).toBeUndefined();
  await expect(note(page)).toBeVisible();
  expect(await savedVoiceURI(page)).toBe(ONLINE);
});

test("online voice error: the text is spoken again with the device default, and a second error does not retry", async ({
  page,
}) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await setMode(page, "error", "network");
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  const [first, second] = await spoken(page);
  expect(first?.voiceURI).toBe(ONLINE);
  expect(second?.voiceURI).toBeUndefined();
  expect(second?.lang).toBe("en-US");
  expect(second?.text).toBe(first?.text);
  await expect(note(page)).toBeVisible();
  expect(await savedVoiceURI(page)).toBe(ONLINE);

  await fireError(page, "network");
  // Nothing more may be spoken after the second error.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  expect((await spoken(page)).length).toBe(2);
  expect(await savedVoiceURI(page)).toBe(ONLINE);
});

test("online voice error 'interrupted' or 'canceled' does not fall back; device voice errors change nothing", async ({
  page,
}) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await setMode(page, "error", "interrupted");
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await setMode(page, "error", "canceled");
  await page.locator("#btn-voice-preview").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  await page.locator("#read-voice").selectOption("fake-en-gb");
  await page.locator("#btn-voice-preview").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(3);
  await fireError(page, "synthesis-failed");
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  expect((await spoken(page)).length).toBe(3);
  await expectNoNote(page);
});

test("online voice that stays silent for 3000 ms is replaced by the device voice", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await setMode(page, "silent");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.clock.runFor(2900);
  expect((await spoken(page)).length).toBe(1);
  await expect(note(page)).toBeHidden();
  await page.clock.runFor(200);
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  const second = (await spoken(page))[1];
  expect(second?.voiceURI).toBeUndefined();
  expect(second?.lang).toBe("en-US");
  await expect(note(page)).toBeVisible();
  expect(await savedVoiceURI(page)).toBe(ONLINE);
  // The watchdog counts as the one retry: no more utterances later.
  await page.clock.runFor(10000);
  expect((await spoken(page)).length).toBe(2);
});

test("an online voice that starts in time is not replaced", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.clock.runFor(5000);
  expect((await spoken(page)).length).toBe(1);
  await expect(note(page)).toBeHidden();
});

test("the note hides 4000 ms after it was shown, and a second show restarts the timer", async ({ page, context }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await context.setOffline(true);
  await page.clock.pauseAt(Date.now() + 60_000); // stop natural ticking so the 4000 ms checks are exact

  await readOnce(page);
  await expect(note(page)).toBeVisible();
  await page.clock.runFor(3999);
  await expect(note(page)).toBeVisible();
  await page.clock.runFor(1);
  await expect(note(page)).toBeHidden();

  await readOnce(page);
  await expect(note(page)).toBeVisible();
  await page.clock.runFor(3000);
  await readOnce(page); // shows again at 3000 ms: the timer restarts
  await page.clock.runFor(3000); // 6000 ms after the first show, 3000 after the second
  await expect(note(page)).toBeVisible();
  await page.clock.runFor(1000);
  await expect(note(page)).toBeHidden();
});

test("a page turn before 3000 ms cancels the start watchdog: nothing is spoken later and no note shows", async ({
  page,
}) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await page.keyboard.press("Escape");
  await expect(page.locator("#read-panel")).toBeHidden();
  await setMode(page, "silent");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);

  const before = (await page.locator("#page-indicator").textContent()) ?? "";
  await page.keyboard.press("ArrowRight");
  await page.clock.runFor(700); // past the 600 ms page-turn timer, still before 3000 ms
  await expect(page.locator("#page-indicator")).not.toHaveText(before);
  await page.clock.runFor(5000);
  expect((await spoken(page)).length).toBe(1);
  await expect(note(page)).toBeHidden();
});

// ---------------------------------------------------------------- real-device fixes
test("an online voice is kept going: pause and resume every 10 s while it speaks, and not after it ends", async ({
  page,
}) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.clock.runFor(9_900);
  expect(await keepAliveCounts(page)).toEqual([0, 0]);
  await page.clock.runFor(200);
  expect(await keepAliveCounts(page)).toEqual([1, 1]);
  await page.clock.runFor(10_000);
  expect(await keepAliveCounts(page)).toEqual([2, 2]);
  await endSpeech(page);
  await page.clock.runFor(30_000);
  expect(await keepAliveCounts(page)).toEqual([2, 2]);
});

test("a device voice gets no keep-alive", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.clock.runFor(30_000);
  expect(await keepAliveCounts(page)).toEqual([0, 0]);
});

test("Stop works while a stalled online voice reports it is not speaking", async ({ page }) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await page.keyboard.press("Escape");
  const readBtn = page.locator("#btn-read");
  await readBtn.click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await expect(readBtn).toHaveClass(/speaking/);
  await stallSpeech(page);
  await readBtn.click();
  await expect(readBtn).not.toHaveClass(/speaking/);
  // The second click stopped the reading; it did not start it again.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  expect((await spoken(page)).length).toBe(1);
});

test("a device voice error turns the Read button off", async ({ page }) => {
  await openBook(page, PAGE);
  const readBtn = page.locator("#btn-read");
  await readBtn.click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await expect(readBtn).toHaveClass(/speaking/);
  await fireError(page, "synthesis-failed");
  await expect(readBtn).not.toHaveClass(/speaking/);
});

test("the device voice speaks 100 ms after an online voice fails, not in the same moment as cancel", async ({
  page,
}) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await setMode(page, "error", "network");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.clock.runFor(90);
  expect((await spoken(page)).length).toBe(1);
  await page.clock.runFor(20);
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  expect((await spoken(page))[1]?.voiceURI).toBeUndefined();
});

test("the note appears empty and gets its text a moment later, so screen readers announce it", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await setMode(page, "error", "network");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect(note(page)).toBeVisible();
  expect(await note(page).evaluate((n) => n.textContent)).toBe("");
  await page.clock.runFor(150);
  await expect(note(page)).toHaveText(NOTE_TEXT);
});

test("the note does not show over the open coloring sheet", async ({ page }) => {
  await page.clock.install();
  await openBook(page, PAGE);
  test.skip(await page.locator("#btn-coloring").isHidden(), "this page has no coloring page");
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await page.keyboard.press("Escape");
  await setMode(page, "silent");
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.locator("#btn-read").click();
  await expect.poll(async () => (await spoken(page)).length).toBe(1);
  await page.locator("#btn-coloring").click();
  await expect(page.locator("#coloring-sheet")).toBeVisible();
  await page.clock.runFor(3_500); // the start watchdog falls back while the sheet is open
  await expect.poll(async () => (await spoken(page)).length).toBe(2);
  await expect(note(page)).toBeHidden();
});

test("with the read-aloud panel open the note shows inside it, under Hear this voice, and closing the panel hides it", async ({
  page,
  context,
}) => {
  await openBook(page, PAGE);
  await openPanel(page);
  await page.locator("#read-voice").selectOption(ONLINE);
  await context.setOffline(true);
  await page.locator("#btn-voice-preview").click();
  const inPanel = page.locator("#read-panel .read-note");
  await expect(inPanel).toBeVisible();
  await expect(inPanel).toHaveText(NOTE_TEXT);
  expect(await inPanel.evaluate((n) => n.previousElementSibling?.id)).toBe("btn-voice-preview");
  // It does not cover the panel's title.
  const title = await page.locator("#read-panel-title").boundingBox();
  const box = await inPanel.boundingBox();
  if (!title || !box) throw new Error("no box");
  expect(box.y).toBeGreaterThanOrEqual(title.y + title.height);
  await page.keyboard.press("Escape");
  await expect(page.locator("#read-panel")).toBeHidden();
  await expect(note(page)).toBeHidden();
  // Read on the page shows it in its usual place again (the preview has finished first).
  await endSpeech(page);
  await readOnce(page);
  await expect(page.locator("body > .read-note")).toBeVisible();
});
