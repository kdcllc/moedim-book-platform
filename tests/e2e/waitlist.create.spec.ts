// biome-ignore-all lint/style/useNamingConvention: wire field names fixed by docs/family-book/waitlist.md
// /waitlist.html on the dev server with its local API (temp data under FAMILY_UX_ROOT). Synthetic addresses only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { WAITLIST_CHOICES, WAITLIST_QUESTIONS } from "../../src/create/api-types";

const THANKS = "Thank you. We will write when the books are ready in 2027.";

const emailFor = (tag: string): string => `${tag}-${test.info().project.name}-${Date.now()}@example.com`;

const stored = (email: string): Record<string, unknown> => {
  const hash = createHash("sha256").update(email).digest("hex");
  const file = join(process.env.FAMILY_UX_ROOT ?? "", "family-test", ".waitlist", `w-${hash}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
};

const join_ = (page: Page) => page.getByRole("button", { name: "Join the waiting list" });
const question = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

async function toQuestions(page: Page, email: string): Promise<void> {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("I am 18 or older").check();
  await join_(page).click();
  await expect(page.getByRole("heading", { name: "A few questions" })).toBeFocused();
}

/** Ticks the first choice of every question, or `over[field]`. */
async function answerAll(page: Page, over: Partial<Record<string, string>> = {}): Promise<void> {
  for (const [field, choices] of Object.entries(WAITLIST_CHOICES)) {
    const name = WAITLIST_QUESTIONS[field as keyof typeof WAITLIST_CHOICES];
    await question(page, name)
      .getByLabel(over[field] ?? (choices[0] as string), { exact: true })
      .check();
  }
}

test("counts one visit per browser session, with the list and variant", async ({ page }) => {
  const visits: unknown[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/waitlist/visit") visits.push(r.postDataJSON());
  });
  await page.goto("/waitlist.html?v=b");
  await expect(join_(page)).toBeVisible();
  await expect.poll(() => visits.length).toBe(1);
  await page.reload();
  await expect(join_(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(visits).toEqual([{ list: "family-books-2027", variant: "b" }]);
});

test("email, then the questions, then thank-you; the answers are stored", async ({ page }) => {
  const email = emailFor("full");
  await page.goto("/waitlist.html");
  await toQuestions(page, email);
  await expect(page.getByRole("status")).toHaveText("You are on the list.");
  expect(stored(email)).toMatchObject({ email, stage: "email", variant: "a" });
  await answerAll(page);
  await page.getByRole("button", { name: "Send my answers" }).click();
  await expect(page.getByText(THANKS)).toBeFocused();
  expect(stored(email)).toMatchObject({
    stage: "complete",
    situation: WAITLIST_CHOICES.situation[0],
    ages: [WAITLIST_CHOICES.ages[0]],
  });
});

test("Skip the questions says thank-you and keeps the sign-up at the email stage", async ({ page }) => {
  const email = emailFor("skip");
  await page.goto("/waitlist.html");
  await toQuestions(page, email);
  await page.getByRole("button", { name: "Skip the questions" }).click();
  await expect(page.getByText(THANKS)).toBeFocused();
  await expect(page.getByRole("button", { name: "Send my answers" })).toHaveCount(0);
  expect(stored(email)).toMatchObject({ stage: "email" });
});

test("Other shows its text box and hides it again; the words are sent", async ({ page }) => {
  const email = emailFor("other");
  await page.goto("/waitlist.html");
  await toQuestions(page, email);
  const set = question(page, WAITLIST_QUESTIONS.situation);
  const box = set.getByRole("textbox");
  await expect(box).toBeHidden();
  await set.getByLabel("Other", { exact: true }).check();
  await expect(box).toBeVisible();
  await set.getByLabel("Parent", { exact: true }).check();
  await expect(box).toBeHidden();
  await set.getByLabel("Other", { exact: true }).check();
  await box.fill("An aunt");
  await answerAll(page, { situation: "Other" });
  await page.getByRole("button", { name: "Send my answers" }).click();
  await expect(page.getByText(THANKS)).toBeVisible();
  expect(stored(email)).toMatchObject({ situation: "Other", situation_other: "An aunt" });
});

test("field errors show beside their fields and take focus", async ({ page }) => {
  await page.goto("/waitlist.html");
  const email = page.getByLabel("Email", { exact: true });
  await join_(page).click();
  await expect(page.getByText("Enter your email address.")).toBeVisible();
  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await email.fill("name@example");
  await join_(page).click();
  await expect(page.getByText("Enter an email address like name@example.com.")).toBeVisible();
  await email.fill(emailFor("errors"));
  await join_(page).click();
  await expect(page.getByText("Confirm that you are 18 or older.")).toBeVisible();
  await expect(page.getByLabel("I am 18 or older")).toBeFocused();
  await page.getByLabel("I am 18 or older").check();
  await join_(page).click();

  await page.getByRole("button", { name: "Send my answers" }).click();
  await expect(page.getByText("Choose one.")).toHaveCount(5);
  await expect(page.getByText("Choose at least one.")).toHaveCount(3);
  await expect(question(page, WAITLIST_QUESTIONS.situation).getByRole("radio").first()).toBeFocused();
});

for (const [status, message] of [
  [429, "Too many tries from this connection. Please try again in an hour."],
  [500, "Something went wrong. Please try again."],
] as const) {
  test(`a ${status} from the sign-up shows its message and keeps the form`, async ({ page }) => {
    await page.route("**/api/waitlist", (route) => route.fulfill({ status, json: { error: "internal detail" } }));
    await page.goto("/waitlist.html");
    await page.getByLabel("Email", { exact: true }).fill("name@example.com");
    await page.getByLabel("I am 18 or older").check();
    await join_(page).click();
    await expect(page.getByRole("alert")).toHaveText(message);
    await expect(join_(page)).toBeEnabled();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue("name@example.com");
  });
}

test("the honeypot is off screen and never takes focus", async ({ page }) => {
  await page.goto("/waitlist.html");
  const trap = page.locator('input[name="website"]');
  await expect(trap).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("textbox", { name: "Website" })).toHaveCount(0);
  const box = await trap.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box === null || box.x + box.width <= 0 || box.x >= width || box.y + box.height <= 0).toBe(true);
  await page.getByLabel("Email", { exact: true }).focus();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    await expect(trap).not.toBeFocused();
  }
});

test("has the privacy section and the theme control", async ({ page }) => {
  await page.goto("/waitlist.html");
  await expect(page.getByRole("heading", { name: "Your privacy" })).toBeVisible();
  await expect(page.getByText("We keep only your email address and your answers.")).toBeVisible();
  await expect(page.getByText("To leave the list,")).toBeVisible();
  // The dev server sets no VITE_CONTACT_EMAIL: the page must not promise emails the site never sends.
  await expect(
    page.getByText(
      "To leave the list, ask the person who shared this page with you to tell us, and we will remove your email.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByText(/reply to any\s+email/i)).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();
});

test("does not scroll sideways at 320 px, on either step", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.goto("/waitlist.html");
  await expect(join_(page)).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await toQuestions(page, emailFor("narrow"));
  await question(page, WAITLIST_QUESTIONS.situation).getByLabel("Other", { exact: true }).check();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);

for (const theme of ["light", "dark"] as const) {
  test(`axe finds nothing serious in ${theme}, on either step`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/waitlist.html");
    await expect(join_(page)).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await toQuestions(page, emailFor(`axe-${theme}`));
    expect(await serious(page)).toEqual([]);
  });
}
