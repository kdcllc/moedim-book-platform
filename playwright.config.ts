import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// The wizard tests run against a Vite dev server (the local API is dev-only) with the fake runner, rooted in a
// temp folder, so they never write into the repo's family-test/, orders-work/ or public/orders/.
// The folder is made only in the main process (workers load this file again) and is deleted when it exits.
let fakeRoot = "";
if (!process.env.TEST_WORKER_INDEX) {
  const dir = mkdtempSync(join(tmpdir(), "wizard-e2e-"));
  fakeRoot = dir;
  process.env.FAMILY_UX_ROOT = dir; // workers inherit it, so tests can write state files into the fake root
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "public", "book"), { recursive: true });
  // No book is kept in the repo: the wizard reads the small test copy of Hanukkah.
  copyFileSync(
    join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"),
    join(dir, "public", "book", "book.json"),
  );
}

// Browser tests of the built reader (service worker active in preview, not in dev), and of the wizard (dev server).
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "phone", testIgnore: /create\.spec\.ts/, use: { ...devices["Pixel 7"] } },
    {
      name: "tablet-landscape",
      testIgnore: /create\.spec\.ts/,
      use: { ...devices["iPad (gen 7) landscape"], defaultBrowserType: "chromium" },
    },
    {
      name: "create-phone",
      testMatch: /create\.spec\.ts/,
      use: { ...devices["Pixel 7"], baseURL: "http://localhost:5174" },
    },
    {
      name: "create-tablet",
      testMatch: /create\.spec\.ts/,
      use: { ...devices["iPad (gen 7) landscape"], defaultBrowserType: "chromium", baseURL: "http://localhost:5174" },
    },
  ],
  webServer: [
    {
      command: "npm run build && npx vite preview --port 4173 --strictPort",
      url: "http://localhost:4173",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "npx vite --port 5174 --strictPort",
      url: "http://localhost:5174/create.html",
      reuseExistingServer: false,
      timeout: 120_000,
      env: { FAMILY_UX_FAKE: "1", FAMILY_UX_ROOT: fakeRoot },
    },
  ],
});
