// Wizard API contract: shared by the local API (Vite dev server), the typed client and the wizard screens.
// Values mirror scripts/family/order.mjs. No Node imports here.

export const ROLES = ["abba", "ima", "savta", "saba", "child"] as const;
export const AGE_GROUPS = ["child-2-5", "child-6-9", "child-10-13", "teen", "adult", "older-adult"] as const;

export type Role = (typeof ROLES)[number];
export type AgeGroup = (typeof AGE_GROUPS)[number];

export const MAX_PEOPLE = 8;
export const MAX_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_TITLE = 80;
export const MAX_DEDICATION = 300;
export const MAX_SHEET_REDOS = 3;
export const MAX_PAGE_REDOS = 2;
export const PERSON_ID = /^[a-z][a-z0-9-]{0,23}$/;
/** A share token: base64url, 32 characters (192 bits) from a CSPRNG, up to 64 allowed. */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

export const WIZARD_STEPS = [
  "start",
  "family",
  "photos",
  "describe",
  "characters",
  "dedication",
  "summary",
  "progress",
  "review",
  "delivery",
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export type PersonMode = "reference" | "described";

export interface PersonInput {
  id: string;
  name: string;
  role: Role;
  ageGroup: AgeGroup;
  mode: PersonMode;
}

export type PhotoSlot = 1 | 2 | 3;

export interface PhotoView {
  n: PhotoSlot;
  url: string;
  bytes: number;
}

export interface PhotoCheckView {
  n: PhotoSlot;
  usable: boolean;
  problems: string[];
}

export type RunState = "idle" | "running" | "stopped" | "done" | "failed";
export type RunUntil = "descriptions" | "sheets" | "book";

/** The item a running pipeline step is working on right now. */
export interface RunCurrent {
  /** Pipeline step key: `photos`, `descriptions`, `sheets`, `scenes`, `pages` or `coloring`. */
  step: string;
  /** The 1-based item now being worked on. */
  index: number;
  /** How many items this step handles in this run (at least 1). */
  total: number;
  /** Plain words for the item: a person's display name, "Page 4", "the cover". */
  label: string;
  /** When work on this item began, ISO 8601. */
  itemStartedAt: string;
  /** Mean duration in ms of the items this step finished in this run; null before the first. */
  avgItemMs: number | null;
}

export interface RunView {
  state: RunState;
  status: string;
  steps: Record<string, string>;
  logTail: string[];
  until: RunUntil | null;
  /** When the current (or last) run was started, ISO 8601; null before the first run. */
  startedAt: string | null;
  /** The pages this run draws again (a page redo); null for a run that is not a page redo. */
  redoPages: number[] | null;
  /** What the run is working on now (an object while running, otherwise null). Both APIs always send it. */
  current?: RunCurrent | null;
}

export interface PageView {
  number: number;
  imageUrl: string | null;
  /** When the shown picture was written (ISO 8601, its file's change time); null when there is none. */
  drawnAt: string | null;
  needsHuman: boolean;
  problems: string[];
  redos: number;
}

/** A read-only share link to the finished book (no sign-in needed to read it). */
export interface ShareView {
  /** The reader path `/?share=<token>` (relative). */
  url: string;
  createdAt: string;
}

export interface OrderView {
  orderId: string;
  step: WizardStep;
  family: {
    people: PersonInput[];
    titleLine: string | null;
    dedication: string | null;
  };
  photos: Record<string, PhotoView[]>;
  checks: Record<string, PhotoCheckView[]> | null;
  descriptions: Record<string, { description: string; edited: boolean }> | null;
  sheets: Record<string, { url: string; mode: PersonMode; redos: number }> | null;
  pages: PageView[] | null;
  /** How many pages of the book get a family picture (the "M" of "N of M pages drawn"); null when unknown. */
  pagesTotal: number | null;
  run: RunView;
  cost: { spentUsd: number; capUsd: number };
  readerUrl: string | null;
  pdfUrl: string | null;
  /** The order's share link; null when none exists. */
  share: ShareView | null;
  /** The catalog book this order personalizes; always set (old orders report "hanukkah"). */
  baseBook: string;
}

export interface EstimateView {
  expectedUsd: number;
  worstUsd: number;
  capUsd: number;
  /** What the person may still spend across all their books, rounded to cents (hosted only). */
  allowanceLeftUsd?: number;
}

export interface RunRequest {
  until: RunUntil;
  redo?: { sheets?: string[]; pages?: number[] };
  capUsd?: number;
}

/**
 * Error body of every failed route. Status 402 (hosted only) means "the person's free allowance is used up";
 * its `error` is written for people and the wizard shows it as is.
 */
export interface ApiError {
  error: string;
  problems?: string[];
}

// Admin API (hosted only)

export interface AdminPerson {
  userId: string;
  email: string | null;
  firstSeen: string;
  lastSeen: string;
  books: number;
  spentUsd: number;
  /** The allowance that applies to this person (override, else the global one). */
  capUsd: number;
  capOverrideUsd: number | null;
  admin: boolean;
  owner: boolean;
}

export interface AdminBook {
  orderId: string;
  createdAt: string;
  updatedAt: string;
  step: string;
  runState: string;
  runStatus: string | null;
  spentUsd: number;
  capUsd: number;
  pdfUrl: string | null;
  readerUrl: string | null;
  deleted: boolean;
}

/** One row of `GET /api/admin/orders`: an `AdminBook` with its owner and base book. */
export interface AdminOrder extends AdminBook {
  ownerId: string;
  ownerEmail: string | null;
  /** The order's base book; "hanukkah" when absent, "" for a deleted order. */
  baseBook: string;
}

export interface AdminCost {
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

export interface AdminSettings {
  userCapUsd: number;
  orderCapUsd: number;
  updatedAt: string | null;
  source: "database" | "defaults";
}

export interface AdminAdmins {
  /** OWNER_EMAIL as set; may be "". */
  owner: string;
  admins: string[];
}

export interface AdminMe {
  email: string | null;
  userId: string;
  owner: boolean;
}

/** GET /api/auth/me: the signed-in person. */
export interface AuthMeView {
  email: string;
}

// ---- Support messaging (see docs/family-book/ux-api.md § Support) ----

export type SupportStatus = "open" | "closed";

export const SUPPORT_SUBJECT_MAX = 120;
export const SUPPORT_BODY_MAX = 4000;
export const SUPPORT_THREAD_ID = /^[a-z0-9]{20,40}$/;

export interface SupportMessageView {
  id: string;
  at: string;
  from: "customer" | "support";
  body: string;
}

export interface SupportThreadSummary {
  id: string;
  subject: string;
  orderId: string | null;
  status: SupportStatus;
  createdAt: string;
  updatedAt: string;
  /** True when support wrote after the customer last read the thread. */
  unread: boolean;
}

export interface SupportThreadView extends SupportThreadSummary {
  messages: SupportMessageView[];
}

export interface AdminSupportThreadSummary {
  id: string;
  subject: string;
  orderId: string | null;
  status: SupportStatus;
  createdAt: string;
  updatedAt: string;
  /** True when the customer wrote after the admins last read the thread. */
  unread: boolean;
  customerEmail: string | null;
  userId: string;
  assignee: string | null;
  messageCount: number;
}

export interface AdminSupportEntry {
  id: string;
  at: string;
  kind: "customer" | "reply" | "note";
  author: string | null;
  body: string;
}

export interface AdminSupportThreadView extends AdminSupportThreadSummary {
  entries: AdminSupportEntry[];
  readerUrl: string | null;
  pdfUrl: string | null;
}

// --- Book catalog ---

export const DEFAULT_BOOK_ID = "hanukkah";
export const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DEFAULT_BOOK_JSON = "/book/book.json";
/** A non-default book's book.json URL is `BOOKS_URL_PREFIX + id + "/book.json"`. */
export const BOOKS_URL_PREFIX = "/books/";

export const CATALOG_STATUSES = ["draft", "published", "hidden"] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

export const CATALOG_TITLE_MAX = 120;
export const CATALOG_SUBTITLE_MAX = 200;
export const CATALOG_AGES_MAX = 40;
export const CATALOG_MAX_ENTRIES = 200;
export const CATALOG_SORT_MAX = 9999;
export const CATALOG_VERSION = /^\d+\.\d+\.\d+$/;
export const CATALOG_LANGUAGE = /^[a-z]{2}(-[A-Z]{2})?$/;

interface CatalogBundle {
  kind: "static";
  bookUrl: string;
}

export interface CatalogEntryView {
  id: string;
  title: string;
  subtitle?: string;
  ages?: string;
  language: string;
  coverImage?: string;
  status: CatalogStatus;
  sortOrder: number;
  version: string;
  personalizable: boolean;
  bundle: CatalogBundle;
  updatedAt: string;
}

export interface CatalogListView {
  books: CatalogEntryView[];
  source: "database" | "built-in";
}

export interface AdminCatalogInput extends Omit<CatalogEntryView, "id" | "updatedAt"> {
  /** When given and different from the stored `updatedAt`, the write answers 409. */
  expectedUpdatedAt?: string;
}

export interface AdminCatalogListView {
  books: CatalogEntryView[];
  source: "database" | "built-in";
}
