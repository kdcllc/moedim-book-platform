// The admin portal (/admin.html) against the Vite dev server (see playwright.config.ts, the create projects). The
// hosted admin API does not exist there, so every /api/admin/** and /api/auth/me request is answered by this file with
// page.route; nothing leaves localhost. Synthetic people only.
import { expect, type Page, type Route, test } from "@playwright/test";
import type {
  AdminAdmins,
  AdminBook,
  AdminCost,
  AdminPerson,
  AdminSettings,
  AdminSupportEntry,
  AdminSupportThreadView,
} from "../../src/create/api-types";

interface Call {
  method: string;
  path: string;
  body: any;
}
interface Mock {
  meStatus: number;
  people: AdminPerson[];
  books: Record<string, AdminBook[]>;
  costs: Record<string, AdminCost[]>;
  settings: AdminSettings;
  admins: AdminAdmins;
  failPeople?: number;
  /** The support threads the mocked inbox serves (empty when omitted). */
  support?: AdminSupportThreadView[];
  /** False makes the signed-in admin a non-owner (GET /me and the owner-only routes); omitted = the owner. */
  owner?: boolean;
  calls: Call[];
}

const person = (over: Partial<AdminPerson> & { userId: string }): AdminPerson => ({
  email: null,
  firstSeen: "2026-11-01T10:00:00.000Z",
  lastSeen: "2026-12-01T10:00:00.000Z",
  books: 0,
  spentUsd: 0,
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

const book = (over: Partial<AdminBook> & { orderId: string }): AdminBook => ({
  createdAt: "2026-12-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:30:00.000Z",
  step: "delivery",
  runState: "done",
  runStatus: "done",
  spentUsd: 0,
  capUsd: 20,
  pdfUrl: null,
  readerUrl: null,
  deleted: false,
  ...over,
});

function freshMock(): Mock {
  return {
    meStatus: 200,
    people: [
      person({
        userId: "u-owner",
        email: "owner@example.com",
        owner: true,
        admin: true,
        lastSeen: "2026-12-02T08:00:00.000Z",
      }),
      person({ userId: "u-dana", email: "dana@example.com", books: 2, spentUsd: 1.75, capUsd: 40, capOverrideUsd: 40 }),
      person({
        userId: "u-noa",
        email: "noa@example.com",
        books: 1,
        spentUsd: 0.5,
        admin: true,
        lastSeen: "2026-11-20T10:00:00.000Z",
      }),
    ],
    books: {
      "u-dana": [
        book({
          orderId: "fam-aaaaaaaa",
          spentUsd: 1.25,
          pdfUrl: "/api/orders/fam-aaaaaaaa/pdf",
          readerUrl: "/?order=fam-aaaaaaaa",
        }),
        book({ orderId: "fam-bbbbbbbb", spentUsd: 0.5, capUsd: 7, step: "summary", runState: "idle", runStatus: null }),
        book({ orderId: "fam-cccccccc", runState: "stopped", runStatus: "stopped: spend cap" }),
        book({
          orderId: "fam-gone0000",
          createdAt: "",
          updatedAt: "",
          step: "",
          runState: "deleted",
          runStatus: null,
          spentUsd: 0,
          capUsd: 0,
          deleted: true,
        }),
      ],
      "u-noa": [],
      "u-owner": [],
    },
    costs: {
      "fam-aaaaaaaa": [
        {
          at: "2026-12-01T09:01:00.000Z",
          kind: "claude",
          model: "claude-test",
          inputTokens: 1200,
          outputTokens: 300,
          latencyMs: 900,
          outcome: "ok",
          usd: 0.1,
        },
        {
          at: "2026-12-01T09:02:00.000Z",
          kind: "image",
          model: null,
          images: 2,
          latencyMs: null,
          outcome: "refused",
          usd: 0.2,
        },
      ],
      "fam-bbbbbbbb": [],
    },
    settings: { userCapUsd: 20, orderCapUsd: 20, updatedAt: null, source: "defaults" },
    admins: { owner: "owner@example.com", admins: ["noa@example.com"] },
    calls: [],
  };
}

const summaryOf = ({ entries, readerUrl: _r, pdfUrl: _p, ...rest }: AdminSupportThreadView) => ({
  ...rest,
  messageCount: entries.filter((e) => e.kind !== "note").length,
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockAdmin(page: Page, m: Mock): Promise<void> {
  await page.route("**/api/auth/me", (route) => json(route, 200, { email: "owner@example.com" }));
  await page.route("**/api/admin/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname.replace(/^\/api\/admin\//, "");
    const body = method === "PUT" || (method === "POST" && req.postData()) ? req.postDataJSON() : null;
    m.calls.push({ method, path, body });
    if (path === "me") {
      if (m.meStatus !== 200)
        return json(route, m.meStatus, { error: m.meStatus === 401 ? "sign in first" : "not found" });
      return json(route, 200, { email: "owner@example.com", userId: "u-owner", owner: m.owner ?? true });
    }
    if (path === "people" && method === "GET") {
      if (m.failPeople) return json(route, m.failPeople, { error: "something went wrong" });
      return json(route, 200, m.people);
    }
    let hit: RegExpExecArray | null;
    if ((hit = /^people\/([^/]+)\/cap$/.exec(path)) && method === "PUT") {
      const p = m.people.find((x) => x.userId === decodeURIComponent(hit![1]!));
      if (!p) return json(route, 404, { error: "unknown person" });
      const cap = body?.capUsd;
      if (cap !== null && !(typeof cap === "number" && cap > 0 && cap <= 500))
        return json(route, 400, { error: "capUsd must be a number above 0 and at most 500, or null to clear it" });
      p.capOverrideUsd = cap;
      p.capUsd = cap ?? m.settings.userCapUsd;
      return json(route, 200, p);
    }
    if ((hit = /^people\/([^/]+)\/email$/.exec(path)) && method === "PUT") {
      if (m.owner === false) return json(route, 403, { error: "only the owner can link a sign-in email" });
      const p = m.people.find((x) => x.userId === decodeURIComponent(hit![1]!));
      if (!p) return json(route, 404, { error: "unknown person" });
      if ((p.email ?? "").includes("@")) return json(route, 409, { error: "this person already has a sign-in email" });
      p.email = String(body?.email ?? "")
        .trim()
        .toLowerCase();
      return json(route, 200, p);
    }
    if ((hit = /^people\/([^/]+)\/books$/.exec(path)) && method === "GET")
      return json(route, 200, m.books[decodeURIComponent(hit[1]!)] ?? []);
    if ((hit = /^books\/([^/]+)\/costs$/.exec(path)) && method === "GET")
      return json(route, 200, m.costs[decodeURIComponent(hit[1]!)] ?? []);
    if (path === "support" && method === "GET") {
      const status = new URL(req.url()).searchParams.get("status") ?? "open";
      const list = (m.support ?? []).filter((t) => status === "all" || t.status === status).map(summaryOf);
      return json(
        route,
        200,
        list.sort(
          (a, b) => Number(b.status === "open") - Number(a.status === "open") || b.updatedAt.localeCompare(a.updatedAt),
        ),
      );
    }
    if ((hit = /^support\/([^/]+)(?:\/(messages|notes))?$/.exec(path))) {
      const t = (m.support ?? []).find((x) => x.id === decodeURIComponent(hit![1]!));
      if (!t) return json(route, 404, { error: "not found" });
      const kind = hit[2];
      if (!kind && method === "GET") {
        t.unread = false;
        return json(route, 200, t);
      }
      if (kind && method === "POST") {
        t.entries.push({
          id: `x${t.entries.length + 1}`,
          at: "2026-12-02T10:00:00.000Z",
          kind: kind === "notes" ? "note" : "reply",
          author: "owner@example.com",
          body: body.body,
        });
        if (kind === "messages") t.updatedAt = "2026-12-02T10:00:00.000Z";
        return json(route, 201, t);
      }
      if (!kind && method === "PUT") {
        if (body.status !== undefined) t.status = body.status;
        if (body.assignee !== undefined) t.assignee = body.assignee;
        return json(route, 200, t);
      }
    }
    if (path === "settings" && method === "GET") return json(route, 200, m.settings);
    if (path === "settings" && method === "PUT") {
      m.settings = {
        userCapUsd: body.userCapUsd,
        orderCapUsd: body.orderCapUsd,
        updatedAt: "2026-12-02T09:00:00.000Z",
        source: "database",
      };
      return json(route, 200, m.settings);
    }
    if (path === "admins" && method === "GET") return json(route, 200, m.admins);
    if (path === "admins" && method === "PUT") {
      m.admins = { owner: m.admins.owner, admins: body.admins };
      for (const p of m.people)
        p.admin = p.owner || body.admins.includes(p.userId) || body.admins.includes((p.email ?? "").toLowerCase());
      return json(route, 200, m.admins);
    }
    return json(route, 404, { error: "not found" });
  });
}

async function open(page: Page, m: Mock = freshMock(), hash = "#people"): Promise<Mock> {
  await mockAdmin(page, m);
  await page.goto(`/admin.html${hash}`);
  await expect(page.getByRole("heading", { level: 1, name: "Admin: family book preview" })).toBeVisible();
  return m;
}

/** Moves to another view of the sidebar app. */
const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
const peopleTable = (page: Page) => page.getByRole("region", { name: "People and their spending" });
const row = (scope: ReturnType<Page["getByRole"]>, text: string | RegExp) => scope.getByRole("row", { name: text });
/** The result message of an action, shown next to its form (one live region per section). */
const msg = (page: Page, text: string) => page.locator(".adm-msg", { hasText: text });
const puts = (m: Mock, path: string) => m.calls.filter((c) => c.method === "PUT" && c.path === path);

/** Neither the page nor the viewport scrolls sideways; wide tables scroll inside their own box. */
async function noSideScroll(page: Page, where: string): Promise<void> {
  const over = await page.evaluate(() => {
    const d = document.documentElement;
    return d.scrollWidth - d.clientWidth;
  });
  expect(over, `page overflows sideways on ${where}`).toBeLessThanOrEqual(0);
}

test.describe("who sees the portal", () => {
  test("a signed-in person who is not an admin sees the not-for-you message and no data", async ({ page }) => {
    const m = freshMock();
    m.meStatus = 404;
    await open(page, m);
    await expect(page.getByText("This page is for the site's admins.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to the book maker" })).toHaveAttribute("href", "/create.html");
    await expect(page.getByRole("heading", { name: "People" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Settings" })).toHaveCount(0);
    expect(m.calls.map((c) => c.path)).toEqual(["me"]); // nothing else was asked for
    await noSideScroll(page, "not-admin");
  });

  test("nobody signed in sees a sign-in link that comes back to /admin.html", async ({ page }) => {
    const m = freshMock();
    m.meStatus = 401;
    await open(page, m, "");
    await expect(page.getByRole("heading", { name: "Please sign in" })).toBeVisible();
    const href = (await page.getByRole("link", { name: "Sign in" }).getAttribute("href"))!;
    expect(href.startsWith("/sign-in.html?next=")).toBe(true);
    expect(new URL(href, "http://localhost").searchParams.get("next")).toBe("/admin.html");
  });

  test("an error from the server is shown in an alert and the person list stays empty", async ({ page }) => {
    const m = freshMock();
    m.failPeople = 500;
    await open(page, m);
    await expect(page.getByRole("alert")).toContainText("something went wrong");
    await expect(page.getByRole("heading", { name: "People" })).toHaveCount(0);
  });
});

test.describe("people", () => {
  test("the table lists every person with books, spend against their cap, flags and last activity", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByRole("status")).toHaveText("Signed in as an admin (owner).");
    const t = peopleTable(page);
    await expect(t).toBeVisible();
    await expect(page.getByText("3 people · $2.25 spent in total")).toBeVisible();
    await expect(row(t, /dana@example\.com/)).toContainText("2");
    await expect(row(t, /dana@example\.com/)).toContainText("$1.75 of $40.00 (own cap)");
    await expect(row(t, /noa@example\.com/)).toContainText("$0.50 of $20.00");
    await expect(row(t, /noa@example\.com/)).not.toContainText("own cap");
    await expect(row(t, /noa@example\.com/)).toContainText("admin");
    await expect(row(t, /owner@example\.com/)).toContainText("owner");
    await expect(t.getByRole("columnheader")).toHaveText(["Person", "Name", "Books", "Spent", "Last activity"]);
    await go(page, "#settings");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Admins" })).toBeVisible();
  });

  test("opening a person lists their books, with the deleted one marked and the links present", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await expect(page.getByRole("heading", { name: "Person" })).toBeFocused();
    const books = page.getByRole("region", { name: "Books of this person" });
    await expect(books).toBeVisible();
    await expect(
      row(books, /fam-aaaaaaaa/)
        .getByRole("cell")
        .nth(3),
    ).toHaveText("done");
    await expect(row(books, /fam-aaaaaaaa/)).toContainText("$1.25");
    await expect(row(books, /fam-aaaaaaaa/).getByRole("link", { name: "PDF", exact: true })).toHaveAttribute(
      "href",
      "/api/orders/fam-aaaaaaaa/pdf",
    );
    await expect(row(books, /fam-aaaaaaaa/).getByRole("link", { name: "Read" })).toHaveAttribute(
      "href",
      "/?order=fam-aaaaaaaa",
    );
    await expect(row(books, /fam-bbbbbbbb/)).toContainText("idle");
    await expect(row(books, /fam-bbbbbbbb/).getByRole("link")).toHaveCount(0);
    await expect(
      row(books, /fam-cccccccc/)
        .getByRole("cell")
        .nth(3),
    ).toHaveText("stopped (spend cap)");
    await expect(row(books, /fam-gone0000/)).toContainText("deleted");
  });

  test("a person with no books says so", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Open noa@example.com" }).click();
    await expect(page.getByText("No books yet.")).toBeVisible();
  });

  test("the cost log of a book opens under the books, with its total, and switches to another book", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await page.getByRole("button", { name: "Costs of fam-aaaaaaaa" }).click();
    const log = page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" });
    await expect(log).toBeVisible();
    await expect(page.getByRole("heading", { name: "Costs of fam-aaaaaaaa" })).toBeVisible();
    await expect(row(log, /claude-test/)).toContainText("1200 in / 300 out");
    await expect(row(log, /claude-test/)).toContainText("$0.1000");
    await expect(row(log, /refused/)).toContainText("2 images");
    await expect(row(log, /Total/)).toContainText("$0.3000");
    await page.getByRole("button", { name: "Costs of fam-bbbbbbbb" }).click();
    await expect(page.getByRole("heading", { name: "Costs of fam-bbbbbbbb" })).toBeVisible();
    await expect(page.getByText("No calls logged for this book.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" })).toHaveCount(0);
  });
});

test.describe("one person's cap", () => {
  test("saving a number sends it, updates the table and says so; the open cost log stays open", async ({ page }) => {
    const m = await open(page);
    await page.getByRole("button", { name: "Open noa@example.com" }).click();
    await expect(page.getByRole("heading", { name: "Person" })).toBeVisible();
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await page.getByRole("button", { name: "Costs of fam-aaaaaaaa" }).click();
    await expect(page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" })).toBeVisible();

    await page.getByLabel("Spending cap for this person ($)").fill("12.5");
    await page.getByRole("button", { name: "Save cap" }).click();
    await expect(msg(page, "Cap set to $12.50.")).toHaveText("Cap set to $12.50.");
    expect(puts(m, "people/u-dana/cap").map((c) => c.body)).toEqual([{ capUsd: 12.5 }]);
    await expect(row(peopleTable(page), /dana@example\.com/)).toContainText("$1.75 of $12.50 (own cap)");
    await expect(page.getByLabel("Spending cap for this person ($)")).toHaveValue("12.5");
    await expect(page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" })).toBeVisible();
  });

  test("an empty field or Use the default clears the override", async ({ page }) => {
    const m = await open(page);
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await page.getByRole("button", { name: "Use the default" }).click();
    await expect(msg(page, "Now using the default cap.")).toHaveText("Now using the default cap.");
    expect(puts(m, "people/u-dana/cap").map((c) => c.body)).toEqual([{ capUsd: null }]);
    await expect(row(peopleTable(page), /dana@example\.com/)).toContainText("$1.75 of $20.00");
    await expect(row(peopleTable(page), /dana@example\.com/)).not.toContainText("own cap");
    await expect(page.getByLabel("Spending cap for this person ($)")).toHaveValue("");
    await page.getByRole("button", { name: "Save cap" }).click(); // empty field = default again
    await expect.poll(() => puts(m, "people/u-dana/cap").length).toBe(2);
    expect(puts(m, "people/u-dana/cap")[1]!.body).toEqual({ capUsd: null });
  });

  test("0, a number above 500 and a malformed number show an inline message and send nothing", async ({ page }) => {
    const m = await open(page);
    await page.getByRole("button", { name: "Open noa@example.com" }).click();
    await expect(page.getByRole("heading", { name: "Person" })).toBeVisible();
    const cap = page.getByLabel("Spending cap for this person ($)");
    const msg = "Enter an amount above 0 and at most 500, or leave it empty.";
    for (const text of ["0", "501", "-3"]) {
      await cap.fill(text);
      await page.getByRole("button", { name: "Save cap" }).click();
      await expect(page.getByText(msg), text).toBeVisible();
      await expect(cap).toHaveAttribute("aria-invalid", "true");
    }
    await cap.fill("");
    await cap.pressSequentially("1e");
    await page.getByRole("button", { name: "Save cap" }).click();
    await expect(page.getByText(msg)).toBeVisible();
    expect(puts(m, "people/u-noa/cap")).toEqual([]);
  });

  test("Enter in the field saves once", async ({ page }) => {
    const m = await open(page);
    await page.getByRole("button", { name: "Open noa@example.com" }).click();
    const cap = page.getByLabel("Spending cap for this person ($)");
    await cap.fill("9");
    await cap.press("Enter");
    await expect(msg(page, "Cap set to $9.00.")).toHaveText("Cap set to $9.00.");
    expect(puts(m, "people/u-noa/cap").map((c) => c.body)).toEqual([{ capUsd: 9 }]);
  });
});

test.describe("linking a sign-in email", () => {
  /** The fresh mock plus a person whose account has no email, and one whose stored email is a display name. */
  function withUnlinked(): Mock {
    const m = freshMock();
    m.people.push(
      person({ userId: "entra-old-1", email: null, books: 1, spentUsd: 0.25, lastSeen: "2026-11-10T10:00:00.000Z" }),
      person({ userId: "entra-old-2", email: "Ruth Display", lastSeen: "2026-11-09T10:00:00.000Z" }),
    );
    m.books["entra-old-1"] = [book({ orderId: "fam-old00001", spentUsd: 0.25 })];
    return m;
  }
  const linkField = (page: Page) => page.getByLabel("Link a sign-in email");
  const linkButton = (page: Page) => page.getByRole("button", { name: "Link email" });

  test("the owner sees the form on a person with no email, and Link email sends the typed address", async ({
    page,
  }) => {
    const m = await open(page, withUnlinked());
    await page.getByRole("button", { name: "Open person with no email" }).click();
    await expect(page.getByRole("heading", { name: "Person" })).toBeFocused();
    await expect(linkField(page)).toBeVisible();
    await linkField(page).fill("Dana.Levi@Example.com");
    await linkButton(page).click();
    await expect(msg(page, "Email linked.")).toHaveText(
      "Email linked. They keep their books after their next sign-in.",
    );
    expect(puts(m, "people/entra-old-1/email").map((c) => c.body)).toEqual([{ email: "Dana.Levi@Example.com" }]);
    // the person now has an address: the table shows it and the form is gone
    await expect(page.getByRole("button", { name: "Open dana.levi@example.com" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: "dana.levi@example.com" })).toBeVisible();
    await expect(linkField(page)).toHaveCount(0);
    expect(puts(m, "people/entra-old-1/email")).toHaveLength(1);
  });

  test("a person whose stored email is a display name also gets the form", async ({ page }) => {
    const m = await open(page, withUnlinked());
    await page.getByRole("button", { name: "Open Ruth Display" }).click();
    await linkField(page).fill("ruth@example.com");
    await linkField(page).press("Enter");
    await expect(msg(page, "Email linked.")).toBeVisible();
    expect(puts(m, "people/entra-old-2/email").map((c) => c.body)).toEqual([{ email: "ruth@example.com" }]);
  });

  test("the form is absent for a person who has an address", async ({ page }) => {
    await open(page, withUnlinked());
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await expect(page.getByRole("button", { name: "Save cap" })).toBeVisible();
    await expect(linkField(page)).toHaveCount(0);
    await expect(linkButton(page)).toHaveCount(0);
  });

  test("the form is absent for an admin who is not the owner", async ({ page }) => {
    const m = withUnlinked();
    m.owner = false;
    await open(page, m);
    await expect(page.getByRole("status")).toHaveText("Signed in as an admin.");
    await page.getByRole("button", { name: "Open person with no email" }).click();
    await expect(page.getByRole("button", { name: "Save cap" })).toBeVisible();
    await expect(linkField(page)).toHaveCount(0);
    await expect(linkButton(page)).toHaveCount(0);
    expect(m.calls.filter((c) => c.path.endsWith("/email"))).toEqual([]);
  });

  test("an empty submit shows Enter an email address. and sends nothing", async ({ page }) => {
    const m = await open(page, withUnlinked());
    await page.getByRole("button", { name: "Open person with no email" }).click();
    await linkButton(page).click();
    await expect(page.getByText("Enter an email address.")).toBeVisible();
    await expect(linkField(page)).toHaveAttribute("aria-invalid", "true");
    await linkField(page).fill("   ");
    await linkButton(page).click();
    await expect(page.getByText("Enter an email address.")).toBeVisible();
    expect(puts(m, "people/entra-old-1/email")).toEqual([]);
    expect(m.calls.filter((c) => c.path.endsWith("/email"))).toEqual([]);
  });
});

test.describe("settings", () => {
  test("shows the current values and where they come from", async ({ page }) => {
    await open(page, undefined, "#settings");
    await expect(page.getByLabel("Free allowance per person ($)")).toHaveValue("20");
    await expect(page.getByLabel("Most one book may spend ($)")).toHaveValue("20");
    await expect(page.getByText(/Source: deployment defaults · last update never/)).toBeVisible();
  });

  test("0 shows a message under the field and sends nothing; both fields are checked", async ({ page }) => {
    const m = await open(page, undefined, "#settings");
    await page.getByLabel("Free allowance per person ($)").fill("0");
    await page.getByLabel("Most one book may spend ($)").fill("600");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Enter an amount above 0 and at most 500.")).toHaveCount(2);
    await expect(page.getByLabel("Free allowance per person ($)")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Most one book may spend ($)")).toHaveAttribute("aria-invalid", "true");
    expect(puts(m, "settings")).toEqual([]);
  });

  test("a valid save sends both numbers, says so and shows the saved source", async ({ page }) => {
    const m = await open(page, undefined, "#settings");
    await page.getByLabel("Free allowance per person ($)").fill("25");
    await page.getByLabel("Most one book may spend ($)").fill("12.5");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(msg(page, "Settings saved.")).toHaveText("Settings saved.");
    expect(puts(m, "settings").map((c) => c.body)).toEqual([{ userCapUsd: 25, orderCapUsd: 12.5 }]);
    await expect(page.getByText(/Source: saved/)).toBeVisible();
    await expect(page.getByLabel("Free allowance per person ($)")).toHaveValue("25");
    await expect(page.getByLabel("Most one book may spend ($)")).toHaveValue("12.5");
  });

  test("on a phone the saved message is on screen with the Save settings button, and the cap help text follows the new default", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, undefined, "#people");
    await page.getByRole("button", { name: "Open noa@example.com" }).click();
    await expect(page.getByText("Leave empty to use the default ($20.00)")).toBeVisible();
    await go(page, "#settings");
    const save = page.getByRole("button", { name: "Save settings" });
    await save.scrollIntoViewIfNeeded();
    await page.getByLabel("Free allowance per person ($)").fill("25");
    await save.click();
    await expect(msg(page, "Settings saved.")).toBeInViewport();
    await expect(save).toBeInViewport();
    await go(page, "#people/u-noa");
    await expect(page.getByText("Leave empty to use the default ($25.00)")).toBeAttached();
  });

  test("a server refusal shows its message", async ({ page }) => {
    const m = await open(page, undefined, "#settings");
    await page.route("**/api/admin/settings", (route) =>
      route.request().method() === "PUT"
        ? json(route, 400, { error: "userCapUsd and orderCapUsd must be a number above 0 and at most 500" })
        : route.fallback(),
    );
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(msg(page, "That did not work.")).toHaveText(
      "That did not work. Both amounts must be above 0 and at most 500.",
    );
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(m.settings.source).toBe("defaults");
  });
});

test.describe("admins", () => {
  test("lists the owner and the stored admins, and the owner has no Remove button", async ({ page }) => {
    await open(page, undefined, "#settings");
    const list = page.getByRole("list", { name: "Admins" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list.getByRole("listitem").first()).toContainText("owner@example.com");
    await expect(list.getByRole("listitem").first()).toContainText("owner");
    await expect(list.getByRole("button", { name: "Remove owner@example.com" })).toHaveCount(0);
    await expect(list.getByRole("button", { name: "Remove noa@example.com" })).toBeVisible();
  });

  test("adding an email lower-cases it, sends the whole list and shows the new admin", async ({ page }) => {
    const m = await open(page, undefined, "#settings");
    await page.getByLabel("Add an admin by email").fill("  Dana.Friend@Example.com ");
    await page.getByRole("button", { name: "Add admin" }).click();
    await expect(msg(page, "dana.friend@example.com added.")).toHaveText("dana.friend@example.com added.");
    expect(puts(m, "admins").map((c) => c.body)).toEqual([{ admins: ["noa@example.com", "dana.friend@example.com"] }]);
    await expect(page.getByRole("list", { name: "Admins" }).getByRole("listitem")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Remove dana.friend@example.com" })).toBeVisible();
  });

  test("something that is not an email, or one already listed, shows a message and sends nothing", async ({ page }) => {
    const m = await open(page, undefined, "#settings");
    const input = page.getByLabel("Add an admin by email");
    await input.fill("not-an-email");
    await page.getByRole("button", { name: "Add admin" }).click();
    await expect(page.getByText("Enter an email address.")).toBeVisible();
    await input.fill("NOA@example.com");
    await page.getByRole("button", { name: "Add admin" }).click();
    await expect(page.getByText("That address is already an admin.")).toBeVisible();
    expect(puts(m, "admins")).toEqual([]);
  });

  test("removing an admin sends the list without it and drops the badge in the table", async ({ page }) => {
    const m = await open(page, undefined, "#people");
    await expect(row(peopleTable(page), /noa@example\.com/)).toContainText("admin");
    await go(page, "#settings");
    await page.getByRole("button", { name: "Remove noa@example.com" }).click();
    await expect(msg(page, "noa@example.com removed.")).toHaveText("noa@example.com removed.");
    expect(puts(m, "admins").map((c) => c.body)).toEqual([{ admins: [] }]);
    await expect(page.getByRole("button", { name: "Remove noa@example.com" })).toHaveCount(0);
    await go(page, "#people");
    await expect(row(peopleTable(page), /noa@example\.com/)).not.toContainText("admin");
  });

  test("Make admin on a person's page stores their id, then Remove admin takes it away", async ({ page }) => {
    const m = await open(page);
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await page.getByRole("button", { name: "Make admin" }).click();
    await expect(msg(page, "dana@example.com is now an admin.")).toHaveText("dana@example.com is now an admin.");
    expect(puts(m, "admins").map((c) => c.body)).toEqual([{ admins: ["noa@example.com", "u-dana"] }]);
    await go(page, "#settings");
    await expect(page.getByRole("list", { name: "Admins" })).toContainText("dana@example.com (u-dana)");
    await go(page, "#people/u-dana");
    await expect(row(peopleTable(page), /dana@example\.com/)).toContainText("admin");
    await page.getByRole("button", { name: "Remove admin" }).click();
    await expect(msg(page, "dana@example.com is no longer an admin.")).toHaveText(
      "dana@example.com is no longer an admin.",
    );
    expect(puts(m, "admins").at(-1)!.body).toEqual({ admins: ["noa@example.com"] });
    await expect(page.getByRole("button", { name: "Make admin" })).toBeVisible();
  });

  test("the owner's own page has no admin button", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Open owner@example.com" }).click();
    await expect(page.getByRole("heading", { name: "Person" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Make admin|Remove admin/ })).toHaveCount(0);
  });
});

test.describe("layout", () => {
  test("no horizontal scroll with everything open, and wide tables scroll inside their own box", async ({ page }) => {
    await open(page);
    await noSideScroll(page, "people");
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    await page.getByRole("button", { name: "Costs of fam-aaaaaaaa" }).click();
    await expect(page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" })).toBeVisible();
    await noSideScroll(page, "person with costs");
    const box = await page
      .getByRole("region", { name: "Books of this person" })
      .evaluate((el) => ({ own: el.clientWidth, doc: document.documentElement.clientWidth }));
    expect(box.own).toBeLessThanOrEqual(box.doc);
  });

  test("on a phone the Costs button and the cost total are visible without scrolling the table box", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.getByRole("button", { name: "Open dana@example.com" }).click();
    const costs = page.getByRole("button", { name: "Costs of fam-aaaaaaaa" });
    await expect(costs).toBeInViewport({ ratio: 1 });
    await costs.click();
    const log = page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" });
    await log.scrollIntoViewIfNeeded();
    await expect(row(log, /Total/).getByText("$0.3000")).toBeInViewport({ ratio: 1 });
  });

  test("everything can be reached with the keyboard", async ({ page }) => {
    await open(page);
    await expect(peopleTable(page)).toBeVisible();
    await page.getByRole("button", { name: "Open dana@example.com" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Person" })).toBeFocused();
    await page.getByRole("button", { name: "Costs of fam-aaaaaaaa" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Cost log of fam-aaaaaaaa" })).toBeVisible();
  });
});

// ---------------------------------------------------------------- support inbox
/** The accessible name "<text>, <state>": the visually hidden ", " separator may come with a space before it (it is a block box). */
const named = (text: string, state: string) =>
  new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ?, ${state}(?:\\s|$)`);

const T1 = "a".repeat(30);
const T2 = "b".repeat(30);
const T3 = "c".repeat(30);

const entry = (
  id: string,
  kind: AdminSupportEntry["kind"],
  body: string,
  author: string | null = null,
): AdminSupportEntry => ({
  id,
  at: "2026-12-01T09:00:00.000Z",
  kind,
  author: kind === "customer" ? null : author,
  body,
});

function supportThread(
  over: Partial<AdminSupportThreadView> & { id: string; subject: string },
): AdminSupportThreadView {
  return {
    orderId: null,
    status: "open",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    unread: true,
    customerEmail: "dana@example.com",
    userId: "u-dana",
    assignee: null,
    messageCount: 1,
    entries: [entry("e1", "customer", "The picture on page 4 is blank.")],
    readerUrl: null,
    pdfUrl: null,
    ...over,
  };
}

function withSupport(): Mock {
  const m = freshMock();
  m.support = [
    supportThread({
      id: T1,
      subject: "Page 4 is blank",
      orderId: "fam-aaaaaaaa",
      readerUrl: "/?order=fam-aaaaaaaa",
      pdfUrl: "/api/orders/fam-aaaaaaaa/pdf",
      updatedAt: "2026-12-01T10:00:00.000Z",
      entries: [
        entry("e1", "customer", "The picture on page 4 is blank."),
        entry("e2", "note", "Looks like a refused picture.", "noa@example.com"),
      ],
    }),
    supportThread({
      id: T2,
      subject: "Where is my PDF?",
      updatedAt: "2026-12-01T09:30:00.000Z",
      entries: [entry("f1", "customer", "I cannot find the PDF.")],
    }),
    supportThread({
      id: T3,
      subject: "Thanks!",
      status: "closed",
      unread: false,
      updatedAt: "2026-12-01T08:00:00.000Z",
      entries: [
        entry("g1", "customer", "All good now."),
        entry("g2", "reply", "Glad to hear it.", "owner@example.com"),
      ],
    }),
  ];
  return m;
}

const supportPuts = (m: Mock, tid: string) => m.calls.filter((c) => c.method === "PUT" && c.path === `support/${tid}`);
const supportPosts = (m: Mock, tid: string, kind: string) =>
  m.calls.filter((c) => c.method === "POST" && c.path === `support/${tid}/${kind}`);

test.describe("support inbox", () => {
  test("the heading counts unread threads, rows say Unread and Closed, and the filters switch the list", async ({
    page,
  }) => {
    await open(page, withSupport(), "#support");
    await expect(page.getByRole("heading", { level: 2, name: named("Support", "2 unread") })).toBeVisible();
    const inbox = page.getByRole("region", { name: "Support threads" });
    await expect(row(inbox, named("Page 4 is blank", "Unread"))).toContainText("dana@example.com");
    await expect(row(inbox, named("Page 4 is blank", "Unread"))).toContainText("fam-aaaaaaaa");
    await expect(row(inbox, named("Where is my PDF?", "Unread"))).toBeVisible();
    await expect(row(inbox, /^Thanks!/)).toHaveCount(0); // closed threads are not in the open list
    await expect(page.getByText("2 threads, 2 unread.")).toBeVisible();

    await page.getByRole("button", { name: "Closed" }).click();
    await expect(row(inbox, named("Thanks!", "Closed"))).toBeVisible();
    await expect(row(inbox, /^Page 4 is blank/)).toHaveCount(0);
    await page.getByRole("button", { name: "All" }).click();
    await expect(row(inbox, named("Thanks!", "Closed"))).toBeVisible();
    await expect(row(inbox, named("Page 4 is blank", "Unread"))).toBeVisible();
    await expect(page.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await noSideScroll(page, "support inbox");
  });

  test("an empty inbox says so", async ({ page }) => {
    await open(page, freshMock(), "#support");
    await expect(page.getByText("No open threads.")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Support" })).toBeVisible();
  });

  test("a thread opens from #support/<tid> and can be replied to, noted, assigned and closed; the inbox follows", async ({
    page,
  }) => {
    const m = await open(page, withSupport(), "#support");
    await page.evaluate((t) => {
      location.hash = `support/${t}`;
    }, T1);

    // head: subject with its state read as one name, customer, book and links
    await expect(page.getByRole("heading", { level: 3, name: named("Page 4 is blank", "Open") })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Support thread" })).toBeFocused();
    await expect(page.getByText("Customer: dana@example.com · Book: fam-aaaaaaaa · 1 message")).toBeVisible();
    await expect(page.getByRole("link", { name: "Read the book" })).toHaveAttribute("href", "/?order=fam-aaaaaaaa");
    await expect(page.getByRole("link", { name: "PDF", exact: true })).toHaveAttribute(
      "href",
      "/api/orders/fam-aaaaaaaa/pdf",
    );
    const entries = page.getByRole("list", { name: "Messages and notes in this thread" });
    await expect(entries.getByRole("listitem")).toHaveCount(2);
    await expect(entries.getByText("Internal note — the customer does not see this")).toBeVisible();
    await expect(entries.getByText("Looks like a refused picture.")).toBeVisible();
    // opening it marked it read: the inbox now counts one unread
    await expect(page.getByRole("heading", { level: 2, name: named("Support", "1 unread") })).toBeVisible();

    // reply
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByText("Write a reply first.")).toBeVisible();
    expect(supportPosts(m, T1, "messages")).toHaveLength(0);
    await page.getByLabel("Reply to the customer").fill("  We are looking into it.  ");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(msg(page, "Reply sent.")).toBeVisible();
    expect(supportPosts(m, T1, "messages").map((c) => c.body)).toEqual([{ body: "We are looking into it." }]);
    await expect(entries.getByText("Reply by owner@example.com")).toBeVisible();
    await expect(entries.getByText("We are looking into it.")).toBeVisible();
    await expect(page.getByLabel("Reply to the customer")).toHaveValue("");

    // internal note
    await page.getByLabel("Internal note").fill("Redrawing page 4 tonight.");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(msg(page, "Note added.")).toBeVisible();
    expect(supportPosts(m, T1, "notes").map((c) => c.body)).toEqual([{ body: "Redrawing page 4 tonight." }]);
    await expect(entries.getByText("Redrawing page 4 tonight.")).toBeVisible();
    expect(supportPosts(m, T1, "messages")).toHaveLength(1); // a note is not a reply

    // assign
    await page.getByLabel("Assigned to").selectOption("noa@example.com");
    await page.getByRole("button", { name: "Assign" }).click();
    await expect(msg(page, "Assigned to noa@example.com.")).toBeVisible();
    expect(supportPuts(m, T1).map((c) => c.body)).toEqual([{ assignee: "noa@example.com" }]);
    await expect(page.getByText(/Assigned to: noa@example\.com/)).toBeVisible();

    // close, then the thread says Closed and offers Reopen
    await page.getByRole("button", { name: "Close this thread" }).click();
    await expect(msg(page, "Thread closed.")).toBeVisible();
    expect(
      supportPuts(m, T1)
        .map((c) => c.body)
        .at(-1),
    ).toEqual({ status: "closed" });
    await expect(page.getByRole("heading", { level: 3, name: named("Page 4 is blank", "Closed") })).toBeVisible();
    await page.getByRole("button", { name: "Reopen this thread" }).click();
    await expect(page.getByRole("heading", { level: 3, name: named("Page 4 is blank", "Open") })).toBeVisible();
    expect(
      supportPuts(m, T1)
        .map((c) => c.body)
        .at(-1),
    ).toEqual({ status: "open" });
    await page.getByRole("button", { name: "Close this thread" }).click();
    await expect(page.getByRole("heading", { level: 3, name: named("Page 4 is blank", "Closed") })).toBeVisible();

    // back to the inbox: the closed thread has left the open list, the unread one stays
    await page.getByRole("button", { name: "Back to the inbox" }).click();
    await expect(page.getByRole("heading", { level: 3 })).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\.html#support$/);
    const inbox = page.getByRole("region", { name: "Support threads" });
    await expect(row(inbox, named("Where is my PDF?", "Unread"))).toBeVisible();
    await expect(row(inbox, /^Page 4 is blank/)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: named("Support", "1 unread") })).toBeVisible();
    await noSideScroll(page, "support thread");
  });

  test("a deep link #support/<tid> opens the thread on load, and a thread that does not exist shows an alert with a way back", async ({
    page,
  }) => {
    const m = withSupport();
    await mockAdmin(page, m);
    await page.goto(`/admin.html#support/${T2}`);
    await expect(page.getByRole("heading", { level: 3, name: named("Where is my PDF?", "Open") })).toBeVisible();
    await page.evaluate(() => {
      location.hash = `support/${"9".repeat(30)}`;
    });
    await expect(page.getByRole("alert").filter({ hasText: "This thread could not be opened." })).toBeVisible();
    await page.getByRole("button", { name: "Back to the inbox" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "This thread could not be opened." })).toHaveCount(0);
  });
});
