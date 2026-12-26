// Shared test helpers: temp roots, tiny image bytes, a fake Workflow and a harness around createCoreHandler.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFsStores } from "../src/adapters/fs.js";
import { createCoreHandler } from "../src/core/handler.js";
import type { EmailSender } from "../src/email/ports.js";
import type {
  AuditEntry,
  BookProjectRecord,
  BookRunRequest,
  CatalogRecord,
  CoreRequest,
  CoreResponse,
  OrderRecord,
  RunRequest,
  Stores,
  Workflow,
} from "../src/ports.js";

export const REPO = path.resolve(__dirname, "..", "..");

export const tempRoots: string[] = [];
export function tempRoot(prefix = "fbapi-"): string {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  tempRoots.push(d);
  return d;
}
export function cleanTempRoots(): void {
  for (const d of tempRoots.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const foundation = JSON.parse(
  readFileSync(path.join(REPO, "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
);

/** The version the seeded Hanukkah base book is stored under. */
export const FOUNDATION_VERSION: string = foundation.version;

/**
 * Seeds a published, personalizable `hanukkah` catalog entry and the stored base book (public/book/book.json as
 * `v/<version>/book.json`) straight into a filesystem store root, so an order made on `root` finds its base book.
 */
export function seedHanukkah(root: string): void {
  const v = FOUNDATION_VERSION;
  const entry: CatalogRecord = {
    id: "hanukkah",
    title: "The Story of Hanukkah",
    language: "en",
    status: "published",
    sortOrder: 0,
    version: v,
    personalizable: true,
    bundle: { kind: "stored", bookUrl: "/api/books/hanukkah/book.json" },
    updatedAt: "2026-12-01T12:00:00.000Z",
    etag: "seed",
  };
  mkdirSync(path.join(root, "catalog"), { recursive: true });
  writeFileSync(path.join(root, "catalog", "hanukkah.json"), JSON.stringify(entry));
  const dir = path.join(root, "files", "books", "hanukkah", "v", v);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.json"), JSON.stringify(foundation));
}

/** A valid 1x1 PNG. */
export const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);
/** JPEG magic bytes with filler (enough for the magic-byte check). */
export const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(1)]);

export const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
export const dec = (b: Uint8Array | string | null): string =>
  b === null ? "" : typeof b === "string" ? b : new TextDecoder().decode(b);

/** Invented people, illustrated-only children. */
export const PEOPLE = [
  { id: "ima", name: "Miriam", role: "ima", ageGroup: "adult", mode: "reference" },
  { id: "abba", name: "David", role: "abba", ageGroup: "adult", mode: "described" },
  { id: "ava", name: "Ava", role: "child", ageGroup: "child-6-9", mode: "described" },
];

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: CoreResponse["body"];
  json: any;
}

export interface FakeWorkflow extends Workflow {
  started: Array<{ orderId: string; req: RunRequest }>;
  startedBooks: Array<{ bookId: string; req: BookRunRequest }>;
  statusValue: "running" | "done" | "failed" | "unknown";
  onStart?: (orderId: string, req: RunRequest) => void | Promise<void>;
  failStart?: Error;
}

export interface Harness {
  root: string;
  stores: Stores;
  workflow: FakeWorkflow;
  audits: AuditEntry[];
  errors: unknown[];
  clock: { t: number };
  call(method: string, path: string, opts?: CallOpts): Promise<Reply>;
  /** Makes an order for `who` through the API and returns its id. */
  makeOrder(who?: string): Promise<string>;
  /** Makes an order, saves the family and returns its id. */
  makeFamilyOrder(who?: string): Promise<string>;
  putWork(id: string, name: string, value: unknown): Promise<void>;
}

export interface CallOpts {
  who?: string | null;
  /** The signed-in person's email (sent as x-test-email); omitted = no email. */
  email?: string | null;
  json?: unknown;
  body?: Uint8Array;
  type?: string;
  query?: Record<string, string>;
  remoteHost?: string;
}

/** `email` is the fake support-notice sender (createFakeEmailSender() or a throwing one); omitted = no email. */
export function makeHarness(
  opts: {
    env?: Record<string, string | undefined>;
    wrapStores?: (s: Stores) => Stores;
    email?: EmailSender;
    /** False leaves the catalog and the book storage empty (default: Hanukkah is published and stored). */
    seedBaseBook?: boolean;
  } = {},
): Harness {
  const root = tempRoot();
  if (opts.seedBaseBook !== false) seedHanukkah(root);
  const base = createFsStores(root);
  const audits: AuditEntry[] = [];
  const stores0: Stores = {
    ...base,
    audit: {
      add: async (e) => {
        audits.push(e);
        await base.audit.add(e);
      },
    },
  };
  const stores = opts.wrapStores ? opts.wrapStores(stores0) : stores0;
  const clock = { t: Date.parse("2026-12-01T12:00:00Z") };
  const errors: unknown[] = [];
  const workflow: FakeWorkflow = {
    started: [],
    startedBooks: [],
    statusValue: "running",
    async start(orderId, req) {
      if (workflow.failStart) throw workflow.failStart;
      if (workflow.onStart) await workflow.onStart(orderId, req);
      workflow.started.push({ orderId, req });
      return { instanceId: `${orderId}-inst-${workflow.started.length}` };
    },
    async startBook(bookId, req) {
      workflow.startedBooks.push({ bookId, req });
      return { instanceId: `${bookId}-inst` };
    },
    async status() {
      return workflow.statusValue;
    },
  };
  const handler = createCoreHandler({
    stores,
    workflow,
    env: { FAMILY_ORDER_CAP: "20", ...opts.env },
    now: () => clock.t,
    readPrincipal: (r: CoreRequest) => {
      const u = r.headers["x-test-user"];
      return u ? { userId: u, email: r.headers["x-test-email"] || null } : null;
    },
    onError: (e) => errors.push(e),
    email: opts.email,
  });
  async function call(method: string, p: string, o: CallOpts = {}): Promise<Reply> {
    const who = o.who === undefined ? "alice" : o.who;
    const headers: Record<string, string> = {};
    if (who) headers["x-test-user"] = who;
    if (who && o.email) headers["x-test-email"] = o.email;
    let body: Uint8Array | null = null;
    if (o.json !== undefined) {
      headers["content-type"] = "application/json";
      body = enc(JSON.stringify(o.json));
    }
    if (o.body) body = o.body;
    if (o.type) headers["content-type"] = o.type;
    const r = await handler({
      method,
      path: p,
      query: o.query ?? {},
      headers,
      body,
      remoteHost: o.remoteHost ?? "10.0.0.1",
    });
    let json: any = null;
    if (typeof r.body === "string") {
      try {
        json = JSON.parse(r.body);
      } catch {
        /* not JSON */
      }
    }
    return { status: r.status, headers: r.headers, body: r.body, json };
  }
  const h: Harness = {
    root,
    stores,
    workflow,
    audits,
    errors,
    clock,
    call,
    async makeOrder(who = "alice") {
      const r = await call("POST", "/api/orders", { who, json: { consent: true, adult: true } });
      if (r.status !== 201) throw new Error(`makeOrder: ${r.status}`);
      return r.json.orderId as string;
    },
    async makeFamilyOrder(who = "alice") {
      const id = await h.makeOrder(who);
      const r = await call("PUT", `/api/orders/${id}/family`, {
        who,
        json: { people: PEOPLE, titleLine: "The Test Family" },
      });
      if (r.status !== 200) throw new Error(`family: ${r.status} ${dec(r.body)}`);
      return id;
    },
    async putWork(id, name, value) {
      await stores.files.put("work", id, name, enc(JSON.stringify(value)), "application/json");
    },
  };
  return h;
}

export async function seedOrder(stores: Stores, over: Partial<OrderRecord> & { id: string }): Promise<OrderRecord> {
  const now = "2026-12-01T12:00:00.000Z";
  return stores.orders.create({
    ownerId: "alice",
    createdAt: now,
    updatedAt: now,
    step: "start",
    consent: { adult: true, at: now },
    family: { people: PEOPLE },
    descriptions: {},
    run: {
      state: "idle",
      status: null,
      until: null,
      startedAt: null,
      finishedAt: null,
      redoPages: null,
      capUsd: null,
      spentUsd: 0,
      error: null,
      instanceId: null,
    },
    sheetRedos: {},
    pageRedos: {},
    ...over,
  });
}

/** A catalog entry with valid defaults (published, personalizable, sort 10). */
export function catalogEntry(id = "sample", over: Partial<CatalogRecord> = {}): CatalogRecord {
  return {
    id,
    title: `Book ${id}`,
    language: "en",
    status: "published",
    sortOrder: 10,
    version: "1.0.0",
    personalizable: true,
    bundle: { kind: "static", bookUrl: id === "hanukkah" ? "/book/book.json" : `/books/${id}/book.json` },
    updatedAt: "2026-12-01T12:00:00.000Z",
    ...over,
  };
}

/** Stores one catalog entry through the catalog port (and, when it is personalizable, a stored base book). */
export async function seedCatalog(
  stores: Stores,
  id = "sample",
  over: Partial<CatalogRecord> = {},
): Promise<CatalogRecord> {
  const rec = catalogEntry(id, over);
  // A personalizable book is also stored (as its current version), so an order made on it finds its base book.
  if (rec.personalizable && !(await stores.files.get("books", id, `v/${rec.version}/book.json`)))
    await stores.files.put(
      "books",
      id,
      `v/${rec.version}/book.json`,
      enc(JSON.stringify(foundation)),
      "application/json",
    );
  return stores.catalog.put(rec);
}

/** A book project with valid defaults (a new, empty project at the manuscript step). */
export function bookRecord(id = "purim", over: Partial<BookProjectRecord> = {}): BookProjectRecord {
  const now = "2026-12-01T12:00:00.000Z";
  return {
    id,
    title: `Book ${id}`,
    language: "en",
    createdAt: now,
    createdBy: "hash-admin",
    updatedAt: now,
    step: "manuscript",
    brief: null,
    outline: null,
    pages: [],
    glossary: [],
    style: null,
    cast: [],
    capUsd: 20,
    run: {
      state: "idle",
      status: null,
      until: null,
      startedAt: null,
      finishedAt: null,
      redoPages: null,
      capUsd: null,
      spentUsd: 0,
      error: null,
      instanceId: null,
    },
    published: null,
    versions: [],
    ...over,
  };
}

/** The value, or a failed test when it is missing. */
export function must<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error("expected a value");
  return v;
}
