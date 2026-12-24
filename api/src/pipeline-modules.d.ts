// Pattern declarations for the untyped .mjs pipeline modules (relative names in `declare module` do not apply: TS7016).
// Shapes follow scripts/family/*.mjs and scripts/create-api/server.mjs; deliberately loose where the pipeline is.

declare module "*/scripts/family/book.mjs" {
  export type RedoSpec = Record<string, true | Set<string> | Set<number>>;
  export interface RunOptions {
    folder?: string;
    dryRun?: boolean;
    orderId?: string;
    cap?: number;
    stopAfter?: "descriptions" | "sheets";
    redo?: string;
    quality?: "low" | "medium" | "high";
  }
  export interface RunDeps {
    repoRoot?: string;
    config?: unknown;
    client?: unknown;
    fetchImpl?: typeof fetch;
    pacer?: unknown;
    sleep?: (ms: number) => Promise<void>;
    log?: (m: string) => void;
    err?: (m: string) => void;
    now?: () => number;
    env?: Record<string, string | undefined>;
    validatorScript?: string;
    buildPdf?: (args: unknown) => Promise<unknown>;
    readerCopies?: unknown;
    /** Called before each item of a per-item step; null = the step just ended (no current item). Absent = no callback. */
    onProgress?: (
      p: {
        step: string;
        index: number;
        total: number;
        label: string;
        itemStartedAt: string;
        avgItemMs: number | null;
      } | null,
    ) => void;
  }
  export interface RunResult {
    exitCode: number;
    orderId: string | null;
    summary: string;
  }
  export interface Estimate {
    expected: number;
    worst: number;
    lines: unknown[];
  }
  export function runFamilyBook(options?: RunOptions, deps?: RunDeps): Promise<RunResult>;
  export function estimateRun(args: {
    family: { people: unknown[] };
    photos: Record<string, unknown[]>;
    foundation: unknown;
    quality?: string;
    model?: string;
    /** The order's base book id (the profile of its book decides the heroes); required. */
    baseBook: string;
  }): Estimate;
  export function parseRedo(text: string | undefined | null, people?: string[] | null): RedoSpec;
}

declare module "*/scripts/family/order.mjs" {
  export interface ValidateResult {
    ok: boolean;
    problems: string[];
  }
  export interface OrderPaths {
    publicDir: string;
    orderDir: string;
    bookFile: string;
    imagesDir: string;
    coloringDir: string;
    workDir: string;
    stateFile: string;
    descriptionsFile: string;
    sheetsDir: string;
    masterImagesDir: string;
    masterColoringDir: string;
    readerCopiesFile: string;
    printDir: string;
    pdfFile: string;
  }
  export const MAX_MEMBERS: number;
  export function validateFamily(value: unknown): ValidateResult;
  export function orderPaths(repoRoot: string, orderId: string): OrderPaths;
  export function readerFileName(kind: "image" | "coloring", masterName: string): string;
  export function personalizedPages(book: unknown): Array<{ number: number; [k: string]: unknown }>;
  export function isChildAge(ageGroup: unknown): boolean;
}

declare module "*/scripts/family/lib.mjs" {
  export function loadConfig(env?: Record<string, string | undefined>): Record<string, any>;
  export function estimateClaudeCost(args?: { inputTokens?: number; outputTokens?: number; model?: string }): number;
  export function estimateImageCost(args?: {
    quality?: string;
    size?: string;
    n?: number;
    inputImages?: number;
  }): number;
}

declare module "*/scripts/family/progress-file.mjs" {
  export const PROGRESS_FILE: string;
  export function writeProgress(
    workDir: string,
    p: {
      step: string;
      index: number;
      total: number;
      label: string;
      itemStartedAt: string;
      avgItemMs: number | null;
    },
  ): void;
  export function clearProgress(workDir: string): void;
  export function readRunCurrent(
    raw: unknown,
    steps: Record<string, string> | null | undefined,
    runStartedAt: string | null | undefined,
  ): {
    step: string;
    index: number;
    total: number;
    label: string;
    itemStartedAt: string;
    avgItemMs: number | null;
  } | null;
}

declare module "*/scripts/create-api/server.mjs" {
  export const MAX_SHEET_REDOS: number;
  export const MAX_PAGE_REDOS: number;
  export const MAX_PHOTO_BYTES: number;
}

declare module "*/scripts/book-paths.mjs" {
  export interface BookPaths {
    id: string;
    publicDir: string;
    bookFile: string;
    imagesDir: string;
    coloringDir: string;
    artDir: string;
    artImagesDir: string;
    artColoringDir: string;
    readerCopiesFile: string;
    storyDir: string;
    pdfFile: string;
  }
  export const DEFAULT_BOOK_ID: string;
  export const BOOK_ID: RegExp;
  export function checkBookId(id: string): string;
  export function bookPaths(repoRoot: string, id?: string): BookPaths;
  export function listBooks(repoRoot: string): string[];
  export function parseBookArg(value: string): { id: string } | { path: string };
}

declare module "*/scripts/book-utils.mjs" {
  export function textHash(page: { text?: string[]; questions?: string[] }): string;
}

declare module "*/scripts/engine/manuscript.mjs" {
  export class ManuscriptError extends Error {
    code: string;
    status: number;
  }
  export function manuscriptToPages(
    bytes: Uint8Array,
    ext: string,
    opts?: { maxWords?: number; startAt?: number; maxBytes?: number; maxUnpacked?: number },
  ): {
    title: string;
    pages: Array<{
      number: number;
      title: string;
      text: string[];
      references: string[];
      questions?: string[];
      source: "upload";
    }>;
  };
}

declare module "*/scripts/engine/run.mjs" {
  export interface BookStageArgs {
    project: Record<string, any>;
    dir: string;
    stage: "outline" | "drafts" | "setup" | "sheets" | "pictures" | "coloring" | "questions";
    pages?: number[];
    cast?: string[];
    redo?: boolean;
    note?: string;
    capUsd?: number;
    runId?: string;
  }
  export interface BookStageDeps {
    config?: Record<string, any>;
    env?: Record<string, string | undefined>;
    log?: (m: string) => void;
    onProgress?: (p: { stage: string; item: unknown; done: number; total: number }) => void;
    /** Called as soon as one item is finished (files written), before the next call. */
    onChange?: (change: Record<string, any>) => Promise<void> | void;
    /** Called after every ledger entry (a call made). */
    onCost?: () => void;
    clients?: { client?: unknown; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; pacer?: unknown };
  }
  export function runBookStage(
    args: BookStageArgs,
    deps: BookStageDeps,
  ): Promise<{
    status: string;
    changes: Record<string, any>;
    spentUsd: number;
    /** Items the stage could not make: a page or a character, with a plain reason. */
    refused?: Array<{
      stage: "sheets" | "pictures" | "coloring" | "questions";
      page?: number;
      castId?: string;
      reason: string;
    }>;
  }>;
}

declare module "*/scripts/validate-book.mjs" {
  export function validateBook(
    book: unknown,
    existing: { has(name: string): boolean },
    opts?: { orderId?: string | null; catalogId?: string | null },
  ): { problems: string[]; warnings: string[]; pages: number; pictures: number; coloring: number };
}
