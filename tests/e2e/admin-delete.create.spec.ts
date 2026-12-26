// Deleting an order or a person in the admin app, and the profile fields of People. Every /api call is answered by
// admin-mock.ts; nothing leaves localhost. Synthetic people only.
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

const person = (userId: string, email: string | null, over: Record<string, unknown> = {}) => ({
  userId,
  email,
  firstSeen: "2026-11-01T09:00:00.000Z",
  lastSeen: "2026-12-01T09:00:00.000Z",
  books: 2,
  spentUsd: 4,
  capUsd: 20,
  capOverrideUsd: null,
  admin: false,
  owner: false,
  name: null,
  heardFrom: null,
  place: null,
  updatesOptIn: false,
  ...over,
});

const PEOPLE = [
  person("u-ada", "Ada@example.test", { name: "Ada", heardFrom: "congregation", place: "Haifa", updatesOptIn: true }),
  person("u-bo", "bo@example.test"),
  person("u-boss", "boss@example.test", { admin: true }),
  person("u-owner", "owner@example.test", { owner: true, admin: true }),
  person("u-silent", null),
];

const order = (orderId: string, over: Record<string, unknown> = {}) => ({
  orderId,
  ownerId: "u-ada",
  ownerEmail: "ada@example.test",
  baseBook: "hanukkah",
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  step: "family",
  runState: "idle",
  runStatus: null,
  spentUsd: 3,
  capUsd: 20,
  pdfUrl: null,
  readerUrl: null,
  deleted: false,
  ...over,
});

const ORDERS = [
  order("ord-new"),
  order("ord-done", { runState: "done", step: "delivery" }),
  order("ord-pdf", { runState: "stopped", pdfUrl: "/api/orders/ord-pdf/pdf" }),
  order("ord-busy", { runState: "running", step: "progress" }),
  order("ord-gone", { deleted: true }),
];

const open = async (page: Page, hash: string) => {
  const m = await mockAdmin(page, { people: [...PEOPLE], orders: [...ORDERS] });
  await page.goto(`/admin.html${hash}`);
  return m;
};

const dialog = (page: Page) => page.getByRole("dialog");
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Delete", exact: true });
const orderRow = (page: Page, id: string) => page.locator(".orders-result tbody tr").filter({ hasText: id });
const deleteOrder = (page: Page, id: string) => page.getByRole("button", { name: `Delete order ${id}` });

test.describe("delete an order", () => {
  test("an unfinished order needs one confirmation, and Cancel deletes nothing", async ({ page }) => {
    const m = await open(page, "#orders");
    await deleteOrder(page, "ord-new").click();
    await expect(dialog(page)).toContainText("Delete this unfinished order?");
    await expect(dialog(page).getByRole("textbox")).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(m.writes()).toEqual([]);

    await deleteOrder(page, "ord-new").click();
    const answered = page.waitForResponse((r) => r.request().method() === "DELETE");
    await confirm(page).click();
    expect((await answered).status()).toBe(204);
    await expect(orderRow(page, "ord-new")).toHaveCount(0);
    await expect(orderRow(page, "ord-done")).toHaveCount(1);
    await expect(page.getByText("Order deleted.")).toBeVisible();
    expect(m.writes()).toEqual([{ method: "DELETE", path: "orders/ord-new" }]);
  });

  for (const id of ["ord-done", "ord-pdf"]) {
    test(`the finished order ${id} is deleted only after its id is typed`, async ({ page }) => {
      const m = await open(page, "#orders");
      await deleteOrder(page, id).click();
      await expect(dialog(page)).toContainText("Delete this finished book?");
      const typed = dialog(page).getByLabel(`Type the order id (${id}) to confirm`);
      await expect(confirm(page)).toBeDisabled();
      await typed.fill("ord-new");
      await expect(confirm(page)).toBeDisabled();
      await typed.press("Enter");
      expect(m.writes()).toEqual([]);
      await typed.fill(id);
      await confirm(page).click();
      await expect(orderRow(page, id)).toHaveCount(0);
      expect(m.writes()).toEqual([{ method: "DELETE", path: `orders/${id}` }]);
    });
  }

  test("a running order cannot be deleted and says why; a deleted one has no button", async ({ page }) => {
    await open(page, "#orders");
    await expect(deleteOrder(page, "ord-busy")).toBeDisabled();
    await expect(orderRow(page, "ord-busy")).toContainText("Not while it is running.");
    await expect(orderRow(page, "ord-gone")).toHaveCount(1);
    await expect(deleteOrder(page, "ord-gone")).toHaveCount(0);
  });

  test("a 409 is shown in the dialog and the order stays", async ({ page }) => {
    const m = await open(page, "#orders");
    m.data.deleteRefuse = "a run is in progress; wait for it to finish";
    await deleteOrder(page, "ord-new").click();
    await confirm(page).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("This book is being made. Try again when it finishes.");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(orderRow(page, "ord-new")).toHaveCount(1);
  });

  test("deleting from the order's own page goes back to the list without it", async ({ page }) => {
    const m = await open(page, "#orders/ord-new");
    await deleteOrder(page, "ord-new").click();
    await confirm(page).click();
    await expect(page).toHaveURL(/#orders$/);
    await expect(orderRow(page, "ord-done")).toHaveCount(1);
    await expect(orderRow(page, "ord-new")).toHaveCount(0);
    expect(m.writes()).toEqual([{ method: "DELETE", path: "orders/ord-new" }]);
  });
});

test.describe("delete a person", () => {
  const erase = (page: Page) => page.getByRole("button", { name: "Delete person" });

  test("needs the person's email typed, sends it as JSON and returns to People", async ({ page }) => {
    const m = await open(page, "#people/u-ada");
    await erase(page).click();
    await expect(dialog(page).getByRole("heading", { level: 3 })).toHaveText("Delete Ada@example.test");
    const typed = dialog(page).getByLabel("Type Ada@example.test to confirm");
    await expect(confirm(page)).toBeDisabled();
    await typed.fill("bo@example.test");
    await expect(confirm(page)).toBeDisabled();
    await typed.fill("ada@EXAMPLE.test");
    const sent = page.waitForRequest((r) => r.method() === "DELETE");
    await confirm(page).click();
    expect((await sent).headers()["content-type"]).toContain("application/json");
    expect((await (await sent).response())?.status()).toBe(200);
    await expect(page).toHaveURL(/#people$/);
    await expect(page.getByText("Person deleted.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Open bo@example.test" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Ada@example.test" })).toHaveCount(0);
    expect(m.writes()).toEqual([{ method: "DELETE", path: "people/u-ada" }]);
    expect(m.data.personDeletes).toEqual([{ confirmEmail: "ada@EXAMPLE.test" }]);
  });

  test("a 409 says a book is being made and the person stays", async ({ page }) => {
    const m = await open(page, "#people/u-bo");
    m.data.deleteRefuse = "a run is in progress";
    await erase(page).click();
    await dialog(page).getByLabel("Type bo@example.test to confirm").fill("bo@example.test");
    await confirm(page).click();
    await expect(dialog(page).getByRole("alert")).toHaveText(
      "This person has a book being made. Try again when it finishes.",
    );
    await expect(page).toHaveURL(/#people\/u-bo$/);
  });

  test("there is no delete for the owner or an admin; an account without an email says why", async ({ page }) => {
    await open(page, "#people/u-bo");
    await expect(erase(page)).toBeVisible();
    for (const id of ["u-owner", "u-boss"]) {
      await page.goto(`/admin.html#people/${id}`);
      await expect(page.getByRole("heading", { level: 3, name: "Profile" })).toBeVisible();
      await expect(page.locator(".pp-head")).toContainText(id === "u-owner" ? "owner@" : "boss@");
      await expect(erase(page)).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Erase account" })).toHaveCount(0);
    }
    await page.goto("/admin.html#people/u-silent");
    await expect(page.getByRole("heading", { name: "Erase account" })).toBeVisible();
    await expect(page.getByText("This account has no email to confirm with")).toBeVisible();
    await expect(erase(page)).toHaveCount(0);
  });

  test("there is no delete for oneself", async ({ page }) => {
    const m = await mockAdmin(page, { people: [person("u-owner", "me@example.test")] });
    await page.goto("/admin.html#people/u-owner");
    await expect(page.getByRole("heading", { level: 3, name: "Profile" })).toBeVisible();
    await expect(erase(page)).toHaveCount(0);
    expect(m.count("GET", "me")).toBeGreaterThan(0);
  });
});

test.describe("profile fields", () => {
  const profile = async (page: Page) => {
    const card = page.locator("section.pp-card").filter({ has: page.getByRole("heading", { name: "Profile" }) });
    await expect(card).toBeVisible();
    return card.locator("dl > div").allInnerTexts();
  };
  const flat = (rows: string[]) => rows.map((r) => r.replace(/\s+/g, " ").trim());

  test("the People table has a Name column with a dash when there is none", async ({ page }) => {
    await open(page, "#people");
    await expect(page.locator(".pp-table thead th").nth(1)).toHaveText("Name");
    const name = (email: string) => page.locator(".pp-table tbody tr").filter({ hasText: email }).locator("td").nth(1);
    await expect(name("Ada@example.test")).toHaveText("Ada");
    await expect(name("bo@example.test")).toHaveText("—");
  });

  test("the Person view shows the four values, or dashes and No", async ({ page }) => {
    await open(page, "#people/u-ada");
    expect(flat(await profile(page))).toEqual([
      "Name Ada",
      "How they heard My congregation",
      "Congregation or city Haifa",
      "Email updates Yes",
    ]);
    await page.goto("/admin.html#people/u-bo");
    await expect(page.locator(".pp-head")).toContainText("bo@example.test");
    expect(flat(await profile(page))).toEqual([
      "Name —",
      "How they heard —",
      "Congregation or city —",
      "Email updates No",
    ]);
  });
});
