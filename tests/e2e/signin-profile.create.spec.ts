// "About you" on sign-in.html: asked after the first sign-in, and again with ?about=1. Every /api/auth call is answered
// here; nothing leaves localhost. Synthetic people only.
import { expect, type Page, type Route, test } from "@playwright/test";

const EMAIL = "ada@example.test";
const NEXT = `/sign-in.html?next=${encodeURIComponent("/create.html#/start")}`;
const PROFILE = { name: "Ada", heardFrom: "friend", place: "Haifa", updatesOptIn: true, updatedAt: "2026-12-01" };
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

interface Mock {
  puts: unknown[];
  /** The answers of PUT /api/auth/profile, in order; 200 once used up. */
  answers: Array<{ status: number; body: unknown }>;
}

async function mockAuth(page: Page, me: { profile: typeof PROFILE | null } | null): Promise<Mock> {
  const mock: Mock = { puts: [], answers: [] };
  await page.route("**/api/auth/start", (route) => json(route, 202, { ok: true }));
  await page.route("**/api/auth/verify", (route) => json(route, 200, { email: EMAIL }));
  await page.route("**/api/auth/me", (route) =>
    me
      ? json(route, 200, { email: EMAIL, profile: me.profile, needsProfile: !me.profile?.name })
      : json(route, 401, { error: "sign in first" }),
  );
  await page.route("**/api/auth/profile", (route) => {
    expect(route.request().method()).toBe("PUT");
    mock.puts.push(route.request().postDataJSON());
    const a = mock.answers.shift() ?? { status: 200, body: PROFILE };
    return json(route, a.status, a.body);
  });
  return mock;
}

async function signIn(page: Page): Promise<void> {
  await page.getByLabel("Your email address").fill(EMAIL);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("The 6-digit code").fill("123456");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const NAME = "Name";
const HEARD = "How did you hear about us?";
const PLACE = "Congregation or city (optional)";
const OPT_IN = "Email me about new books";

test("a new person fills About you, which is saved with PUT before going to ?next", async ({ page }) => {
  const mock = await mockAuth(page, { profile: null });
  await page.goto(NEXT);
  await signIn(page);
  await expect(heading(page, "About you")).toBeFocused();
  await expect(page.getByLabel("The 6-digit code")).toBeHidden();
  await page.getByLabel(NAME, { exact: true }).fill("  Ada  ");
  await page.getByLabel(HEARD).selectOption("search");
  await page.getByLabel(PLACE).fill(" Haifa ");
  await page.getByLabel(OPT_IN).check();
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/create\.html#\/start$/);
  expect(mock.puts).toEqual([{ name: "Ada", heardFrom: "search", place: "Haifa", updatesOptIn: true }]);
});

test("the optional fields are sent as null and false when left alone", async ({ page }) => {
  const mock = await mockAuth(page, { profile: null });
  await page.goto(NEXT);
  await signIn(page);
  await page.getByLabel(NAME, { exact: true }).fill("Ada");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/create\.html#\/start$/);
  expect(mock.puts).toEqual([{ name: "Ada", heardFrom: null, place: null, updatesOptIn: false }]);
});

test("an empty name is refused on the page; a 400 shows the server's message and a 500 a retry line", async ({
  page,
}) => {
  const mock = await mockAuth(page, { profile: null });
  mock.answers = [
    { status: 400, body: { error: "enter your name (at most 80 characters)" } },
    { status: 500, body: { error: "boom" } },
  ];
  await page.goto(NEXT);
  await signIn(page);
  const save = page.getByRole("button", { name: "Save and continue" });
  await save.click();
  await expect(page.getByText("Please enter your name.")).toBeVisible();
  await expect(page.getByLabel(NAME, { exact: true })).toBeFocused();
  expect(mock.puts).toEqual([]);

  await page.getByLabel(NAME, { exact: true }).fill("Ada");
  await save.click();
  await expect(page.locator("#signin-error")).toHaveText("enter your name (at most 80 characters)");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator("#signin-error")).toHaveText(
    "We could not save that just now. Please try again in a moment.",
  );
  await save.click();
  await expect(page).toHaveURL(/\/create\.html#\/start$/);
  expect(mock.puts).toHaveLength(3);
});

test("a person with a name goes straight to ?next", async ({ page }) => {
  const mock = await mockAuth(page, { profile: PROFILE });
  await page.goto(NEXT);
  await signIn(page);
  await expect(page).toHaveURL(/\/create\.html#\/start$/);
  expect(mock.puts).toEqual([]);
});

test("?about=1 opens the form prefilled for a signed-in person, and Save goes to ?next", async ({ page }) => {
  const mock = await mockAuth(page, { profile: PROFILE });
  await page.goto("/sign-in.html?about=1&next=/create.html");
  await expect(heading(page, "Your details")).toBeVisible();
  await expect(page.getByLabel("Your email address")).toBeHidden();
  await expect(page.getByLabel(NAME, { exact: true })).toHaveValue("Ada");
  await expect(page.getByLabel(HEARD)).toHaveValue("friend");
  await expect(page.getByLabel(PLACE)).toHaveValue("Haifa");
  await expect(page.getByLabel(OPT_IN)).toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/create\.html/);
  expect(mock.puts).toEqual([{ name: "Ada", heardFrom: "friend", place: "Haifa", updatesOptIn: true }]);
});

test("?about=1 signed out asks for the email first", async ({ page }) => {
  await mockAuth(page, null);
  await page.goto("/sign-in.html?about=1&next=/create.html");
  await expect(page.getByLabel("Your email address")).toBeVisible();
  await expect(page.getByLabel(NAME, { exact: true })).toHaveCount(0);
});
