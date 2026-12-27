// axe's color-contrast rule, in light and in dark, on the reader cover, the library, the wizard's start step, the
// sign-in page and the admin Overview. All from the dev server (the preview build has only the reader); APIs are mocked. Nothing leaves localhost.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { mockAdmin } from "./admin-mock";

// biome-ignore lint/style/useNamingConvention: Playwright option name
test.use({ baseURL: `http://localhost:${process.env.E2E_DEV_PORT ?? "5174"}` });

const book = (id: string, title: string) => ({
  id,
  title,
  subtitle: "A light in the dark",
  ages: "5-9",
  language: "en",
  status: "published",
  sortOrder: 1,
  version: "1.0.0",
  personalizable: true,
  bundle: { kind: "static", bookUrl: "/book/book.json" },
  updatedAt: "2026-01-01T00:00:00.000Z",
});

async function mock(page: Page): Promise<void> {
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: { source: "database", books: [book("hanukkah", "The Story of Hanukkah")] } }),
  );
  await page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, json: { error: "sign in first" } }));
}

interface Target {
  name: string;
  url: string;
  ready: (page: Page) => Promise<void>;
  /** Replaces the default mocks. */
  mocks?: (page: Page) => Promise<unknown>;
}

const PAGES: Target[] = [
  {
    name: "the reader cover",
    // waitlist goal: "/" is the dev-site home, so the cover is opened by its book link
    url: "/?book=hanukkah",
    ready: (page) => expect(page.locator("#page-indicator")).toHaveText("Cover"),
  },
  // waitlist goal: the dev-site home (waiting list, then the books); /waitlist.html is covered by axe in waitlist.create.spec.ts
  {
    name: "the home page",
    url: "/",
    ready: (page) => expect(page.locator("a.lib-card")).toHaveCount(1),
  },
  {
    name: "the library",
    url: "/library.html",
    ready: (page) => expect(page.locator("a.lib-card")).toHaveCount(1),
  },
  {
    name: "the wizard start step",
    url: "/create.html",
    ready: (page) => expect(page.getByRole("button", { name: "Start" })).toBeVisible(),
  },
  {
    name: "the sign-in page",
    url: "/sign-in.html",
    ready: (page) => expect(page.getByRole("button", { name: "Email me a code" })).toBeVisible(),
  },
  {
    name: "the admin Overview",
    url: "/admin.html#overview",
    mocks: (page) => mockAdmin(page),
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 2, name: "Overview" })).toBeVisible();
      await expect(page.locator("section.ov-card .ov-stat")).not.toHaveCount(0);
      await expect(page.getByText("20% of the allowance used")).toBeVisible();
    },
  },
];

for (const theme of ["light", "dark"] as const) {
  for (const p of PAGES) {
    test(`no colour-contrast violation on ${p.name} in ${theme}`, async ({ page }) => {
      await (p.mocks ?? mock)(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript((t) => localStorage.setItem("moedim-theme", t), theme);
      await page.goto(p.url);
      await p.ready(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const found = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      // the rule looked at something on this page
      expect(found.passes.flatMap((r) => r.nodes).length).toBeGreaterThan(0);
      expect(found.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")}: ${n.failureSummary}`))).toEqual(
        [],
      );
    });
  }
}
