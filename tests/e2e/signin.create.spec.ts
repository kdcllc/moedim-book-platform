// The site's own sign-in page (sign-in.html), served by the wizard's dev server: step 1 asks for an email
// (/api/auth/start), step 2 for the emailed code (/api/auth/verify), then it goes back to ?next. Both API calls are
// answered by page.route here; nothing leaves localhost. Synthetic people only.
import { expect, type Page, type Route, test } from "@playwright/test";
import { ACCOUNT_HEADING } from "../../src/account-help";

const EMAIL = "dana@example.com";
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

interface Calls {
  start: unknown[];
  verify: unknown[];
}

/** Answers /api/auth/start and /api/auth/verify with the given statuses and records what was sent. */
async function mockAuth(page: Page, opts: { start?: number; verify?: number } = {}): Promise<Calls> {
  const calls: Calls = { start: [], verify: [] };
  await page.route("**/api/auth/start", async (route) => {
    calls.start.push(route.request().postDataJSON());
    const status = opts.start ?? 202;
    return json(route, status, status === 202 ? { ok: true } : { error: "x" });
  });
  await page.route("**/api/auth/verify", async (route) => {
    calls.verify.push(route.request().postDataJSON());
    const status = opts.verify ?? 200;
    return json(route, status, status === 200 ? { email: EMAIL } : { error: "x" });
  });
  return calls;
}

async function sendEmail(page: Page, email = EMAIL): Promise<void> {
  await page.getByLabel("Your email address").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
}

test("the sign-in page explains the account in plain words and has no errors", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const response = await page.goto("/sign-in.html");
  expect(response?.status()).toBe(200);

  await expect(page.getByRole("heading", { level: 1, name: ACCOUNT_HEADING })).toBeVisible();
  await expect(page.getByText("any email address").first()).toBeVisible();
  await expect(page.getByText("No account? Create one")).toHaveCount(0);
  const email = page.getByLabel("Your email address");
  await expect(email).toBeVisible();
  await expect(email).toHaveAttribute("type", "email");
  await expect(email).toHaveAttribute("autocomplete", "email");
  await expect(page.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(page.getByLabel("The 6-digit code")).toBeHidden();

  expect(problems).toEqual([]);
});

test("the honeypot is not visible and not reachable with the keyboard", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto("/sign-in.html");
  const honeypot = page.locator("#signin-website");
  await expect(honeypot).toBeHidden();
  await expect(honeypot).toHaveAttribute("tabindex", "-1");
  await page.getByLabel("Your email address").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Email me a code" })).toBeFocused();
  await sendEmail(page);
  await expect(page.getByText(`We sent a 6-digit code to ${EMAIL}.`)).toBeVisible();
  expect(calls.start).toEqual([{ email: EMAIL, website: "" }]);
});

test("the two steps sign in and go back to the page in ?next", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto(`/sign-in.html?next=${encodeURIComponent("/create.html#/start")}`);
  await sendEmail(page);
  await expect(page.getByText(`We sent a 6-digit code to ${EMAIL}.`)).toBeVisible();
  const code = page.getByLabel("The 6-digit code");
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(page.getByLabel("Your email address")).toBeHidden();
  await expect(page.getByRole("button", { name: "Send a new code" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use another email" })).toBeVisible();

  await code.fill("123456");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/create\.html#\/start$/);
  expect(calls.verify).toEqual([{ email: EMAIL, code: "123456" }]);
});

test("a next that leaves the site goes to the wizard instead", async ({ page }) => {
  await mockAuth(page);
  await page.goto(`/sign-in.html?next=${encodeURIComponent("//evil.example/x")}`);
  await sendEmail(page);
  await page.getByLabel("The 6-digit code").fill("123456");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/create\.html/);
});

test("a 400 on the code says it is wrong, in an alert that takes focus", async ({ page }) => {
  await mockAuth(page, { verify: 400 });
  await page.goto("/sign-in.html");
  await sendEmail(page);
  await page.getByLabel("The 6-digit code").fill("000000");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "That code is wrong or has expired. Check the 6 digits in the email, or send a new code.",
  );
  await expect(alert).toBeFocused();
  await expect(page).toHaveURL(/\/sign-in\.html/);
});

test("a 429 says to wait, and the code step is not shown", async ({ page }) => {
  await mockAuth(page, { start: 429 });
  await page.goto("/sign-in.html");
  await sendEmail(page);
  await expect(page.getByRole("alert")).toHaveText(
    "Too many tries for now. Please wait a few minutes, then try again.",
  );
  await expect(page.getByLabel("The 6-digit code")).toBeHidden();
});

test("Send a new code asks again, and Use another email goes back to step 1", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto("/sign-in.html");
  await sendEmail(page);
  await page.getByRole("button", { name: "Send a new code" }).click();
  await expect(page.getByText(`We sent a new 6-digit code to ${EMAIL}. Use the newest one.`)).toBeVisible();
  expect(calls.start).toHaveLength(2);
  await page.getByRole("button", { name: "Use another email" }).click();
  await expect(page.getByLabel("Your email address")).toBeFocused();
  await expect(page.getByLabel("The 6-digit code")).toBeHidden();
});

test("the page offers a way back to the book and does not show the wizard", async ({ page }) => {
  await page.goto("/sign-in.html");
  // waitlist goal: "/" is the dev-site home; the Hanukkah link opens the reader directly
  await expect(page.getByRole("link", { name: "Read the Hanukkah book" })).toHaveAttribute("href", "/?book=hanukkah");
  await expect(page.getByRole("heading", { level: 1, name: "Make your family's book" })).toHaveCount(0);
});
