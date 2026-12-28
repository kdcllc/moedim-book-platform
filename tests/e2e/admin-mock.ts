// Reusable mock of the hosted admin API for the new admin specs: /api/auth/me and /api/admin/** answered from
// synthetic data, plus a call log. Nothing leaves localhost. Synthetic people only.
import type { Page, Route } from "@playwright/test";
import type {
  BookFamilyProfile,
  BookProjectSummary,
  BookProjectView,
  BookRefusedItem,
  BookRunView,
  WaitlistRowView,
  WaitlistSummaryView,
} from "../../src/create/api-types";

interface Call {
  method: string;
  path: string;
}

export interface MockData {
  projects: MockProjects;
  people: unknown[];
  orders: unknown[];
  catalog: unknown[];
  support: unknown[];
  /** The waiting list: `pageSize` rows per page (the cursor is the offset); an id in `gone` answers DELETE with 404. */
  waitlist: { summary: WaitlistSummaryView; rows: WaitlistRowView[]; pageSize: number; gone: string[] };
  costs: Record<string, unknown[]>;
  /** The bodies of the catalog PUTs, in order. */
  catalogWrites: Array<Record<string, unknown>>;
  /** Paths below /api/admin/ (for example "orders") that answer 500. */
  failing: string[];
  /** The next catalog PUT that ticks "personalizable" answers 400 with this reason, once. */
  familiesRefuse: string | null;
  /** The next DELETE of a person or an order answers 409 with this message, once. */
  deleteRefuse: string | null;
  /** The bodies of the person DELETEs, in order. */
  personDeletes: Array<Record<string, unknown>>;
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
  name: null,
  heardFrom: null,
  place: null,
  updatesOptIn: false,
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
    projects: newProjects(),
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
    waitlist: waitlistData(),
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
    catalogWrites: [],
    familiesRefuse: null,
    deleteRefuse: null,
    personDeletes: [],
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
  await page.route("**/api/admin/**", async (route) => {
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
    if (req.method() === "DELETE" && /^(people|orders)\/[^/]+$/.test(path)) return answerDelete(route, path, data);
    const cat = /^catalog\/([^/]+)$/.exec(path);
    if (cat && req.method() === "PUT") {
      const id = decodeURIComponent(cat[1] ?? "");
      const sentBody = jsonBody(route);
      data.catalogWrites.push(sentBody);
      if (sentBody.personalizable === true && data.familiesRefuse) {
        const reason = data.familiesRefuse;
        data.familiesRefuse = null;
        return json(route, 400, { error: reason });
      }
      const { expectedUpdatedAt: _e, ...rest } = sentBody;
      const saved = { ...rest, id, updatedAt: "2026-12-03T10:00:00.000Z" };
      data.catalog = [...data.catalog.filter((b) => (b as { id: string }).id !== id), saved];
      return json(route, 200, saved);
    }
    if (path === "support") return json(route, 200, data.support);
    if (path === "waitlist" || path.startsWith("waitlist/")) return answerWaitlist(route, path, data.waitlist);
    if (await answerProject(route, path, data.projects)) return;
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

function waitlistData(): MockData["waitlist"] {
  const signup = (n: number, over: Partial<WaitlistRowView> = {}): WaitlistRowView => ({
    id: `w-${n}`,
    // biome-ignore lint/style/useNamingConvention: wire field name
    list_id: "family-books-2027",
    email: `signup${n}@example.com`,
    stage: "email",
    // biome-ignore lint/style/useNamingConvention: wire field name
    submitted_at: `2026-12-0${n}T09:00:00.000Z`,
    variant: "a",
    ...over,
  });
  const counts = {
    // biome-ignore lint/style/useNamingConvention: choice labels are the wire keys
    situation: { Parent: 2, Grandparent: 1 },
    outcome: {},
    obstacle: {},
    budget: {},
    format: {},
    language: {},
    ages: {},
    stories: {},
  } as unknown as WaitlistSummaryView["counts"];
  return {
    summary: {
      // biome-ignore lint/style/useNamingConvention: wire field name
      list_id: "family-books-2027",
      visits: {
        total: 12,
        byDay: [
          { day: "2026-12-01", count: 5 },
          { day: "2026-12-02", count: 7 },
        ],
      },
      signups: { email: 2, complete: 1, total: 3 },
      conversion: 0.25,
      counts,
    },
    rows: [signup(1, { stage: "complete", situation: "Parent" }), signup(2), signup(3, { variant: "b" })],
    pageSize: 2,
    gone: [],
  };
}

/** GET /api/admin/waitlist, /rows and /export.csv, and DELETE /api/admin/waitlist/{id}, as ux-api.md. */
function answerWaitlist(route: Route, path: string, list: MockData["waitlist"]): Promise<void> {
  if (path === "waitlist") return json(route, 200, list.summary);
  if (path === "waitlist/export.csv")
    return route.fulfill({ status: 200, contentType: "text/csv", body: "email,stage\r\n" });
  if (path === "waitlist/rows") {
    const from = Number(new URL(route.request().url()).searchParams.get("cursor") ?? 0);
    const to = from + list.pageSize;
    return json(route, 200, { rows: list.rows.slice(from, to), next: to < list.rows.length ? String(to) : null });
  }
  const id = path.slice("waitlist/".length);
  const found = list.rows.find((r) => r.id === id);
  if (route.request().method() !== "DELETE" || !found) return json(route, 404, { error: "not found" });
  list.rows = list.rows.filter((r) => r !== found);
  list.summary.signups.total -= 1;
  list.summary.signups[found.stage] -= 1;
  if (list.gone.includes(id)) return json(route, 404, { error: "not found" });
  return route.fulfill({ status: 204 });
}

/** DELETE /api/admin/orders/{id} (204) and /api/admin/people/{userId} (the typed email must match), as ux-api.md. */
function answerDelete(route: Route, path: string, data: MockData): Promise<void> {
  const [kind, id] = path.split("/") as [string, string];
  if (data.deleteRefuse) {
    const error = data.deleteRefuse;
    data.deleteRefuse = null;
    return json(route, 409, { error });
  }
  if (kind === "orders") {
    const all = data.orders as Array<{ orderId: string; deleted: boolean }>;
    const found = all.find((o) => o.orderId === id);
    if (!found) return json(route, 404, { error: "unknown order" });
    data.orders = all.filter((o) => o !== found);
    return route.fulfill({ status: 204 });
  }
  const body = jsonBody(route);
  data.personDeletes.push(body);
  const people = data.people as Array<{ userId: string; email: string; books: number }>;
  const who = people.find((p) => p.userId === id);
  if (!who) return json(route, 404, { error: "unknown person" });
  if (
    String(body.confirmEmail ?? "")
      .trim()
      .toLowerCase() !== who.email.toLowerCase()
  )
    return json(route, 400, { error: "the email does not match this person" });
  data.people = people.filter((p) => p !== who);
  return json(route, 200, { userId: id, orders: who.books, threads: 0 });
}

// --- book projects (the engine's /api/admin/projects routes), kept in memory ---

/** The words of a page as the mock keeps them. */
interface MockPage {
  number: number;
  title: string;
  text: string[];
  references: string[];
  questions?: string[];
  approvedHash: string | null;
  scene?: { prompt: string; alt: string; cast: string[] };
  image?: { file: string; accepted: boolean; previous: string | null; forText: string };
  coloring?: { file: string; previous: string | null; forImage: string };
}

export interface MockCast {
  id: string;
  description: string;
  main: boolean;
  sheet: string | null;
  approved: boolean;
  previous: string | null;
}

export interface MockProject {
  id: string;
  title: string;
  subtitle?: string;
  brief: BookProjectView["brief"];
  outline: BookProjectView["outline"];
  pages: MockPage[];
  /** Bumped by every write, so a stale `expectedUpdatedAt` can be told apart. */
  rev: number;
  run: BookRunView;
  /** What a running job does on the GETs that follow: each entry is one poll; the last one ends the job. */
  plan: Array<(p: MockProject) => void>;
  published: { version: string; at: string } | null;
  spentUsd: number;
  style: BookProjectView["style"];
  cast: MockCast[];
  capUsd: number;
  versions: Array<{ version: string; at: string; by: string }>;
  /** Counts the files made, so every file name is new. */
  made: number;
  /** The family profile the admin saved; absent = none. */
  family?: BookFamilyProfile | null;
  /** The picture checks the admin saved; absent = none. */
  checks?: { lampstand: boolean };
  /** The step the API stored; when set it replaces the step worked out from the pages (a stored step can lag behind). */
  step?: BookProjectView["step"];
}

export interface MockProjects {
  items: MockProject[];
  /** Book ids a project can be made from (a published version exists). */
  publishedIds: string[];
  /** The next write answers 409 "the book changed ..." once. */
  conflictNext: boolean;
  /** The next job ends failed. */
  failRun: boolean;
  /** The next picture run cannot draw these pages (they get a refused item with a reason). */
  refusePages: number[];
  /** The next sheets run cannot draw these characters. */
  refuseCast: string[];
  /** A write is applied at once but answers this many ms later. */
  delayMs: number;
  /** The next run start answers 409 "the spending limit ..." once. */
  capRefuseNext: boolean;
  /** The next picture or sheet run makes this many items, then stops at the spending limit (null: no limit). */
  capItems: number | null;
  /** Draft files whose path holds one of these answer 404 until the request has an `r` query (a Reload). */
  failFiles: string[];
  /** Every request to /api/admin/projects, in order, with its JSON body. */
  calls: Array<{ method: string; path: string; body: unknown }>;
}

export function newProjects(): MockProjects {
  return {
    items: [],
    publishedIds: [],
    conflictNext: false,
    failRun: false,
    refusePages: [],
    refuseCast: [],
    delayMs: 0,
    capItems: null,
    capRefuseNext: false,
    failFiles: [],
    calls: [],
  };
}

const hashOf = (p: MockPage): string => JSON.stringify([p.title, p.text, p.references, p.questions ?? []]);
const stamp = (rev: number): string =>
  `2026-12-02T10:${String(Math.floor(rev / 60)).padStart(2, "0")}:${String(rev % 60).padStart(2, "0")}.000Z`;
const idleRun = (): BookRunView => ({
  state: "idle",
  status: null,
  startedAt: null,
  finishedAt: null,
  spentUsd: 0,
  error: null,
  refused: [],
});

export function mockProject(over: Partial<MockProject> & { id: string }): MockProject {
  return {
    title: over.id,
    brief: null,
    outline: null,
    pages: [],
    rev: 1,
    run: idleRun(),
    plan: [],
    published: null,
    spentUsd: 0,
    style: null,
    cast: [],
    capUsd: 20,
    versions: [],
    made: 0,
    ...over,
  };
}

/** Gives a page a picture made for its words as they are now. */
export function mockPicture(p: MockPage, file: string, accepted = true): MockPage {
  p.image = { file, accepted, previous: null, forText: hashOf(p) };
  return p;
}

/** Gives a page a coloring page made for its picture as it is now. */
export function mockColoring(p: MockPage, file: string): MockPage {
  p.coloring = { file, previous: null, forImage: p.image?.file ?? "" };
  return p;
}

/** A page of synthetic words. */
export const mockPage = (number: number, approved = false): MockPage => {
  const p: MockPage = {
    number,
    title: number === 0 ? "The cover" : `Page ${number} title`,
    text: [`Words of page ${number}.`],
    references: [],
    approvedHash: null,
  };
  if (approved) p.approvedHash = hashOf(p);
  return p;
};

const locked = (m: MockProject): boolean => m.pages.length > 0 && m.pages.every((p) => p.approvedHash === hashOf(p));
const imageIsCurrent = (p: MockPage): boolean => !!p.image && p.image.accepted && p.image.forText === hashOf(p);
const coloringIsCurrent = (p: MockPage): boolean => !!p.coloring && p.coloring.forImage === p.image?.file;
const picturesDone = (m: MockProject): boolean =>
  m.pages.every((p) => p.scene && imageIsCurrent(p) && (p.number === 0 || coloringIsCurrent(p)));
const stepOf = (m: MockProject): BookProjectView["step"] => {
  if (m.step) return m.step;
  if (!m.pages.some((p) => p.number !== 0)) return "manuscript";
  if (!locked(m)) return "approve";
  if (!m.style || m.cast.some((c) => c.main && !c.approved)) return "setup";
  return picturesDone(m) ? "publish" : "pictures";
};
const fileUrl = (m: MockProject, kind: "images" | "coloring" | "sheets", file: string): string =>
  `/api/admin/projects/${m.id}/files/draft/${kind}/${file}`;

/** Ready for families: a profile, and a page whose scene has the character "family" or "modern". */
function readiness(m: MockProject): BookProjectView["familyReadiness"] {
  const pages = m.pages.filter((p) => p.scene?.cast.some((c) => c === "family" || c === "modern")).map((p) => p.number);
  const missing = [
    ...(m.family || m.id === "hanukkah" ? [] : ["the book has no family profile"]),
    ...(pages.length ? [] : ['no page shows a family: put the character "family" or "modern" in the scene of a page']),
  ];
  return { ready: missing.length === 0, pages, reason: missing.length ? missing.join("; ") : null };
}

function viewOf(m: MockProject): BookProjectView {
  return {
    id: m.id,
    title: m.title,
    ...(m.subtitle ? { subtitle: m.subtitle } : {}),
    language: "en",
    step: stepOf(m),
    brief: m.brief,
    outline: m.outline,
    pages: m.pages.map((p) => ({
      number: p.number,
      title: p.title,
      text: p.text,
      references: p.references,
      ...(p.questions ? { questions: p.questions } : {}),
      source: "draft",
      approved: p.approvedHash === hashOf(p),
      textHash: hashOf(p),
      scene: p.scene ? { ...p.scene, forText: hashOf(p) } : null,
      image: p.image
        ? {
            file: p.image.file,
            url: fileUrl(m, "images", p.image.file),
            accepted: p.image.accepted,
            previous: p.image.previous,
            stale: p.image.forText !== hashOf(p),
          }
        : null,
      coloring: p.coloring
        ? {
            file: p.coloring.file,
            url: fileUrl(m, "coloring", p.coloring.file),
            previous: p.coloring.previous,
            stale: p.coloring.forImage !== p.image?.file,
          }
        : null,
    })),
    glossary: [],
    style: m.style,
    cast: m.cast.map((c) => ({
      id: c.id,
      description: c.description,
      main: c.main,
      sheetUrl: c.sheet ? fileUrl(m, "sheets", c.sheet) : null,
      sheetApproved: !!c.sheet && c.approved,
      previousSheet: c.previous,
    })),
    family: m.family ?? null,
    familyReadiness: readiness(m),
    checks: m.checks ?? { lampstand: false },
    locked: locked(m),
    capUsd: m.capUsd,
    spentUsd: m.spentUsd,
    run: m.run,
    published: m.published,
    versions: m.versions,
    createdAt: stamp(0),
    updatedAt: stamp(m.rev),
  };
}

const summaryOf = (m: MockProject): BookProjectSummary => ({
  id: m.id,
  title: m.title,
  step: stepOf(m),
  pages: m.pages.length,
  publishedVersion: m.published?.version ?? null,
  spentUsd: m.spentUsd,
  capUsd: m.capUsd,
  run: m.run,
  updatedAt: stamp(m.rev),
});

const OUTLINE_TITLES = ["The oil", "The lamp", "The night", "The light"];

/** Starts a job: the plan is what the next polls show. */
function startJob(
  m: MockProject,
  body: { stage: string; pages?: number[]; redo?: boolean; note?: string },
  fail: boolean,
): void {
  const total =
    body.stage === "outline" ? 1 : body.stage === "drafts" ? (body.pages?.length ?? (m.outline ?? []).length) : 1;
  const running = (index: number): BookRunView => ({
    ...idleRun(),
    state: "running",
    startedAt: stamp(m.rev),
    current: {
      step: body.stage,
      index,
      total,
      label: body.stage === "outline" ? "the outline" : `Page ${index}`,
      itemStartedAt: stamp(m.rev),
      avgItemMs: null,
    },
  });
  m.run = running(1);
  m.plan = [
    (p) => {
      p.run = running(Math.min(2, total));
    },
    (p) => {
      p.rev += 1;
      if (fail) {
        p.run = { ...idleRun(), state: "failed", finishedAt: stamp(p.rev), error: "the model did not answer" };
        return;
      }
      if (body.stage === "outline")
        p.outline = OUTLINE_TITLES.map((title, i) => ({
          number: i,
          title,
          summary: `About ${title}.`,
          references: [],
        }));
      else if (body.stage === "drafts") {
        for (const o of p.outline ?? []) {
          const have = p.pages.find((x) => x.number === o.number);
          if (body.pages && !body.pages.includes(o.number)) continue;
          if (have && !body.redo) continue;
          const text = [body.note ? `Redrafted (${body.note}).` : `Drafted words for ${o.title}.`];
          if (have) {
            have.text = text;
            have.approvedHash = null;
          } else p.pages.push({ number: o.number, title: o.title, text, references: [], approvedHash: null });
        }
        p.pages.sort((a, b) => a.number - b.number);
      }
      p.spentUsd += 0.4;
      p.run = { ...idleRun(), state: "done", finishedAt: stamp(p.rev), spentUsd: 0.4 };
    },
  ];
}

/** What a stage of the new steps works on: the items that are missing or stale, or the named ones. */
function targetsOf(
  m: MockProject,
  stage: string,
  pages: number[] | undefined,
  cast: string[] | undefined,
  redo: boolean,
): string[] {
  const named = <T>(all: T[], key: (x: T) => string, missing: (x: T) => boolean, ask?: string[]) =>
    all.filter((x) => (ask ? ask.includes(key(x)) && (redo || missing(x)) : missing(x))).map(key);
  if (stage === "setup") return m.style && !redo ? [] : ["the setup"];
  if (stage === "sheets")
    return named(
      m.cast,
      (c) => c.id,
      (c) => !c.sheet,
      cast,
    );
  if (stage === "pictures")
    return named(
      m.pages,
      (p) => String(p.number),
      (p) => !p.image || p.image.forText !== hashOf(p),
      pages?.map(String),
    );
  return named(
    m.pages.filter((p) => p.number !== 0 && imageIsCurrent(p)),
    (p) => String(p.number),
    (p) => !p.coloring || p.coloring.forImage !== p.image?.file,
    pages?.map(String),
  );
}

/** The pages the questions stage writes for: story pages without questions, or the named ones. */
function questionTargets(m: MockProject, pages: number[] | undefined, redo: boolean): MockPage[] {
  return m.pages.filter(
    (p) =>
      p.number !== 0 &&
      p.text.length > 0 &&
      (!pages || pages.includes(p.number)) &&
      ((redo && !!pages) || !p.questions?.length),
  );
}

/** A questions run: one poll, then 1-2 questions per page. The words change (approval resets); picture and scene stay. */
function startQuestions(m: MockProject, pages: number[] | undefined, redo: boolean, refuse: number[]): void {
  const targets = questionTargets(m, pages, redo);
  m.run = {
    ...idleRun(),
    state: "running",
    startedAt: stamp(m.rev),
    current: {
      step: "questions",
      index: 1,
      total: targets.length,
      label: "questions",
      itemStartedAt: stamp(m.rev),
      avgItemMs: null,
    },
  };
  m.plan = [
    (p) => {
      const refused: BookRefusedItem[] = [];
      for (const pg of targets) {
        if (refuse.includes(pg.number)) {
          refused.push({ stage: "questions", page: pg.number, reason: "The writer turned this page down." });
          continue;
        }
        const current = pg.image?.forText === hashOf(pg);
        pg.questions = [`What happens on page ${pg.number}?`, `Why does page ${pg.number} matter?`].slice(
          0,
          (pg.number % 2) + 1,
        );
        if (current && pg.image) pg.image.forText = hashOf(pg);
      }
      p.rev += 1;
      p.spentUsd += 0.1;
      p.run = { ...idleRun(), state: "done", finishedAt: stamp(p.rev), spentUsd: 0.1, refused };
    },
  ];
}

/** The draft as the reader's preview gets it: a page without a picture has an empty file. */
function previewOf(m: MockProject): unknown {
  return {
    title: m.title,
    pages: m.pages.map((p) => ({
      number: p.number,
      title: p.title,
      text: p.text,
      ...(p.questions ? { questions: p.questions } : {}),
      image: { file: p.image ? `images/${p.image.file}` : "", alt: p.scene?.alt ?? "" },
    })),
  };
}

/** Starts a job of the setup, sheets, pictures or coloring stage; each polled step makes one more item. */
function startWork(
  m: MockProject,
  body: { stage: string; pages?: number[]; cast?: string[]; redo?: boolean },
  cap: number | null,
  refuse: number[] = [],
  refuseCast: string[] = [],
): void {
  const targets = targetsOf(m, body.stage, body.pages, body.cast, !!body.redo);
  const turnedDown =
    body.stage === "pictures" || body.stage === "coloring"
      ? targets.filter((t) => refuse.includes(Number(t)))
      : body.stage === "sheets"
        ? targets.filter((t) => refuseCast.includes(t))
        : [];
  const doing = (cap === null ? targets : targets.slice(0, cap)).filter((t) => !turnedDown.includes(t));
  const refused: BookRefusedItem[] = turnedDown.map((t) => ({
    stage: body.stage as BookRefusedItem["stage"],
    ...(body.stage === "sheets" ? { castId: t } : { page: Number(t) }),
    reason: "Its description holds a word the image service refuses (blood). Reword it and draw it again.",
  }));
  const running = (index: number): BookRunView => ({
    ...idleRun(),
    state: "running",
    startedAt: stamp(m.rev),
    current: {
      step: body.stage,
      index,
      total: targets.length,
      label: doing[index - 1] ?? "",
      itemStartedAt: stamp(m.rev),
      avgItemMs: null,
    },
  });
  const name = (ext: string): string => `m${++m.made}.${ext}`;
  const make = (key: string): void => {
    if (body.stage === "setup") {
      m.style = {
        imageStyle: "Soft watercolor.",
        coloringStyle: "Clean outlines.",
        promptRules: ["No text in pictures."],
      };
      m.cast = [
        { id: "maya", description: "A girl with a lamp.", main: true, sheet: null, approved: false, previous: null },
        { id: "dov", description: "Her grandfather.", main: false, sheet: null, approved: false, previous: null },
        {
          id: "family",
          description: "An ordinary family of that time.",
          main: false,
          sheet: null,
          approved: false,
          previous: null,
        },
      ];
      for (const p of m.pages)
        p.scene = {
          prompt: `Scene of page ${p.number}.`,
          alt: `Alt of page ${p.number}.`,
          cast: p.number === 1 ? ["maya", "family"] : ["maya"],
        };
    } else if (body.stage === "sheets") {
      const c = m.cast.find((x) => x.id === key);
      if (c) Object.assign(c, { previous: c.sheet, sheet: name("png"), approved: false });
    } else if (body.stage === "pictures") {
      const p = m.pages.find((x) => String(x.number) === key);
      if (p) p.image = { file: name("jpg"), accepted: false, previous: p.image?.file ?? null, forText: hashOf(p) };
    } else {
      const p = m.pages.find((x) => String(x.number) === key);
      if (p?.image) p.coloring = { file: name("png"), previous: p.coloring?.file ?? null, forImage: p.image.file };
    }
  };
  m.run = running(1);
  m.plan = doing.map((key, i) => (p: MockProject) => {
    make(key);
    p.rev += 1;
    p.spentUsd += 0.5;
    p.run = running(Math.min(i + 2, targets.length));
  });
  m.plan.push((p) => {
    p.rev += 1;
    p.run =
      doing.length + turnedDown.length < targets.length
        ? {
            ...idleRun(),
            state: "stopped",
            status: "stopped: spend cap",
            finishedAt: stamp(p.rev),
            spentUsd: doing.length / 2,
          }
        : { ...idleRun(), state: "done", finishedAt: stamp(p.rev), spentUsd: doing.length / 2, refused };
  });
}

const bump = (version: string | undefined, kind: string | undefined): string => {
  const [a = 1, b = 0, c = 0] = (version ?? "").split(".").map(Number);
  if (!version) return "1.0.0";
  return kind === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
};

/** What stops a publish, in the API's words. */
function problemsOf(m: MockProject): string[] {
  const out: string[] = [];
  for (const p of m.pages) {
    if (p.approvedHash !== hashOf(p)) out.push(`page ${p.number}: the words are not approved`);
    if (!p.scene) out.push(`page ${p.number}: no picture scene`);
    if (!p.image) out.push(`page ${p.number}: no picture`);
    else if (!p.image.accepted) out.push(`page ${p.number}: the picture is not accepted`);
    if (p.number !== 0 && !p.coloring) out.push(`page ${p.number}: no coloring page`);
  }
  return out;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const jsonBody = (route: Route): Record<string, unknown> => {
  try {
    return (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Answers a `projects` or `projects/<id>/...` request below /api/admin/; false when the path is not one. */
export async function answerProject(route: Route, path: string, m: MockProjects): Promise<boolean> {
  const hit = /^projects(?:\/([^/]+)(?:\/(.+))?)?$/.exec(path);
  if (!hit) return false;
  await handleProject(route, hit, m);
  return true;
}

async function handleProject(route: Route, hit: RegExpExecArray, m: MockProjects): Promise<void> {
  const req = route.request();
  const method = req.method();
  const id = hit[1] ? decodeURIComponent(hit[1]) : "";
  const rest = hit[2] ?? "";
  const path = hit[0];
  const url = new URL(req.url());
  const body = method === "GET" || rest === "manuscript" ? {} : jsonBody(route);
  m.calls.push({ method, path, body: rest === "manuscript" ? { bytes: req.postDataBuffer()?.length ?? 0 } : body });
  const send = (status: number, data: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: data === null ? "" : JSON.stringify(data) });
  const fail = (status: number, error: string) => send(status, { error });
  if (!id) {
    if (method === "GET") return send(200, m.items.map(summaryOf));
    const b = body as { id: string; title: string; subtitle?: string };
    if (m.items.some((x) => x.id === b.id)) return fail(409, "a book with this id already exists");
    const made = mockProject({ id: b.id, title: b.title, ...(b.subtitle ? { subtitle: b.subtitle } : {}) });
    m.items.push(made);
    return send(201, viewOf(made));
  }
  const rec = m.items.find((x) => x.id === id);
  if (method === "POST" && rest === "from-published") {
    if (rec) return fail(409, "this book already has a project");
    if (!m.publishedIds.includes(id)) return fail(409, "this book has no published version");
    const made = mockProject({
      id,
      pages: [mockPage(0, true), mockPage(1, true), mockPage(2, true)],
      published: { version: "1.0.0", at: stamp(0) },
    });
    m.items.push(made);
    return send(201, viewOf(made));
  }
  if (!rec) return fail(404, "unknown book");
  if (method === "GET" && !rest) {
    const step = rec.plan.shift();
    if (step) step(rec);
    return send(200, viewOf(rec));
  }
  if (method === "GET" && rest === "preview/book.json") return send(200, previewOf(rec));
  if (method === "GET" && rest === "estimate" && url.searchParams.get("stage") === "questions") {
    const asked = url.searchParams.get("pages")?.split(",").map(Number);
    const items = questionTargets(rec, asked, url.searchParams.get("redo") === "true").length;
    return send(200, { usd: items / 100, items });
  }
  if (method === "GET" && rest === "estimate") {
    const stage = url.searchParams.get("stage");
    const asked = url.searchParams.get("pages")?.split(",").map(Number);
    const redo = url.searchParams.get("redo") === "true";
    const outline = rec.outline ?? [];
    const missing = outline.filter((o) => !rec.pages.some((p) => p.number === o.number)).length;
    const named = outline.filter((o) => asked?.includes(o.number)).length;
    const askedCast = url.searchParams.get("cast")?.split(",");
    const items =
      stage === "outline"
        ? 1
        : stage === "drafts"
          ? asked && redo
            ? named
            : missing
          : targetsOf(rec, stage ?? "", asked, askedCast, redo).length;
    return send(200, { usd: Math.round(items * 40) / 100, items });
  }
  if (method === "GET" && rest.startsWith("files/")) {
    if (m.failFiles.some((f) => rest.includes(f)) && !url.searchParams.has("r")) return fail(404, "no such file");
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  }
  if (method === "GET" && rest === "check") {
    const problems = problemsOf(rec);
    return send(200, { ok: problems.length === 0, problems });
  }
  if (method === "DELETE" && !rest) {
    m.items = m.items.filter((x) => x.id !== id);
    return route.fulfill({ status: 204 });
  }
  // Every other route is a write: the stale-write check comes first.
  const expected =
    rest === "manuscript" ? url.searchParams.get("expectedUpdatedAt") : (body.expectedUpdatedAt as string | undefined);
  if (m.conflictNext || (expected !== undefined && expected !== null && expected !== stamp(rec.rev))) {
    m.conflictNext = false;
    return fail(409, "the book changed since you opened it; reload it and try again");
  }
  const words = (b: Record<string, unknown>, number: number, old?: MockPage): MockPage => ({
    number,
    title: String(b.title ?? ""),
    text: (b.text as string[]) ?? [],
    references: (b.references as string[]) ?? [],
    ...(Array.isArray(b.questions) && b.questions.length ? { questions: b.questions as string[] } : {}),
    approvedHash:
      old && old.approvedHash === hashOf(old) && hashOf(words0(b)) === hashOf(old) ? old.approvedHash : null,
    ...(old?.scene ? { scene: old.scene } : {}),
    ...(old?.image ? { image: old.image } : {}),
    ...(old?.coloring ? { coloring: old.coloring } : {}),
  });
  const words0 = (b: Record<string, unknown>): MockPage => ({
    number: 0,
    title: String(b.title ?? ""),
    text: (b.text as string[]) ?? [],
    references: (b.references as string[]) ?? [],
    ...(Array.isArray(b.questions) && b.questions.length ? { questions: b.questions as string[] } : {}),
    approvedHash: null,
  });
  const done = async () => {
    rec.rev += 1;
    if (m.delayMs) await new Promise((r) => setTimeout(r, m.delayMs));
    await send(200, viewOf(rec));
  };
  if (method === "PUT" && !rest) {
    if (typeof body.capUsd === "number") rec.capUsd = body.capUsd;
    return done();
  }
  if (method === "PUT" && rest === "setup") {
    const b = body as { style: MockProject["style"]; cast: Array<{ id: string; description: string; main: boolean }> };
    rec.style = b.style;
    if ("family" in body) rec.family = body.family as BookFamilyProfile | null;
    if ("checks" in body) rec.checks = body.checks as { lampstand: boolean };
    rec.cast = b.cast.map((c) => {
      const old = rec.cast.find((x) => x.id === c.id);
      return { sheet: null, approved: false, previous: null, ...old, ...c };
    });
    return done();
  }
  const pic = /^pages\/(\d+)\/(scene|picture)$/.exec(rest);
  if (method === "PUT" && pic) {
    const page = rec.pages.find((p) => p.number === Number(pic[1]));
    if (!page) return fail(404, "unknown page");
    if (pic[2] === "scene") {
      const b = body as { prompt: string; alt: string; cast: string[] };
      page.scene = { prompt: b.prompt, alt: b.alt, cast: b.cast };
    } else if (body.target === "coloring") {
      const c = page.coloring;
      if (!c?.previous) return fail(409, "there is no earlier coloring page");
      page.coloring = { file: c.previous, previous: c.file, forImage: page.image?.file ?? "" };
    } else {
      const i = page.image;
      if (!i) return fail(409, "there is no picture");
      if (body.usePrevious) {
        if (!i.previous) return fail(409, "there is no earlier picture");
        page.image = { file: i.previous, accepted: false, previous: i.file, forText: hashOf(page) };
      } else if (body.accepted) i.accepted = true;
    }
    return done();
  }
  const castHit = /^cast\/([^/]+)\/(approval|sheet)$/.exec(rest);
  if (method === "PUT" && castHit) {
    const c = rec.cast.find((x) => x.id === decodeURIComponent(castHit[1] ?? ""));
    if (!c) return fail(404, "unknown character");
    if (castHit[2] === "approval") c.approved = !!body.approved;
    else {
      if (!c.previous) return fail(409, "there is no earlier sheet");
      [c.sheet, c.previous, c.approved] = [c.previous, c.sheet, false];
    }
    return done();
  }
  if (method === "POST" && rest === "publish") {
    if (problemsOf(rec).length) return fail(409, "the book cannot be published yet");
    const version = bump(rec.published?.version, body.bump as string | undefined);
    rec.versions.push({ version, at: stamp(rec.rev), by: "owner" });
    rec.published = { version, at: stamp(rec.rev) };
    rec.rev += 1;
    return send(200, { version });
  }
  if (method === "POST" && rest === "restore") {
    const version = String(body.version);
    if (!rec.versions.some((x) => x.version === version)) return fail(404, "no such version");
    rec.published = { version, at: stamp(rec.rev) };
    rec.rev += 1;
    return send(200, { version });
  }
  if (method === "PUT" && rest === "manuscript") {
    rec.pages = [mockPage(0), mockPage(1), mockPage(2), mockPage(3)];
    return done();
  }
  if (method === "PUT" && rest === "brief") {
    rec.brief = body as unknown as MockProject["brief"];
    return done();
  }
  if (method === "PUT" && rest === "outline") {
    rec.outline = (body as { outline: MockProject["outline"] }).outline;
    return done();
  }
  if (method === "PUT" && rest === "pages") {
    const list = (body as { pages: Array<Record<string, unknown>> }).pages;
    let next = 1;
    const taken = new Set(list.map((x) => x.number).filter((n): n is number => typeof n === "number"));
    rec.pages = list.map((x) => {
      if (typeof x.number === "number") {
        const have = rec.pages.find((p) => p.number === x.number);
        return words(x, x.number, have);
      }
      while (taken.has(next) || rec.pages.some((p) => p.number === next)) next++;
      taken.add(next);
      return words(x, next);
    });
    return done();
  }
  const pageHit = /^pages\/(\d+)(?:\/(approval))?$/.exec(rest);
  if (method === "PUT" && pageHit) {
    const page = rec.pages.find((p) => p.number === Number(pageHit[1]));
    if (!page) return fail(404, "unknown page");
    if (pageHit[2]) {
      if (body.textHash !== hashOf(page)) return fail(409, "the words of this page changed; reload the book");
      page.approvedHash = body.approved ? hashOf(page) : null;
    } else rec.pages = rec.pages.map((p) => (p === page ? words(body, page.number, page) : p));
    return done();
  }
  if (method === "POST" && rest === "run") {
    const b = body as { stage: string; pages?: number[]; redo?: boolean; note?: string };
    if (rec.run.state === "running") return fail(409, "a run is already going");
    if (m.capRefuseNext) {
      m.capRefuseNext = false;
      return fail(409, "The spending limit for this book was reached.");
    }
    if (b.stage === "questions") {
      if (questionTargets(rec, b.pages, !!b.redo).length === 0)
        return fail(409, "nothing to do: no item is missing or out of date for this step");
      startQuestions(rec, b.pages, !!b.redo, m.refusePages);
      m.refusePages = [];
      rec.rev += 1;
      return send(202, viewOf(rec));
    }
    const missing = (rec.outline ?? []).filter((o) => !rec.pages.some((p) => p.number === o.number)).length;
    if (b.stage === "drafts" && !b.redo && missing === 0)
      return fail(409, "nothing to do: no item is missing or out of date for this step");
    if (["setup", "sheets", "pictures", "coloring"].includes(b.stage)) {
      const w = b as { stage: string; pages?: number[]; cast?: string[]; redo?: boolean };
      if (targetsOf(rec, w.stage, w.pages, w.cast, !!w.redo).length === 0)
        return fail(409, "nothing to do: no item is missing or out of date for this step");
      if (w.stage === "pictures" && rec.cast.some((c) => c.main && !c.approved))
        return fail(409, "approve the sheet of every main character first");
      startWork(rec, w, m.capItems, m.refusePages, m.refuseCast);
      m.refusePages = [];
      m.refuseCast = [];
      m.capItems = null;
    } else startJob(rec, b, m.failRun);
    m.failRun = false;
    rec.rev += 1;
    return send(202, viewOf(rec));
  }
  return fail(404, "not found");
}
