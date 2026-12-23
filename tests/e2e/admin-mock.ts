// Reusable mock of the hosted admin API for the new admin specs: /api/auth/me and /api/admin/** answered from
// synthetic data, plus a call log. Nothing leaves localhost. Synthetic people only.
import type { Page, Route } from "@playwright/test";

interface Call {
  method: string;
  path: string;
}

export interface MockData {
  people: unknown[];
  orders: unknown[];
  catalog: unknown[];
  support: unknown[];
  costs: Record<string, unknown[]>;
  /** Paths below /api/admin/ (for example "orders") that answer 500. */
  failing: string[];
}

export const TID = "t".repeat(30);

const person = (over: Record<string, unknown> = {}) => ({
  userId: "u-dana",
  email: "dana@example.com",
  firstSeen: "2026-11-01T09:00:00.000Z",
  lastSeen: "2026-12-01T09:00:00.000Z",
  books: 1,
  spentUsd: 4,
  capUsd: 20,
  capOverrideUsd: null,
  admin: false,
  owner: false,
  ...over,
});

const order = (over: Record<string, unknown> = {}) => ({
  orderId: "ord-1",
  ownerId: "u-dana",
  ownerEmail: "dana@example.com",
  baseBook: "hanukkah",
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  step: "progress",
  runState: "running",
  runStatus: null,
  spentUsd: 3.5,
  capUsd: 20,
  pdfUrl: null,
  readerUrl: null,
  deleted: false,
  ...over,
});

const catalogEntry = (over: Record<string, unknown> = {}) => ({
  id: "hanukkah",
  title: "The Story of Hanukkah",
  language: "en",
  status: "published",
  sortOrder: 1,
  version: "1.0.0",
  personalizable: true,
  bundle: { kind: "static", bookUrl: "/book/book.json" },
  updatedAt: "2026-12-01T09:00:00.000Z",
  ...over,
});

const supportSummary = (over: Record<string, unknown> = {}) => ({
  id: TID,
  subject: "Page 4 is blank",
  orderId: null,
  status: "open",
  createdAt: "2026-12-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  unread: true,
  customerEmail: "dana@example.com",
  userId: "u-dana",
  assignee: null,
  messageCount: 1,
  ...over,
});

/** Default data: 5 orders (2 in progress, 1 failed, 1 finished, 1 deleted), 2 people, 3 books, 2 open threads (1 unread). */
function defaultData(): MockData {
  return {
    people: [person(), person({ userId: "u-eli", email: "eli@example.com", spentUsd: 6, capUsd: 30, books: 4 })],
    orders: [
      order({ orderId: "ord-1", runState: "running" }),
      order({ orderId: "ord-2", runState: "idle", step: "family", ownerEmail: "eli@example.com", ownerId: "u-eli" }),
      order({ orderId: "ord-3", runState: "failed", step: "progress", spentUsd: 9 }),
      order({
        orderId: "ord-4",
        runState: "done",
        step: "delivery",
        readerUrl: "/?order=ord-4",
        pdfUrl: "/api/orders/ord-4/pdf",
      }),
      order({
        orderId: "ord-5",
        runState: "done",
        step: "delivery",
        deleted: true,
        baseBook: "",
        readerUrl: "/?order=ord-5",
        pdfUrl: "/api/orders/ord-5/pdf",
      }),
    ],
    catalog: [
      catalogEntry(),
      catalogEntry({ id: "draft-one", title: "Draft One", status: "draft" }),
      catalogEntry({ id: "hidden-one", title: "Hidden One", status: "hidden" }),
    ],
    support: [supportSummary(), supportSummary({ id: "u".repeat(30), subject: "Thanks", unread: false })],
    costs: {
      "ord-1": [
        {
          at: "2026-12-01T09:05:00.000Z",
          kind: "claude",
          model: "mock-model",
          latencyMs: 100,
          outcome: "ok",
          usd: 0.25,
        },
        { at: "2026-12-01T09:06:00.000Z", kind: "image", model: null, latencyMs: null, outcome: "error", usd: 0.5 },
      ],
    },
    failing: [],
  };
}

export interface AdminMock {
  data: MockData;
  calls: Call[];
  /** Calls whose method is not GET, among /api/admin/**. */
  writes: () => Call[];
  count: (method: string, path: string) => number;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Installs the routes; `over` replaces parts of the default data. Call before `page.goto`. */
export async function mockAdmin(page: Page, over: Partial<MockData> = {}): Promise<AdminMock> {
  const data: MockData = { ...defaultData(), ...over };
  const calls: Call[] = [];
  await page.route("**/api/auth/me", (route) => json(route, 200, { email: "owner@example.com" }));
  await page.route("**/api/admin/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/admin\//, "");
    calls.push({ method: req.method(), path });
    if (data.failing.includes(path)) return json(route, 500, { error: "Server trouble" });
    if (path === "me") return json(route, 200, { email: "owner@example.com", userId: "u-owner", owner: true });
    if (path === "people") return json(route, 200, data.people);
    if (path === "orders") return json(route, 200, data.orders);
    if (path === "settings")
      return json(route, 200, { userCapUsd: 20, orderCapUsd: 20, updatedAt: null, source: "defaults" });
    if (path === "admins") return json(route, 200, { owner: "owner@example.com", admins: [] });
    if (path === "catalog") return json(route, 200, { books: data.catalog, source: "database" });
    if (path === "support") return json(route, 200, data.support);
    const thread = /^support\/(.+)$/.exec(path);
    if (thread) {
      const s = data.support.find((t) => (t as { id: string }).id === thread[1]);
      if (!s) return json(route, 404, { error: "not found" });
      return json(route, 200, {
        ...(s as object),
        readerUrl: null,
        pdfUrl: null,
        entries: [
          { id: "e1", at: "2026-12-01T09:00:00.000Z", kind: "customer", author: null, body: "The picture is blank." },
        ],
      });
    }
    const costs = /^books\/([^/]+)\/costs$/.exec(path);
    if (costs) return json(route, 200, data.costs[decodeURIComponent(costs[1] ?? "")] ?? []);
    const books = /^people\/([^/]+)\/books$/.exec(path);
    if (books) return json(route, 200, []);
    return json(route, 404, { error: "not found" });
  });
  // The stepper probes the book bundle; answer a minimal book and keep the request on localhost.
  await page.route("**/books/*/book.json", (route) => json(route, 200, { pages: [{}] }));
  return {
    data,
    calls,
    writes: () => calls.filter((c) => c.method !== "GET"),
    count: (method, p) => calls.filter((c) => c.method === method && c.path === p).length,
  };
}
