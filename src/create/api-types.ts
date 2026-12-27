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

type PersonMode = "reference" | "described";

export interface PersonInput {
  id: string;
  name: string;
  role: Role;
  ageGroup: AgeGroup;
  mode: PersonMode;
}

export type PhotoSlot = 1 | 2 | 3;

interface PhotoView {
  n: PhotoSlot;
  url: string;
  bytes: number;
}

interface PhotoCheckView {
  n: PhotoSlot;
  usable: boolean;
  problems: string[];
}

type RunState = "idle" | "running" | "stopped" | "done" | "failed";
type RunUntil = "descriptions" | "sheets" | "book";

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
  /** From the person's profile; null (and updatesOptIn false) until they fill it in. */
  name: string | null;
  heardFrom: HeardFrom | null;
  place: string | null;
  updatesOptIn: boolean;
}

/** DELETE /api/admin/people/{userId}: the typed email that confirms a full erase. */
export interface AdminPersonDeleteInput {
  confirmEmail: string;
}

/** What a full erase removed. */
export interface AdminPersonDeleteResult {
  userId: string;
  orders: number;
  threads: number;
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
  profile: ProfileView | null;
  /** True exactly when `profile` is null or its name is empty. */
  needsProfile: boolean;
}

// ---- Profile ("About you"; see docs/family-book/ux-api.md § Sign-in) ----

export const HEARD_FROM = ["friend", "congregation", "moedim", "search", "other"] as const;
export type HeardFrom = (typeof HEARD_FROM)[number];

export const HEARD_FROM_LABELS: Record<HeardFrom, string> = {
  friend: "Friend or family",
  congregation: "My congregation",
  moedim: "moedim.dev",
  search: "A web search",
  other: "Other",
};

export const PROFILE_NAME_MAX = 80;
export const PROFILE_PLACE_MAX = 80;

export interface ProfileView {
  name: string;
  heardFrom: HeardFrom | null;
  place: string | null;
  updatesOptIn: boolean;
  updatedAt: string;
}

/** PUT /api/auth/profile. Absent: heardFrom null, place null, updatesOptIn false. */
export interface ProfileInput {
  name: string;
  heardFrom?: HeardFrom | null;
  place?: string | null;
  updatesOptIn?: boolean;
}

// ---- Support messaging (see docs/family-book/ux-api.md § Support) ----

export type SupportStatus = "open" | "closed";

export const SUPPORT_SUBJECT_MAX = 120;
export const SUPPORT_BODY_MAX = 4000;
export const SUPPORT_THREAD_ID = /^[a-z0-9]{20,40}$/;

interface SupportMessageView {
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

/** `static`: files of the site (`/book/book.json`, `/books/<id>/book.json`); `stored`: `/api/books/<id>/book.json`. */
interface CatalogBundle {
  kind: "static" | "stored";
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

// --- Book engine (design: _memory/work/goals/book-engine/design.md; contract: docs/family-book/book-engine.md) ---

export const BOOK_STEPS = ["manuscript", "approve", "setup", "pictures", "publish"] as const;
export type BookStep = (typeof BOOK_STEPS)[number];
export const BOOK_STAGES = ["outline", "drafts", "setup", "sheets", "pictures", "coloring"] as const;
// BOOK_STAGES is pinned by tests/unit/create-contract.test.ts:46, so the questions stage is added in the type.
export type BookStage = (typeof BOOK_STAGES)[number] | "questions";
const BOOK_PAGE_SOURCES = ["upload", "draft", "admin", "import"] as const;
export type BookPageSource = (typeof BOOK_PAGE_SOURCES)[number];
type BookPictureTarget = "image" | "coloring";

export const BOOK_MIN_PAGES = 4;
export const BOOK_MAX_PAGES = 40;
export const BOOK_TEXT_PARAGRAPHS_MAX = 20;
export const BOOK_PARAGRAPH_MAX = 2000;
export const BOOK_PAGE_TITLE_MAX = 120;
export const BOOK_REFERENCE_MAX = 80;
export const BOOK_REFERENCES_MAX = 12;
export const BOOK_QUESTION_MAX = 300;
export const BOOK_QUESTIONS_MAX = 6;
export const BOOK_BRIEF_FIELD_MAX = 1000;
export const BOOK_SUMMARY_MAX = 600;
export const BOOK_PROMPT_MAX = 4000;
export const BOOK_ALT_MAX = 400;
export const BOOK_CAST_MAX = 12;
export const BOOK_CAST_ID = /^[a-z][a-z0-9-]{0,23}$/;
export const BOOK_CAST_DESCRIPTION_MAX = 1000;
export const BOOK_GLOSSARY_MAX = 60;
export const BOOK_TERM_MAX = 80;
export const BOOK_DEFINITION_MAX = 600;
export const BOOK_NOTE_MAX = 500;
/** One style rule, and how many a book may have. */
export const BOOK_RULE_MAX = 1000;
export const BOOK_RULES_MAX = 20;
/** The family profile of a book (design, "Family profile"): its own facts for the family-book prompts. */
export const BOOK_FAMILY_SETTING_MAX = 300;
export const BOOK_FAMILY_CLOTHING_MAX = 500;
export const BOOK_FAMILY_HEROES_MAX = 12;
export const BOOK_FAMILY_NOTES_MAX = 10;
export const BOOK_FAMILY_NOTE_MAX = 300;
export const BOOK_FAMILY_MOUSE_NAME_MAX = 40;
export const BOOK_FAMILY_MOUSE_LOOK_MAX = 300;
/** The cast ids that decide which pages a family book personalizes: the family of the story's time, and the family of today. */
export const BOOK_FAMILY_CAST_IDS = ["family", "modern"] as const;
/** An upload: .docx or .odt, at most 5 MB, at most 50 MB unpacked. */
export const MAX_MANUSCRIPT_BYTES = 5 * 1024 * 1024;
export const MAX_MANUSCRIPT_UNPACKED_BYTES = 50 * 1024 * 1024;
export const MANUSCRIPT_TYPES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
] as const;
/** The only accepted picture name on every route and in every tool (older imported names included). */
export const BOOK_PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;

/** An item a run could not make: a page or a character, with a plain reason. */
export interface BookRefusedItem {
  /** The stage that could not make it. */
  stage: "sheets" | "pictures" | "coloring" | "questions";
  page?: number;
  castId?: string;
  reason: string;
}

export interface BookRunView {
  state: RunState;
  /** E.g. "stopped: spend cap". */
  status: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  spentUsd: number;
  error: string | null;
  current?: RunCurrent | null;
  /** What the newest run could not make; empty when nothing was left out. */
  refused: BookRefusedItem[];
}

export interface BookProjectSummary {
  id: string;
  title: string;
  step: BookStep;
  pages: number;
  /** Version now live for readers; null when never published. */
  publishedVersion: string | null;
  spentUsd: number;
  capUsd: number;
  run: BookRunView;
  updatedAt: string;
}

export interface BookBriefView {
  topic: string;
  passages: string;
  ages: string;
  pageCount: number;
  keyMessage: string;
  notes: string;
}

export interface BookOutlineItem {
  number: number;
  title: string;
  summary: string;
  references: string[];
}

interface BookSceneView {
  prompt: string;
  alt: string;
  cast: string[];
  forText: string;
}

interface BookImageView {
  file: string;
  url: string;
  accepted: boolean;
  previous: string | null;
  /** The picture was made for words that have since changed. */
  stale: boolean;
}

interface BookColoringView {
  file: string;
  url: string;
  previous: string | null;
  /** The coloring page was made for a picture that has since changed. */
  stale: boolean;
}

export interface BookPageView {
  number: number;
  title: string;
  text: string[];
  references: string[];
  questions?: string[];
  source: BookPageSource;
  approved: boolean;
  /** The hash of the page's words now; send it back with an approval. */
  textHash: string;
  scene: BookSceneView | null;
  image: BookImageView | null;
  coloring: BookColoringView | null;
}

export interface BookCastMemberView {
  id: string;
  description: string;
  main: boolean;
  sheetUrl: string | null;
  sheetApproved: boolean;
  previousSheet: string | null;
}

interface BookStyleView {
  imageStyle: string;
  coloringStyle: string;
  promptRules: string[];
}

export interface BookGlossaryItem {
  term: string;
  definition: string;
}

/** The facts a family book of this book needs; the same shape as `family` in book.json. */
export interface BookFamilyProfile {
  setting: string;
  clothing: string;
  /** Cast ids shown with a face. */
  heroes: string[];
  notes: string[];
  mouse: { name: string; look: string };
}

/** Whether the book can be made into family books, and which pages show the family. */
export interface BookFamilyReadiness {
  ready: boolean;
  /** Pages whose scene has the cast id `family` or `modern`. */
  pages: number[];
  /** Why it is not ready; null when it is. */
  reason: string | null;
}

/** Extra picture checks a book opts into; the same shape as `checks` in book.json. */
export interface BookChecks {
  /** Count the Temple lampstand's seven branches and keep the lampstand rules in family books. */
  lampstand: boolean;
}

interface BookVersionView {
  version: string;
  at: string;
  by: string;
}

export interface BookProjectView {
  id: string;
  title: string;
  subtitle?: string;
  ages?: string;
  language: string;
  step: BookStep;
  brief: BookBriefView | null;
  outline: BookOutlineItem[] | null;
  pages: BookPageView[];
  glossary: BookGlossaryItem[];
  style: BookStyleView | null;
  cast: BookCastMemberView[];
  family: BookFamilyProfile | null;
  familyReadiness: BookFamilyReadiness;
  checks: BookChecks;
  /** Every page approved for its current words. */
  locked: boolean;
  capUsd: number;
  spentUsd: number;
  run: BookRunView;
  published: { version: string; at: string } | null;
  versions: BookVersionView[];
  createdAt: string;
  updatedAt: string;
}

export interface BookProjectCreate {
  id: string;
  title: string;
  subtitle?: string;
  ages?: string;
}

export interface BookProjectUpdate {
  title?: string;
  subtitle?: string;
  ages?: string;
  /** Above 0 and at most the admin cap limit. */
  capUsd?: number;
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/brief`. */
export interface BookBriefInput extends BookBriefView {
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/outline`. */
export interface BookOutlineInput {
  outline: BookOutlineItem[];
  expectedUpdatedAt?: string;
}

/** What an admin edits on a page: its words. Saving clears that page's approval only. */
export interface BookPageWords {
  title: string;
  text: string[];
  references: string[];
  questions?: string[];
}

/** `PUT /{id}/pages/{n}`. */
export interface BookPageWordsInput extends BookPageWords {
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/pages`: the whole list (add, remove, reorder). A page with `number` is an existing one; one without takes a free number. */
export interface BookPagesInput {
  pages: Array<BookPageWords & { number?: number }>;
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/setup`: style, cast, glossary and family profile. */
export interface BookSetupInput {
  style: BookStyleView;
  cast: Array<{ id: string; description: string; main: boolean }>;
  glossary: BookGlossaryItem[];
  /** Absent keeps the profile; null clears it. */
  family?: BookFamilyProfile | null;
  /** Absent keeps it. */
  checks?: BookChecks;
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/pages/{n}/scene`. */
export interface BookSceneInput {
  prompt: string;
  alt: string;
  cast: string[];
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/cast/{castId}/approval`. */
export interface BookCastApprovalInput {
  approved: boolean;
  expectedUpdatedAt?: string;
}

/** `PUT /{id}/cast/{castId}/sheet`: swaps the sheet with the previous one, without spending. */
export interface BookCastSheetInput {
  usePrevious: true;
  expectedUpdatedAt?: string;
}

export interface BookPageApprovalInput {
  approved: boolean;
  /** The page's `textHash`; a stale one is 409. */
  textHash: string;
  expectedUpdatedAt?: string;
}

export interface BookPictureInput {
  target: BookPictureTarget;
  accepted?: boolean;
  usePrevious?: boolean;
  expectedUpdatedAt?: string;
}

export interface BookRunRequest {
  stage: BookStage;
  /**
   * Absent = every item that is missing or stale, never every item.
   * For `questions`: absent = every story page (not the cover, page 0) that has words and no questions;
   * present = exactly those pages (with `redo`, their questions are replaced).
   */
  pages?: number[];
  cast?: string[];
  /** Default false. */
  redo?: boolean;
  note?: string;
  expectedUpdatedAt?: string;
}

/** The reader's query name for a draft preview: `/?preview=<id>`. */
export const BOOK_PREVIEW_PARAM = "preview";

/**
 * The base of an admin-only draft preview; its `book.json` is `<base>book.json`.
 * Pictures come from the existing draft file route: the book-relative `images/<name>` (or `coloring/<name>`) is
 * `/api/admin/projects/<id>/files/images/<name>` (or `.../files/coloring/<name>`).
 * A page with no picture has `image.file` `""` (the reader shows "Picture not drawn yet"), and a page with no
 * coloring page has no `coloring` key.
 */
export function bookPreviewBase(id: string): string {
  return `/api/admin/projects/${encodeURIComponent(id)}/preview/`;
}

export interface BookEstimateView {
  usd: number;
  items: number;
}

export interface BookCheckView {
  ok: boolean;
  problems: string[];
}

export interface BookPublishInput {
  /** Default "patch". */
  bump?: "patch" | "minor";
  expectedUpdatedAt?: string;
}

export interface BookPublishView {
  version: string;
}

export interface BookRestoreInput {
  version: string;
  expectedUpdatedAt?: string;
}

// ---- Waiting list (see docs/family-book/ux-api.md § Waiting list) ----

export const WAITLIST_LISTS = ["family-books-2027"] as const;
export const WAITLIST_DEFAULT_LIST = "family-books-2027";
export const WAITLIST_VARIANTS = ["a", "b"] as const;
export const WAITLIST_DEFAULT_VARIANT = "a";

/** The labels of each multiple-choice question; the label itself is what is sent and stored. */
export const WAITLIST_CHOICES = {
  situation: ["Parent", "Grandparent", "Teacher (congregation or school)", "Buying a gift", "Other"],
  outcome: [
    "Children who know the feasts and Bible stories",
    "Children who see themselves in the story",
    "Reading time together across generations",
    "A keepsake gift",
    "Other",
  ],
  obstacle: [
    "Hard to find Messianic Jewish children's books",
    "Books that don't fit our faith",
    "Too expensive",
    "No time to read or teach",
    "Other",
  ],
  budget: ["Under $15", "$15–29", "$30–49", "$50 or more"],
  format: ["Read on a screen", "Printed book", "Both"],
  language: ["English", "Hebrew", "Russian", "Spanish", "Other"],
  ages: ["Under 3", "3–5", "6–8", "9–12", "13 or older"],
  stories: [
    "Creation",
    "Noah",
    "Abraham and Sarah",
    "Joseph",
    "Moses and the Exodus (Passover)",
    "Ruth",
    "David",
    "Esther (Purim)",
    "Daniel",
    "The Maccabees (Hanukkah)",
    "The life of Yeshua",
    "The feasts (Sukkot, Shavuot, …)",
    "Other",
  ],
} as const;

/** The question of each answer field. Key order is the display order and the CSV order. */
export const WAITLIST_QUESTIONS = {
  situation: "Which best describes you?",
  outcome: "Which outcome do you want most?",
  obstacle: "What has held you back or not worked before?",
  budget: "What would you be happy to spend on one personalized book?",
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  anything_else: "Is there anything else you want us to know?",
  format: "Which format would you want?",
  language: "Which language? (choose any)",
  ages: "How old are the children who would read it? (choose any)",
  stories: "Which Bible stories or topics would you most like? (choose any)",
} as const;

/** Longest accepted values; `other` is for each `<field>_other` text. */
export const WAITLIST_LIMITS = {
  email: 254,
  other: 100,
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  anything_else: 1000,
} as const;

/** `POST /api/waitlist`. */
export interface WaitlistJoinRequest {
  email: string;
  adult: true;
  /** Honeypot: people leave it empty. */
  website?: string;
  list?: string;
  variant?: string;
}

export interface WaitlistJoinResponse {
  token: string;
}

export interface WaitlistAnswers {
  situation: string;
  outcome: string;
  obstacle: string;
  budget: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  anything_else?: string;
  format: string;
  language: string[];
  ages: string[];
  stories: string[];
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  situation_other?: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  outcome_other?: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  obstacle_other?: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  language_other?: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  stories_other?: string;
}

/** `POST /api/waitlist/answers`. */
export interface WaitlistAnswersRequest {
  token: string;
  answers: WaitlistAnswers;
}

/** `POST /api/waitlist/visit`. */
export interface WaitlistVisitRequest {
  list?: string;
  variant?: string;
}

export type WaitlistStage = "email" | "complete";

/** One sign-up as admins see it; a row at stage `email` has no answers. */
export interface WaitlistRowView extends Partial<WaitlistAnswers> {
  id: string;
  email: string;
  stage: WaitlistStage;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  submitted_at: string;
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  list_id: string;
  variant: string;
}

/** `GET /api/admin/waitlist`. */
export interface WaitlistSummaryView {
  // biome-ignore lint/style/useNamingConvention: wire field name fixed by docs/family-book/waitlist.md
  list_id: string;
  visits: { total: number; byDay: { day: string; count: number }[] };
  signups: { email: number; complete: number; total: number };
  /** `signups.total / visits.total`; null when there are no visits. */
  conversion: number | null;
  /** For each multiple-choice field, how many rows picked each choice. */
  counts: { [Field in keyof typeof WAITLIST_CHOICES]: Record<(typeof WAITLIST_CHOICES)[Field][number], number> };
}

/** `GET /api/admin/waitlist/rows`; `next` is the cursor of the following page, null on the last. */
export interface WaitlistRowsView {
  rows: WaitlistRowView[];
  next: string | null;
}
