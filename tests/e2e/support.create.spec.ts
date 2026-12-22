// The support (Help) pages of the family-book wizard (create.html) against the Vite dev server with the fake runner
// (see playwright.config.ts; the wizard projects match "create.spec.ts" in the file name). Every /api/support/threads
// request is answered here with page.route, so no test spends the fake API's 10 customer messages an hour (create.spec.ts
// test (u) already sends 2 per project through the real fake API); orders still go through the fake API. Nothing leaves localhost.
import { expect, type Page, type Route, test } from "@playwright/test";

// ---------------------------------------------------------------- helpers (copied from create.spec.ts)
const TITLES: Record<string, string> = {
  start: "Make your family's book",
  family: "Your family",
  photos: "Photos",
  describe: "Check the descriptions",
  characters: "Meet the characters",
  dedication: "Title and dedication",
  summary: "Ready to make your book",
  progress: "Making your book",
  review: "Look at your book",
  delivery: "Your book is ready",
};
const ORDER_STEPS = Object.keys(TITLES);
const SLOW = { timeout: 45_000 };

const h1 = (page: Page, step: string) => page.getByRole("heading", { level: 1, name: TITLES[step] });
const savedOrderId = (page: Page) => page.evaluate(() => localStorage.getItem("create:orderId"));
const helpLink = (page: Page) => page.getByRole("link", { name: /^Help/ });

async function makePng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 200;
    c.height = 150;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#c08040";
    ctx.fillRect(0, 0, 200, 150);
    ctx.fillStyle = "#204080";
    ctx.fillRect(50, 37, 100, 75);
    return c.toDataURL("image/png").split(",")[1]!;
  });
  return Buffer.from(b64, "base64");
}

/** Walks the wizard from the start to `target`, calling `visit` on every step shown (including the last). */
async function walkTo(page: Page, target: string, visit?: (step: string) => Promise<void>): Promise<void> {
  const actions: Record<string, () => Promise<void>> = {
    start: async () => {
      await page.getByLabel("I am an adult").check();
      await page.getByLabel(/I have the right to use every photo/).check();
      await page.getByRole("button", { name: "Start" }).click();
    },
    family: async () => {
      await page.getByLabel("First name").fill("Dana");
      await page.getByRole("button", { name: "Next" }).click();
    },
    photos: async () => {
      await page
        .getByLabel("Add photos of Dana")
        .setInputFiles({ name: "dana.png", mimeType: "image/png", buffer: await makePng(page) });
      await expect(page.getByText("1 of 3 added")).toBeVisible();
      await page.getByRole("button", { name: "Check my photos" }).click();
    },
    describe: async () => {
      await expect(page.getByLabel("How should we draw Dana?")).toBeVisible(SLOW);
      await page.getByRole("button", { name: "Draw the characters" }).click();
    },
    characters: async () => {
      await expect(page.getByRole("img", { name: "Dana, as drawn for the book" })).toBeVisible(SLOW);
      await page.getByRole("button", { name: "These look right" }).click();
    },
    dedication: async () => {
      await page.getByRole("button", { name: "Next" }).click();
    },
    summary: async () => {
      await expect(page.getByText(/The pictures will cost about/)).toBeVisible(SLOW);
      await page.getByRole("button", { name: "Make my book" }).click();
    },
    progress: async () => {
      await expect(h1(page, "review")).toBeVisible(SLOW);
    },
    review: async () => {
      await page.getByRole("button", { name: "Looks good" }).click();
    },
  };
  for (const step of ORDER_STEPS) {
    if (step === "start") await page.goto("/create.html");
    await expect(h1(page, step)).toBeVisible(step === "start" ? undefined : SLOW);
    await visit?.(step);
    if (step === target) return;
    await actions[step]!();
  }
}

// ---------------------------------------------------------------- an in-page fake of the support API
interface FakeMessage {
  id: string;
  at: string;
  from: "customer" | "support";
  body: string;
}
interface FakeThread {
  id: string;
  subject: string;
  orderId: string | null;
  status: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  unread: boolean;
  messages: FakeMessage[];
}
interface Call {
  method: string;
  path: string;
  body: any;
}

function fakeSupport(page: Page) {
  const threads: FakeThread[] = [];
  const calls: Call[] = [];
  let seq = 0;
  const stamp = () => new Date(Date.UTC(2026, 11, 1, 12, 0, ++seq)).toISOString();
  const tidOf = () => String(++seq).padStart(30, "a");
  const summary = ({ messages: _m, ...rest }: FakeThread) => rest;
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  const api = {
    threads,
    calls,
    add(over: Partial<FakeThread> & { subject: string }): FakeThread {
      const at = stamp();
      const t: FakeThread = {
        id: tidOf(),
        orderId: null,
        status: "open",
        createdAt: at,
        updatedAt: at,
        unread: false,
        messages: [{ id: `m${++seq}`, at, from: "customer", body: "First message" }],
        ...over,
      };
      threads.push(t);
      return t;
    },
    /** A reply from support, as the admin routes would add it. */
    reply(tid: string, body: string): void {
      const t = threads.find((x) => x.id === tid)!;
      const at = stamp();
      t.messages.push({ id: `m${++seq}`, at, from: "support", body });
      t.updatedAt = at;
      t.unread = true;
    },
    gets: (tid: string) => calls.filter((c) => c.method === "GET" && c.path === `/${tid}`).length,
  };

  const ready = page.route(/\/api\/support\/threads(\/[^?]*)?(\?.*)?$/, async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname.replace(/^\/api\/support\/threads/, "");
    const body = method === "POST" && req.postData() ? req.postDataJSON() : null;
    calls.push({ method, path, body });
    if (path === "" && method === "GET")
      return json(route, 200, [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(summary));
    if (path === "" && method === "POST") {
      const t = api.add({ subject: body.subject, orderId: body.orderId ?? null, messages: [] });
      t.messages.push({ id: `m${++seq}`, at: t.createdAt, from: "customer", body: body.body });
      return json(route, 201, t);
    }
    const hit = /^\/([^/]+)(?:\/(messages|close|reopen))?$/.exec(path);
    const t = hit && threads.find((x) => x.id === hit[1]);
    if (!t) return json(route, 404, { error: "not found" });
    if (!hit![2] && method === "GET") {
      t.unread = false;
      return json(route, 200, t);
    }
    if (hit![2] === "messages" && method === "POST") {
      const at = stamp();
      t.messages.push({ id: `m${++seq}`, at, from: "customer", body: body.body });
      t.status = "open";
      t.updatedAt = at;
      return json(route, 201, t);
    }
    if (hit![2] === "close" && method === "POST") {
      t.status = "closed";
      t.updatedAt = stamp();
      return json(route, 200, t);
    }
    if (hit![2] === "reopen" && method === "POST") {
      t.status = "open";
      t.updatedAt = stamp();
      return json(route, 200, t);
    }
    return json(route, 404, { error: "not found" });
  });
  return { ...api, ready };
}

// ---------------------------------------------------------------- tests
test("(a) Help and its badge are on every step; from the delivery step a book-linked message is sent, answered, closed and reopened, and a support reply shows on the badge and as Support", async ({
  page,
}, info) => {
  const fake = fakeSupport(page);
  await fake.ready;
  fake.add({ subject: "Old question one", unread: true });
  fake.add({ subject: "Old question two", unread: true });
  const subject = `Delivery question ${info.project.name}`;

  await walkTo(page, "delivery", async (step) => {
    await expect(helpLink(page), `Help on ${step}`).toBeVisible();
    await expect(helpLink(page).getByRole("img", { name: "2 unread replies" }), `badge on ${step}`).toBeVisible();
  });
  fake.threads.forEach((t) => {
    t.unread = false;
  });
  const orderId = (await savedOrderId(page))!;

  await page.getByRole("link", { name: "Ask for help with this book" }).click();
  await expect(page).toHaveURL(new RegExp(`#support/new/${orderId}$`));
  await expect(page.getByRole("heading", { level: 1, name: "New message" })).toBeFocused();
  await expect(page.getByLabel("About this book (optional)")).toHaveValue(orderId);
  await page.getByLabel("Subject").fill(subject);
  await page.getByLabel("Your message").fill("The last page looks odd.");
  await page.getByRole("button", { name: "Send message" }).click();

  // the request carries the order; the new thread opens with the customer's message under "You"
  await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible();
  const post = fake.calls.find((c) => c.method === "POST" && c.path === "")!;
  expect(post.body).toEqual({ subject, body: "The last page looks odd.", orderId });
  await expect(page.getByText("The last page looks odd.")).toBeVisible();
  await expect(page.getByText("You", { exact: true })).toBeVisible();
  const tid = (await page.evaluate(() => location.hash)).replace("#support/", "");
  expect(fake.threads.find((t) => t.id === tid)?.orderId).toBe(orderId);

  await page.getByLabel("Your reply").fill("One more thing.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("One more thing.")).toBeVisible();
  expect(
    fake.calls.some((c) => c.method === "POST" && c.path === `/${tid}/messages` && c.body.body === "One more thing."),
  ).toBe(true);
  await page.getByRole("button", { name: "Close this conversation" }).click();
  await expect(page.getByText("Closed. Sending a reply opens it again.")).toBeVisible();
  expect(fake.threads.find((t) => t.id === tid)?.status).toBe("closed");
  await page.getByRole("button", { name: "Reopen this conversation" }).click();
  await expect(page.getByRole("button", { name: "Close this conversation" })).toBeVisible();
  expect(fake.threads.find((t) => t.id === tid)?.status).toBe("open");

  // support answers: the badge on the book shows it, the list marks it, the thread names the author "Support"
  fake.reply(tid, "We will look at it.");
  await page.getByRole("link", { name: "Back to my book" }).click();
  await expect(h1(page, "delivery")).toBeVisible();
  await expect(helpLink(page).getByRole("img", { name: "1 unread reply" })).toBeVisible();
  await helpLink(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(subject) })).toContainText("New reply");
  await page.getByRole("link", { name: new RegExp(subject) }).click();
  await expect(page.getByText("Support", { exact: true })).toBeVisible();
  await expect(page.getByText("We will look at it.")).toBeVisible();
  expect(fake.threads.find((t) => t.id === tid)?.unread).toBe(false); // opening it marked it read
});

test("(b) with the thread list answering 500, every step still renders with no error box and Help stays", async ({
  page,
}) => {
  let asked = 0;
  await page.route("**/api/support/threads", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    asked++;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
  });
  await walkTo(page, "delivery", async (step) => {
    await expect(helpLink(page), `Help on ${step}`).toHaveText("Help");
    await expect(page.locator(".help-badge"), `badge on ${step}`).toBeHidden();
    await expect(page.locator(".error-box"), `error box on ${step}`).toHaveCount(0);
  });
  expect(asked).toBeGreaterThan(0); // the failing request really was made
});

test("(c) an open thread polls every 30 seconds, not while the tab is hidden or after leaving the thread, and shows a new support reply", async ({
  page,
}) => {
  const fake = fakeSupport(page);
  await fake.ready;
  const t = fake.add({ subject: "Is it ready yet?" });
  await page.clock.install();
  await page.goto(`/create.html#support/${t.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Is it ready yet?" })).toBeVisible();
  await expect(page.getByText("First message")).toBeVisible();
  expect(fake.gets(t.id)).toBe(1);

  // a visible tab polls after 30 s and shows what support wrote
  fake.reply(t.id, "Yes, it is ready now.");
  await page.clock.runFor(29_000);
  expect(fake.gets(t.id)).toBe(1);
  await page.clock.runFor(1_000);
  await expect(page.getByText("Yes, it is ready now.")).toBeVisible();
  expect(fake.gets(t.id)).toBe(2);

  // a hidden tab does not poll, and polls at once when it is visible again
  const setHidden = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      if (!h) document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  fake.reply(t.id, "Anything else?");
  await page.clock.runFor(90_000);
  expect(fake.gets(t.id)).toBe(2);
  await expect(page.getByText("Anything else?")).toHaveCount(0);
  await setHidden(false);
  await expect(page.getByText("Anything else?")).toBeVisible();
  expect(fake.gets(t.id)).toBe(3);

  // leaving the thread stops the timer: no more requests for it
  await page.getByRole("link", { name: "All my messages" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  const before = fake.gets(t.id);
  await page.clock.runFor(120_000);
  expect(fake.gets(t.id)).toBe(before);
});
