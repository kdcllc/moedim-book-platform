// Frozen ports of the hosted family-book API. Every other module builds against these names.
// Existing members keep their names and shapes; new members may be added. No runtime import of src/ (type-only, via the project reference).

export type {
  ApiError,
  BookRunRequest,
  EstimateView,
  OrderView,
  RunCurrent,
  RunRequest,
  RunView,
  ShareView,
  WizardStep,
} from "../../src/create/api-types.js";

import type {
  BookFamilyProfile,
  BookGlossaryItem,
  BookOutlineItem,
  BookPageSource,
  BookRunRequest,
  BookStep,
  CatalogEntryView,
  ProfileView,
  RunCurrent,
  RunRequest,
  SupportStatus,
  WaitlistRowView,
} from "../../src/create/api-types.js";

export type { CodeStore, LoginCodeRecord, RateRecord, SessionRecord, SessionStore } from "./auth/ports.js";
export type { EmailSender } from "./email/ports.js";

import type { CodeStore, SessionStore } from "./auth/ports.js";

/** The signed-in user. */
export interface Principal {
  userId: string;
  email: string | null;
}

/** A transport-neutral request: the Functions adapter and the tests both build one. */
export interface CoreRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Uint8Array | null;
  remoteHost: string;
}

export interface CoreResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | string | null;
}

/** The family document; its shape is validated by validateFamily (scripts/family/order.mjs). */
export interface FamilyDoc {
  people: unknown[];
  titleLine?: string;
  dedication?: string;
}

export interface RunRecord {
  state: "idle" | "running" | "stopped" | "done" | "failed";
  /** The pipeline's state.json status, e.g. "stopped: spend cap". */
  status: string | null;
  until: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  redoPages: number[] | null;
  capUsd: number | null;
  spentUsd: number;
  error: string | null;
  instanceId: string | null;
  /** The item the run is working on now; absent or null = none. */
  current?: RunCurrent | null;
  /** Book projects: items the newest run could not make, each with a plain reason; absent = none. */
  refused?: Array<{
    stage: "sheets" | "pictures" | "coloring" | "questions";
    page?: number;
    castId?: string;
    reason: string;
  }>;
}

export interface OrderRecord {
  id: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  step: string;
  consent: { adult: true; at: string; termsVersion?: string };
  family: FamilyDoc | null;
  descriptions: Record<string, string>;
  run: RunRecord;
  sheetRedos: Record<string, number>;
  pageRedos: Record<string, number>;
  /** The read-only share link (token in plaintext); absent or null when none exists. Deleting the order deletes it. */
  share?: { token: string; createdAt: string } | null;
  /** The catalog book this order personalizes; absent = "hanukkah". */
  baseBook?: string;
  /** The version of `baseBook` pinned at creation; absent on older orders (see the book-engine design, rule 9). */
  baseBookVersion?: string;
  etag?: string;
}

export interface OrderStore {
  create(o: OrderRecord): Promise<OrderRecord>;
  get(id: string): Promise<OrderRecord | null>;
  /** Optimistic: rejects with ConflictError when o.etag is stale. */
  put(o: OrderRecord): Promise<OrderRecord>;
  delete(id: string): Promise<void>;
  /** Every order of one owner (any run state). */
  listByOwner(ownerId: string): Promise<OrderRecord[]>;
  /** The order whose `share.token` equals `token`, or null (unknown or revoked). Callers validate the token with SHARE_TOKEN first. */
  findByShareToken(token: string): Promise<OrderRecord | null>;
}

/** `books` holds book projects, pools and versions; its first path segment is the book id, and `deleteOrder` never touches it. */
export type FileArea = "photos" | "work" | "orders" | "pdf" | "books";

export interface StoredFile {
  path: string;
  size: number;
  modifiedAt: string;
  contentType: string;
}

/** `path` is relative, `/`-separated, never absolute, never containing `..`. */
export interface FileStore {
  put(area: FileArea, orderId: string, path: string, bytes: Uint8Array, contentType: string): Promise<StoredFile>;
  get(area: FileArea, orderId: string, path: string): Promise<{ file: StoredFile; bytes: Uint8Array } | null>;
  list(area: FileArea, orderId: string, prefix?: string): Promise<StoredFile[]>;
  delete(area: FileArea, orderId: string, path: string): Promise<void>;
  deleteOrder(orderId: string): Promise<void>;
}

export interface CostEntry {
  orderId: string;
  at: string;
  kind: "claude" | "image";
  model: string | null;
  inputTokens?: number;
  outputTokens?: number;
  images?: number;
  latencyMs: number | null;
  outcome: "ok" | "refused" | "error";
  usd: number;
}

export interface CostLog {
  add(e: CostEntry): Promise<void>;
  listByOrder(orderId: string): Promise<CostEntry[]>;
  /** Sum of `usd` over the given orders' entries; 0 for an empty list. */
  sumByOrders(orderIds: string[]): Promise<number>;
  /**
   * Removes the given orders' entries and resolves to how many were removed; 0 for an empty list. Deleting an order
   * keeps its entries (the spend still counts); a full erase of a person is the one case that removes them.
   */
  deleteByOrders(orderIds: string[]): Promise<number>;
}

/** No names, emails or photos. */
export interface AuditEntry {
  at: string;
  action: string;
  orderId: string | null;
  userHash: string | null;
  /** Support audits only: the thread id (never message text). */
  threadId?: string | null;
  /** Catalog audits only: the book id. */
  bookId?: string | null;
}

export interface AuditLog {
  add(e: AuditEntry): Promise<void>;
}

/** What a person told us about themselves; same fields as the wire `ProfileView`. */
export type ProfileRecord = ProfileView;

/** One signed-in person. `id` is the userId. Kept so the admin portal can list people and their spend. */
export interface AccountRecord {
  id: string;
  email: string | null;
  firstSeen: string;
  lastSeen: string;
  /** Every order the person ever made, including deleted ones (their spend still counts). */
  orderIds: string[];
  /** Replaces the global per-person allowance for this person; null = use the global one. */
  capOverrideUsd: number | null;
  /** Absent or null until the person fills in "About you". */
  profile?: ProfileRecord | null;
  etag?: string;
}

export interface AccountStore {
  get(userId: string): Promise<AccountRecord | null>;
  /** Creates when `a.etag` is absent, else an optimistic replace; ConflictError on a stale etag or a create that already exists. */
  put(a: AccountRecord): Promise<AccountRecord>;
  list(): Promise<AccountRecord[]>;
  /** The account whose `email` matches, ignoring case, or null. Optional: absent = code sign-in is not set up. */
  findByEmail?(email: string): Promise<AccountRecord | null>;
  /** A missing id is not an error. */
  delete(userId: string): Promise<void>;
}

/** The single settings document (id "global"). */
export interface SettingsRecord {
  id: "global";
  userCapUsd: number;
  orderCapUsd: number;
  /** Lower-cased emails (entries containing "@") or exact userIds. The owner (OWNER_EMAIL) is not stored here. */
  admins: string[];
  updatedAt: string;
  updatedBy: string | null;
  etag?: string;
}

export interface SettingsStore {
  get(): Promise<SettingsRecord | null>;
  /** Same create/replace rule as AccountStore.put. */
  put(s: SettingsRecord): Promise<SettingsRecord>;
}

/** One message or internal note in a support thread. `authorId`/`authorEmail` are null for the customer's own messages. */
export interface SupportEntryRecord {
  id: string;
  at: string;
  kind: "customer" | "reply" | "note";
  authorId: string | null;
  authorEmail: string | null;
  body: string;
}

/** One support conversation. `id` matches SUPPORT_THREAD_ID; partitioned by id. */
export interface SupportThreadRecord {
  id: string;
  ownerId: string;
  ownerEmail: string | null;
  subject: string;
  orderId: string | null;
  status: SupportStatus;
  createdAt: string;
  updatedAt: string;
  entries: SupportEntryRecord[];
  customerReadAt: string | null;
  adminReadAt: string | null;
  assignee: string | null;
  etag?: string;
}

export interface SupportStore {
  /** Creates the thread; ConflictError when the id exists. */
  create(t: SupportThreadRecord): Promise<SupportThreadRecord>;
  get(id: string): Promise<SupportThreadRecord | null>;
  /** Optimistic replace: ConflictError on a stale etag, NotFoundError when missing. */
  put(t: SupportThreadRecord): Promise<SupportThreadRecord>;
  listByOwner(ownerId: string): Promise<SupportThreadRecord[]>;
  listAll(): Promise<SupportThreadRecord[]>;
  /** A missing id is not an error. */
  delete(id: string): Promise<void>;
}

/** A catalog entry as stored. */
export interface CatalogRecord extends CatalogEntryView {
  etag?: string;
}

/**
 * The book catalog. Filesystem layout: `catalog/<id>.json` under the store root. Cosmos: container `catalog`,
 * partition `/id`, document id = book id.
 */
export interface CatalogStore {
  /** All entries; null when the store's container or folder is missing. */
  list(): Promise<CatalogRecord[] | null>;
  get(id: string): Promise<CatalogRecord | null>;
  /** Creates a new entry; an entry with that id already there is a ConflictError. */
  create(r: CatalogRecord): Promise<CatalogRecord>;
  /** Creates or replaces; with `ifMatch` a stale etag is a ConflictError. */
  put(r: CatalogRecord, ifMatch?: string): Promise<CatalogRecord>;
  delete(id: string): Promise<void>;
}

export interface BookPageDraft {
  number: number;
  title: string;
  text: string[];
  references: string[];
  questions?: string[];
  source: BookPageSource;
  approved: boolean;
  approvedHash: string | null;
  scene: { prompt: string; alt: string; cast: string[]; forText: string } | null;
  image: { file: string; accepted: boolean; previous: string | null; forText: string } | null;
  coloring: { file: string; previous: string | null; forImage: string } | null;
}

/** The private draft of one book. Filesystem: `books/<id>.json`; Cosmos: container `books`, partition `/id`. */
export interface BookProjectRecord {
  id: string;
  title: string;
  subtitle?: string;
  ages?: string;
  language: "en";
  createdAt: string;
  /** User hash of the creating admin. */
  createdBy: string;
  updatedAt: string;
  step: BookStep;
  brief: { topic: string; passages: string; ages: string; pageCount: number; keyMessage: string; notes: string } | null;
  outline: BookOutlineItem[] | null;
  pages: BookPageDraft[];
  glossary: BookGlossaryItem[];
  style: { imageStyle: string; coloringStyle: string; promptRules: string[] } | null;
  cast: Array<{
    id: string;
    description: string;
    main: boolean;
    sheet: string | null;
    sheetApproved: boolean;
    previousSheet: string | null;
  }>;
  /** The book's own facts for family books (design, "Family profile"); absent or null = none. */
  family?: BookFamilyProfile | null;
  /** Extra picture checks of the book; absent = none. */
  checks?: { lampstand: boolean };
  capUsd: number;
  run: RunRecord;
  published: { version: string; at: string } | null;
  versions: Array<{ version: string; at: string; by: string }>;
  etag?: string;
}

export interface BookProjectStore {
  /** A project with that id already there is a ConflictError. */
  create(b: BookProjectRecord): Promise<BookProjectRecord>;
  get(id: string): Promise<BookProjectRecord | null>;
  /** Optimistic: ConflictError on a stale or missing etag, NotFoundError when the project is gone. */
  put(b: BookProjectRecord): Promise<BookProjectRecord>;
  delete(id: string): Promise<void>;
  /** Every project; empty when the folder or container is missing. */
  list(): Promise<BookProjectRecord[]>;
}

/** One sign-up as stored: the admin view plus the hashed one-time token of the answers step. */
export interface WaitlistRowRecord extends WaitlistRowView {
  /** SHA-256 of the token's secret (never the token); null once used. */
  tokenHash: string | null;
  tokenExpiresAt: string | null;
  etag?: string;
}

/** The visits of one list and variant on one UTC day. */
export interface WaitlistCounterRecord {
  id: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  list_id: string;
  variant: string;
  day: string;
  count: number;
  etag?: string;
}

/**
 * The waiting list. Filesystem layout: `waitlist/<id>.json` under the store root. Cosmos: container `waitlist`,
 * partition `/id`. Row ids are "w-<hash>", counter ids "v-<list>-<variant>-<day>".
 */
export interface WaitlistStore {
  getRow(id: string): Promise<WaitlistRowRecord | null>;
  /** Creates when `r.etag` is absent, else replaces; ConflictError on a stale etag or a create that exists. */
  putRow(r: WaitlistRowRecord): Promise<WaitlistRowRecord>;
  /** Adds 1 to the counter (created on the first visit), retrying on an etag conflict. */
  incrementCounter(c: Omit<WaitlistCounterRecord, "count" | "etag">): Promise<void>;
  /**
   * The rows of one list, newest `submitted_at` first. Without `page`: all of them. `next` is an opaque cursor, null on
   * the last page. Resolves null for a cursor this store did not make.
   */
  listRows(
    listId: string,
    page?: { limit: number; cursor: string | null },
  ): Promise<{ rows: WaitlistRowRecord[]; next: string | null } | null>;
  listCounters(listId: string): Promise<WaitlistCounterRecord[]>;
  /** False when there is no such row. */
  deleteRow(id: string): Promise<boolean>;
}

export interface Stores {
  orders: OrderStore;
  files: FileStore;
  costs: CostLog;
  audit: AuditLog;
  accounts: AccountStore;
  settings: SettingsStore;
  support: SupportStore;
  catalog: CatalogStore;
  books: BookProjectStore;
  /** Login codes and rate windows; absent = /api/auth/* answers 503. */
  codes?: CodeStore;
  /** Sign-in sessions; absent = /api/auth/* answers 503 and nobody is signed in. */
  sessions?: SessionStore;
  /** The waiting list; absent = its routes answer 503 (visits 204). */
  waitlist?: WaitlistStore;
}

export interface Workflow {
  start(orderId: string, req: RunRequest): Promise<{ instanceId: string }>;
  /** Starts a book project's run (the bookRun orchestration). */
  startBook(bookId: string, req: BookRunRequest): Promise<{ instanceId: string }>;
  status(instanceId: string): Promise<"running" | "done" | "failed" | "unknown">;
}

export class ConflictError extends Error {
  constructor(message = "conflict") {
    super(message);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "not found") {
    super(message);
    this.name = "NotFoundError";
  }
}
