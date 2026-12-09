// The public sign-in page (sign-in.html), served by the wizard's dev server. It is what a signed-out visitor sees
// on a 401, so it must say what to do without any API. Nothing leaves localhost.
import { expect, test } from "@playwright/test";
import { ACCOUNT_HEADING } from "../../src/account-help";

const LOGIN = "/.auth/login/familyid?post_login_redirect_uri=/create.html";

test("the sign-in page explains the account in plain words and has no errors", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const response = await page.goto("/sign-in.html");
  expect(response?.status()).toBe(200);

  await expect(page.getByRole("heading", { level: 1, name: ACCOUNT_HEADING })).toBeVisible();
  await expect(page.getByText("any email address").first()).toBeVisible();
  await expect(page.getByText("No account? Create one").first()).toBeVisible();

  const create = page.getByRole("link", { name: "Create a free account" });
  const signIn = page.getByRole("link", { name: /I already have an account/ });
  await expect(create).toBeVisible();
  await expect(signIn).toBeVisible();
  await expect(create).toHaveAttribute("href", LOGIN);
  await expect(signIn).toHaveAttribute("href", LOGIN);

  expect(problems).toEqual([]);
});

test("the page offers a way back to the book and does not show the wizard", async ({ page }) => {
  await page.goto("/sign-in.html");
  await expect(page.getByRole("link", { name: "Read the Hanukkah book" })).toHaveAttribute("href", "/");
  await expect(page.getByRole("heading", { level: 1, name: "Make your family's book" })).toHaveCount(0);
});
