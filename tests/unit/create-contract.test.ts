// Keeps the wizard's constants and typed client in step with the pipeline (scripts/family/order.mjs) and the
// local API (scripts/create-api/server.mjs). No network, no files written.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, createApiClient } from "../../src/create/api";
import type { OrderView } from "../../src/create/api-types";
import * as types from "../../src/create/api-types";
import { bootStep, canOpen, historyTarget, pausedWhileRunning, runStep } from "../../src/create/router";
import {
  countsText,
  elapsedMs,
  elapsedText,
  livePictures,
  pageCounts,
  stageLine,
  waitForRun,
} from "../../src/create/run-wait";
import { TERMS_VERSION } from "../../src/create/terms";
import type { StepContext } from "../../src/create/ui";
import { reloadUrl } from "../../src/create/ui";

// @ts-expect-error plain .mjs script, no type declarations
const orderMod = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
// @ts-expect-error plain .mjs script, no type declarations
const serverMod = (await import("../../scripts/create-api/server.mjs")) as Record<string, any>;

// @ts-expect-error plain .mjs script, no type declarations
const bookPathsMod = (await import("../../scripts/book-paths.mjs")) as Record<"DEFAULT_BOOK_ID", string> &
  Record<"BOOK_ID", RegExp>;

describe("book catalog constants match the Node resolver", () => {
  it("DEFAULT_BOOK_ID and BOOK_ID equal scripts/book-paths.mjs", () => {
    expect(types.DEFAULT_BOOK_ID).toBe("hanukkah");
    expect(types.DEFAULT_BOOK_ID).toBe(bookPathsMod.DEFAULT_BOOK_ID);
    expect(types.BOOK_ID.source).toBe(bookPathsMod.BOOK_ID.source);
  });
});

describe("book engine constants", () => {
  it("page limits, upload limits and steps equal the design", () => {
    expect(types.BOOK_MIN_PAGES).toBe(4);
    expect(types.BOOK_MAX_PAGES).toBe(40);
    expect(types.MAX_MANUSCRIPT_BYTES).toBe(5 * 1024 * 1024);
    expect(types.MAX_MANUSCRIPT_UNPACKED_BYTES).toBe(50 * 1024 * 1024);
    expect([...types.BOOK_STEPS]).toEqual(["manuscript", "approve", "setup", "pictures", "publish"]);
    expect([...types.BOOK_STAGES]).toEqual(["outline", "drafts", "setup", "sheets", "pictures", "coloring"]);
    expect(types.CATALOG_VERSION.test("1.0.0")).toBe(true);
    expect(types.CATALOG_VERSION.test("1.0")).toBe(false);
  });

  it("the picture name rule takes hashed and older imported names and nothing else", () => {
    for (const ok of ["p02-1a2b3c4d.jpg", "p02-1a2b3c4d.png", "p00.jpg", "p01-85499b.jpg"])
      expect(types.BOOK_PICTURE_NAME.test(ok), ok).toBe(true);
    for (const bad of [
      "../p.jpg",
      "P1.jpg",
      "a/b.jpg",
      "p1.gif",
      "-p1.jpg",
      "p1.jpg.png",
      ".jpg",
      `${"a".repeat(65)}.jpg`,
    ])
      expect(types.BOOK_PICTURE_NAME.test(bad), bad).toBe(false);
  });
});

describe("book engine route inputs", () => {
  it("each input type carries the design's fields and an optional expectedUpdatedAt", () => {
    const words: types.BookPageWords = { title: "t", text: ["a"], references: ["Esther 4"] };
    const inputs = {
      brief: {
        topic: "",
        passages: "",
        ages: "",
        pageCount: 8,
        keyMessage: "",
        notes: "",
        expectedUpdatedAt: "x",
      } satisfies types.BookBriefInput,
      outline: { outline: [{ number: 0, title: "t", summary: "s", references: [] }] } satisfies types.BookOutlineInput,
      words: { ...words, questions: ["q"], expectedUpdatedAt: "x" } satisfies types.BookPageWordsInput,
      pages: { pages: [{ ...words, number: 0 }, words] } satisfies types.BookPagesInput,
      setup: {
        style: { imageStyle: "a", coloringStyle: "b", promptRules: [] },
        cast: [{ id: "esther", description: "d", main: true }],
        glossary: [{ term: "t", definition: "d" }],
      } satisfies types.BookSetupInput,
      scene: { prompt: "p", alt: "a", cast: ["esther"] } satisfies types.BookSceneInput,
      castApproval: { approved: true } satisfies types.BookCastApprovalInput,
      castSheet: { usePrevious: true } satisfies types.BookCastSheetInput,
      approval: { approved: true, textHash: "h" } satisfies types.BookPageApprovalInput,
      picture: { target: "image", usePrevious: true } satisfies types.BookPictureInput,
      run: { stage: "pictures", redo: false } satisfies types.BookRunRequest,
      publish: { bump: "minor" } satisfies types.BookPublishInput,
      restore: { version: "1.0.0" } satisfies types.BookRestoreInput,
    };
    expect(Object.keys(inputs)).toHaveLength(13);
  });

  it("the glossary uses book.json's term and definition", () => {
    const g: types.BookGlossaryItem = { term: "t", definition: "d" };
    expect(Object.keys(g).sort()).toEqual(["definition", "term"]);
  });
});

describe("wizard constants match the pipeline", () => {
  it("ROLES and AGE_GROUPS equal order.mjs", () => {
    expect([...types.ROLES]).toEqual(orderMod.ROLES);
    expect([...types.AGE_GROUPS]).toEqual(orderMod.AGE_GROUPS);
  });

  it("MAX_* constants equal the documented values", () => {
    expect(types.MAX_PEOPLE).toBe(8);
    expect(types.MAX_PHOTOS).toBe(3);
    expect(types.MAX_PHOTO_BYTES).toBe(5 * 1024 * 1024);
    expect(types.MAX_TITLE).toBe(80);
    expect(types.MAX_DEDICATION).toBe(300);
    expect(types.MAX_SHEET_REDOS).toBe(3);
    expect(types.MAX_PAGE_REDOS).toBe(2);
  });

  it("the redo and photo limits equal the server's", () => {
    expect(types.MAX_SHEET_REDOS).toBe(serverMod.MAX_SHEET_REDOS);
    expect(types.MAX_PAGE_REDOS).toBe(serverMod.MAX_PAGE_REDOS);
    expect(types.MAX_PHOTO_BYTES).toBe(serverMod.MAX_PHOTO_BYTES);
  });

  it("the family limits equal what validateFamily enforces", () => {
    const person = (i: number) => ({
      id: `p${i}`.replace(/\d/g, (d) => String.fromCharCode(97 + Number(d))),
      name: `P${i}`,
      role: "ima",
      ageGroup: "adult",
    });
    const family = (n: number, extra: object = {}) => ({
      consent: true,
      people: Array.from({ length: n }, (_, i) => person(i)),
      ...extra,
    });
    const validate = orderMod.validateFamily as (v: unknown) => { ok: boolean };
    expect(validate(family(types.MAX_PEOPLE)).ok).toBe(true);
    expect(validate(family(types.MAX_PEOPLE + 1)).ok).toBe(false);
    expect(validate(family(1, { titleLine: "x".repeat(types.MAX_TITLE) })).ok).toBe(true);
    expect(validate(family(1, { titleLine: "x".repeat(types.MAX_TITLE + 1) })).ok).toBe(false);
    expect(validate(family(1, { dedication: "x".repeat(types.MAX_DEDICATION) })).ok).toBe(true);
    expect(validate(family(1, { dedication: "x".repeat(types.MAX_DEDICATION + 1) })).ok).toBe(false);
  });

  it("every ROLES and AGE_GROUPS value passes the pipeline's validator, and PERSON_ID matches its rule", () => {
    const validate = orderMod.validateFamily as (v: unknown) => { ok: boolean };
    for (const role of types.ROLES) {
      expect(validate({ consent: true, people: [{ id: "a", name: "A", role, ageGroup: "adult" }] }).ok).toBe(true);
    }
    for (const ageGroup of types.AGE_GROUPS) {
      expect(validate({ consent: true, people: [{ id: "a", name: "A", role: "ima", ageGroup }] }).ok).toBe(true);
    }
    expect(types.PERSON_ID.test("dana-2")).toBe(true);
    expect(types.PERSON_ID.test("2dana")).toBe(false);
    expect(types.PERSON_ID.test("a".repeat(25))).toBe(false);
  });
});

interface Call {
  url: string;
  init: RequestInit;
}

function stub(status = 200, body: unknown = {}): { calls: Call[]; fetch: typeof fetch } {
  const calls: Call[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, fetch: fakeFetch };
}

const header = (c: Call, name: string) => (c.init.headers as Record<string, string> | undefined)?.[name];

describe("createApiClient sends the documented requests", () => {
  const family = {
    people: [
      { id: "dana", name: "Dana", role: "ima" as const, ageGroup: "adult" as const, mode: "reference" as const },
    ],
  };

  it("createOrder: POST /api/orders with consent and adult", async () => {
    const s = stub(201, { orderId: "x" });
    const api = createApiClient({ fetch: s.fetch });
    expect(await api.createOrder()).toEqual({ orderId: "x" });
    expect(s.calls[0]!.url).toBe("/api/orders");
    expect(s.calls[0]!.init.method).toBe("POST");
    expect(header(s.calls[0]!, "content-type")).toBe("application/json");
    expect(JSON.parse(s.calls[0]!.init.body as string)).toEqual({
      consent: true,
      adult: true,
      termsVersion: TERMS_VERSION,
    });
  });

  it("getOrder, getEstimate: GET with no body; ids are URL-encoded", async () => {
    const s = stub();
    const api = createApiClient({ fetch: s.fetch });
    await api.getOrder("a b/c");
    await api.getEstimate("abc");
    expect(s.calls.map((c) => [c.init.method, c.url])).toEqual([
      ["GET", "/api/orders/a%20b%2Fc"],
      ["GET", "/api/orders/abc/estimate"],
    ]);
    expect(s.calls.every((c) => c.init.body === undefined)).toBe(true);
  });

  it("putFamily: PUT .../family with the family as JSON", async () => {
    const s = stub();
    await createApiClient({ fetch: s.fetch }).putFamily("o1", { ...family, titleLine: "T", dedication: null });
    expect(s.calls[0]!.url).toBe("/api/orders/o1/family");
    expect(s.calls[0]!.init.method).toBe("PUT");
    expect(JSON.parse(s.calls[0]!.init.body as string)).toEqual({ ...family, titleLine: "T", dedication: null });
  });

  it("putStep: PUT .../step answers void", async () => {
    const s = stub(204);
    const out = await createApiClient({ fetch: s.fetch }).putStep("o1", "photos");
    expect(out).toBeUndefined();
    expect(s.calls[0]!.url).toBe("/api/orders/o1/step");
    expect(s.calls[0]!.init.method).toBe("PUT");
    expect(JSON.parse(s.calls[0]!.init.body as string)).toEqual({ step: "photos" });
  });

  it("putPhoto and deletePhoto: raw blob with its own content type; DELETE without body", async () => {
    const s = stub();
    const api = createApiClient({ fetch: s.fetch });
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
    await api.putPhoto("o1", "dana", 2, blob);
    await api.deletePhoto("o1", "dana", 2);
    expect(s.calls[0]!.url).toBe("/api/orders/o1/photos/dana/2");
    expect(s.calls[0]!.init.method).toBe("PUT");
    expect(header(s.calls[0]!, "content-type")).toBe("image/jpeg");
    expect(s.calls[0]!.init.body).toBe(blob);
    expect(s.calls[1]!.url).toBe("/api/orders/o1/photos/dana/2");
    expect(s.calls[1]!.init.method).toBe("DELETE");
    expect(s.calls[1]!.init.body).toBeUndefined();
  });

  it("startRun and putDescription send their bodies", async () => {
    const s = stub();
    const api = createApiClient({ fetch: s.fetch });
    await api.startRun("o1", { until: "sheets", redo: { sheets: ["dana"] }, capUsd: 30 });
    await api.putDescription("o1", "dana", "Kind eyes");
    expect(s.calls[0]!.url).toBe("/api/orders/o1/run");
    expect(s.calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(s.calls[0]!.init.body as string)).toEqual({
      until: "sheets",
      redo: { sheets: ["dana"] },
      capUsd: 30,
    });
    expect(s.calls[1]!.url).toBe("/api/orders/o1/descriptions/dana");
    expect(s.calls[1]!.init.method).toBe("PUT");
    expect(JSON.parse(s.calls[1]!.init.body as string)).toEqual({ description: "Kind eyes" });
  });

  it("deleteOrder: DELETE /api/orders/:id", async () => {
    const s = stub(204);
    await createApiClient({ fetch: s.fetch }).deleteOrder("o1");
    expect(s.calls[0]!.url).toBe("/api/orders/o1");
    expect(s.calls[0]!.init.method).toBe("DELETE");
  });

  it("fileUrl, pdfUrl and a custom baseUrl build paths without calling fetch", () => {
    const s = stub();
    const api = createApiClient({ baseUrl: "/x/api", fetch: s.fetch });
    expect(api.fileUrl("o1", "sheets", "dana.png")).toBe("/x/api/orders/o1/files/sheets/dana.png");
    expect(api.pdfUrl("o1")).toBe("/x/api/orders/o1/pdf");
    expect(s.calls).toHaveLength(0);
  });
});

describe("createApiClient errors", () => {
  it("throws ApiRequestError with status, message and problems on a 400", async () => {
    const s = stub(400, { error: "bad family", problems: ["people[0].name: required", "people[1].role: bad"] });
    const err = await createApiClient({ fetch: s.fetch })
      .putFamily("o1", { people: [] })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(400);
    expect(err.error).toBe("bad family");
    expect(err.message).toBe("bad family");
    expect(err.problems).toEqual(["people[0].name: required", "people[1].role: bad"]);
  });

  it("falls back to the status text when the error body is not JSON, with no problems", async () => {
    const fetchHtml = (async () =>
      new Response("<html>oops</html>", { status: 502, statusText: "Bad Gateway" })) as unknown as typeof fetch;
    const err = await createApiClient({ fetch: fetchHtml })
      .getOrder("o1")
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(502);
    expect(err.error).toBe("Bad Gateway");
    expect(err.problems).toEqual([]);
  });

  it("a 404 on delete rejects too (void routes check the status)", async () => {
    const s = stub(404, { error: "not found" });
    const err = await createApiClient({ fetch: s.fetch })
      .deleteOrder("zz")
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(404);
  });
});

describe("waitForRun", () => {
  const order = (state: "running" | "done", orderId = "o1"): OrderView =>
    ({
      orderId,
      step: "progress",
      run: { state, status: state, steps: {}, logTail: [], until: null },
    }) as unknown as OrderView;

  // run-wait.ts calls window.setTimeout; node has no window
  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A context like main.ts builds: `signal` is a getter for the CURRENT step's controller. */
  function makeCtx(getOrder: (id: string) => Promise<OrderView>, start: OrderView) {
    let controller = new AbortController();
    const seen: OrderView[] = [];
    const ctx = {
      api: { getOrder },
      order: start,
      setOrder: (o: OrderView) => {
        seen.push(o);
        ctx.order = o;
      },
      get signal() {
        return controller.signal;
      },
    } as unknown as StepContext & { order: OrderView };
    return {
      ctx,
      seen,
      leaveStep() {
        controller.abort();
        controller = new AbortController();
      },
    };
  }

  it("polls until the run is no longer running and resolves with that order", async () => {
    const answers = [order("running"), order("running"), order("done")];
    const getOrder = vi.fn(async () => answers.shift()!);
    const { ctx, seen } = makeCtx(getOrder, order("running"));
    const ticks: string[] = [];
    const out = await waitForRun(ctx, { intervalMs: 1, onTick: (o) => ticks.push(o.run.state) });
    expect(out.run.state).toBe("done");
    expect(getOrder).toHaveBeenCalledTimes(3);
    expect(ticks).toEqual(["running", "running", "done"]);
    expect(seen).toHaveLength(3);
  });

  it("leaving the step mid-run stops polling, even after the context's signal was swapped", async () => {
    const getOrder = vi.fn(async () => order("running"));
    const { ctx, leaveStep } = makeCtx(getOrder, order("running"));
    const waiting = waitForRun(ctx, { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    const callsBefore = getOrder.mock.calls.length;
    expect(callsBefore).toBeGreaterThan(0);
    leaveStep(); // aborts the old signal and gives the context a fresh one
    const out = await waiting;
    expect(out.run.state).toBe("running"); // the last order seen
    const callsAfter = getOrder.mock.calls.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(getOrder.mock.calls.length).toBe(callsAfter); // no more polling
    expect(callsAfter - callsBefore).toBeLessThanOrEqual(1);
  });

  it("a polling error resolves with the last order and does not throw", async () => {
    let n = 0;
    const getOrder = vi.fn(async () => {
      n += 1;
      if (n === 1) return order("running");
      throw new ApiRequestError(500, "boom");
    });
    const { ctx } = makeCtx(getOrder, order("running"));
    const out = await waitForRun(ctx, { intervalMs: 1 });
    expect(out.orderId).toBe("o1");
    expect(out.run.state).toBe("running");
    expect(getOrder).toHaveBeenCalledTimes(2);
  });

  it("with no order it throws", async () => {
    const { ctx } = makeCtx(async () => order("done"), order("done"));
    (ctx as { order: OrderView | null }).order = null;
    await expect(waitForRun(ctx)).rejects.toThrow("No order yet.");
  });
});

describe("run progress helpers (stage, counts, time, live pictures)", () => {
  const base = (over: Partial<OrderView["run"]> = {}, rest: Partial<OrderView> = {}): OrderView => ({
    orderId: "o1",
    step: "progress",
    family: {
      people: [{ id: "dana", name: "Dana", role: "ima", ageGroup: "adult", mode: "reference" }],
      titleLine: null,
      dedication: null,
    },
    photos: {},
    checks: null,
    descriptions: null,
    sheets: null,
    pages: null,
    pagesTotal: 11,
    run: {
      state: "running",
      status: "running",
      steps: {},
      logTail: [],
      until: "book",
      startedAt: "2026-12-01T10:00:00.000Z",
      redoPages: null,
      ...over,
    },
    cost: { spentUsd: 0, capUsd: 20 },
    readerUrl: null,
    pdfUrl: null,
    share: null,
    baseBook: "hanukkah",
    ...rest,
  });
  const page = (
    number: number,
    imageUrl: string | null,
    drawnAt: string | null = imageUrl ? "2026-12-01T09:00:00.000Z" : null,
  ) => ({ number, imageUrl, drawnAt, needsHuman: false, problems: [], redos: 0 });

  it("stageLine names the first step of this run that is not done, in plain words", () => {
    expect(stageLine(base())).toBe("Now: Checking the photos");
    expect(
      stageLine(
        base({ steps: { photos: "done", descriptions: "done", sheets: "done", plan: "done", scenes: "done" } }),
      ),
    ).toBe("Now: Drawing the pages");
    expect(stageLine(base({ until: "sheets", steps: { photos: "done", descriptions: "done" } }))).toBe(
      "Now: Drawing the characters",
    );
    expect(
      stageLine(base({ until: "descriptions", steps: { photos: "done", descriptions: "done", sheets: "x" } })),
    ).toBe("Now: Finishing up");
  });

  it("pageCounts counts drawn pages of a book run only, when the total is known", () => {
    const pages = [page(0, "/a"), page(3, null), page(4, "/b")];
    expect(pageCounts(base({}, { pages }))).toEqual({ drawn: 2, total: 11, redo: false });
    expect(pageCounts(base({}, { pages: null }))).toEqual({ drawn: 0, total: 11, redo: false });
    expect(pageCounts(base({ until: "sheets" }, { pages }))).toBeNull();
    expect(pageCounts(base({}, { pages, pagesTotal: null }))).toBeNull();
    expect(pageCounts(base({}, { pages, pagesTotal: 0 }))).toBeNull();
    expect(countsText({ drawn: 2, total: 11, redo: false })).toBe("2 of 11 pages drawn");
  });

  it("a page redo counts only the redone pages drawn by this run: never M of M at its start", () => {
    // every page already has its old picture (drawn before the run started at 10:00)
    const old = [page(0, "/c"), page(3, "/p3"), page(4, "/p4")];
    const redo = base({ redoPages: [0, 4] }, { pages: old });
    expect(pageCounts(redo)).toEqual({ drawn: 0, total: 2, redo: true });
    expect(countsText(pageCounts(redo)!)).toBe("0 of 2 pages drawn again");
    expect(livePictures(redo)).toEqual([]);
    // the cover is redrawn at the run's start time exactly (boundary), page 4 not yet; page 3 is not redone
    const later = [
      page(0, "/c2", "2026-12-01T10:00:00.000Z"),
      page(3, "/p3", "2026-12-01T10:01:00.000Z"),
      page(4, null),
    ];
    const mid = base({ redoPages: [0, 4] }, { pages: later });
    expect(pageCounts(mid)).toEqual({ drawn: 1, total: 2, redo: true });
    expect(livePictures(mid).map((p) => p.key)).toEqual(["page-0"]);
    expect(pageCounts(base({ redoPages: [0, 4] }, { pages: [page(0, "/c2", "2026-12-01T09:59:59.999Z")] }))).toEqual({
      drawn: 0,
      total: 2,
      redo: true,
    });
    expect(countsText({ drawn: 0, total: 1, redo: true })).toBe("0 of 1 page drawn again");
    // a redo list on a sheets run is ignored
    expect(pageCounts(base({ until: "sheets", redoPages: [0] }, { pages: later }))).toBeNull();
  });

  it("elapsed time from run.startedAt, in plain words", () => {
    const o = base();
    const t0 = Date.parse("2026-12-01T10:00:00.000Z");
    expect(elapsedMs(o, t0 + 65_000)).toBe(65_000);
    expect(elapsedMs(o, t0 - 5_000)).toBe(0);
    expect(elapsedMs(base({ startedAt: null }), t0)).toBeNull();
    expect(elapsedMs(base({ startedAt: "not a date" }), t0)).toBeNull();
    expect(elapsedText(0)).toBe("Time so far: 0 seconds");
    expect(elapsedText(1_000)).toBe("Time so far: 1 second");
    expect(elapsedText(59_999)).toBe("Time so far: 59 seconds");
    expect(elapsedText(60_000)).toBe("Time so far: 1 min 00 s");
    expect(elapsedText(185_000)).toBe("Time so far: 3 min 05 s");
  });

  it("livePictures: drawn pages for a book run, drawn sheets for a sheets run, none otherwise", () => {
    const pages = [page(0, "/cover"), page(3, null), page(4, "/p4")];
    expect(livePictures(base({}, { pages })).map((p) => [p.key, p.url, p.alt])).toEqual([
      ["page-0", "/cover", "The cover, just drawn"],
      ["page-4", "/p4", "Page 4, just drawn"],
    ]);
    const sheets = { dana: { url: "/s", mode: "reference" as const, redos: 0 } };
    expect(livePictures(base({ until: "sheets" }, { sheets })).map((p) => p.alt)).toEqual(["Dana, just drawn"]);
    expect(livePictures(base({ until: "descriptions" }, { pages, sheets }))).toEqual([]);
  });
});

describe("wizard navigation rules", () => {
  it("canOpen: earlier steps and steps already reached, never the current one", () => {
    expect(canOpen("family", "characters", null)).toBe(true);
    expect(canOpen("characters", "characters", "review")).toBe(false);
    expect(canOpen("dedication", "characters", null)).toBe(false);
    expect(canOpen("dedication", "family", "dedication")).toBe(true);
    expect(canOpen("summary", "family", "dedication")).toBe(false);
  });

  it("bootStep honours a hash up to the furthest step reached, else the saved step", () => {
    expect(bootStep(null, "characters", null)).toBe("characters");
    expect(bootStep("photos", "characters", null)).toBe("photos");
    expect(bootStep("characters", "characters", null)).toBe("characters");
    expect(bootStep("review", "characters", null)).toBe("characters");
    expect(bootStep("review", "family", "review")).toBe("review");
    expect(bootStep("delivery", "family", "review")).toBe("family");
  });

  it("a running run pauses every step but start and the one that shows it", () => {
    expect(runStep("descriptions")).toBe("describe");
    expect(runStep("sheets")).toBe("characters");
    expect(runStep("book")).toBe("progress");
    expect(runStep(null)).toBe("progress");
    const run = { state: "running", until: "book" as const };
    expect(pausedWhileRunning("family", run)).toBe(true);
    expect(pausedWhileRunning("review", run)).toBe(true);
    expect(pausedWhileRunning("progress", run)).toBe(false);
    expect(pausedWhileRunning("start", run)).toBe(false);
    expect(pausedWhileRunning("describe", { state: "running", until: "descriptions" })).toBe(false);
    expect(pausedWhileRunning("family", { state: "done", until: "book" })).toBe(false);
    expect(pausedWhileRunning("family", null)).toBe(false);
  });

  it("historyTarget: a typed or history hash opens only a step the list could open; otherwise stay", () => {
    expect(historyTarget("photos", "characters", null)).toBe("photos"); // earlier
    expect(historyTarget("review", "family", "review")).toBe("review"); // reached
    expect(historyTarget("review", "family", "characters")).toBe("family"); // not reached yet
    expect(historyTarget("delivery", "start", null)).toBe("start"); // nothing reached
    expect(historyTarget("family", "family", null)).toBe("family");
    expect(historyTarget(null, "summary", "summary")).toBe("summary");
  });

  it("reloadUrl adds a fresh r value and keeps the path and the other query values", () => {
    expect(reloadUrl("/api/orders/o1/files/images/page-03.jpg?v=12", 99)).toBe(
      "/api/orders/o1/files/images/page-03.jpg?v=12&r=99",
    );
    expect(reloadUrl("/x.png?r=1", 2)).toBe("/x.png?r=2");
  });
});

// ---------------------------------------------------------------- support messaging
const source = (...p: string[]) => readFileSync(join(__dirname, "..", "..", ...p), "utf8");

describe("support constants: every copy equals src/create/api-types.ts", () => {
  const pick = (text: string, re: RegExp, label: string) => {
    const m = re.exec(text);
    expect(m, `${label} not found`).not.toBeNull();
    return m![1]!;
  };

  it("the contract values are the documented ones", () => {
    expect(types.SUPPORT_SUBJECT_MAX).toBe(120);
    expect(types.SUPPORT_BODY_MAX).toBe(4000);
    expect(String(types.SUPPORT_THREAD_ID)).toBe("/^[a-z0-9]{20,40}$/");
    expect(types.SUPPORT_THREAD_ID.test("a".repeat(20))).toBe(true);
    expect(types.SUPPORT_THREAD_ID.test("a".repeat(40))).toBe(true);
    expect(types.SUPPORT_THREAD_ID.test("a".repeat(19))).toBe(false);
    expect(types.SUPPORT_THREAD_ID.test("a".repeat(41))).toBe(false);
    expect(types.SUPPORT_THREAD_ID.test("A".repeat(30))).toBe(false);
  });

  it("all three THREAD_ID copies (hosted core, hosted fs adapter, local server) are the same pattern", () => {
    const want = String(types.SUPPORT_THREAD_ID);
    expect(
      pick(source("api/src/core/support.ts"), /export const SUPPORT_THREAD_ID = (\/.*\/);/, "core SUPPORT_THREAD_ID"),
    ).toBe(want);
    expect(pick(source("api/src/adapters/fs.ts"), /const THREAD_ID = (\/.*\/);/, "fs THREAD_ID")).toBe(want);
    expect(
      pick(source("scripts/create-api/server.mjs"), /const SUPPORT_THREAD_ID = (\/.*\/);/, "server SUPPORT_THREAD_ID"),
    ).toBe(want);
  });

  it("SUBJECT and BODY maximums, the 200-entry cap, the hourly limit and the 16 KB body are the same in the hosted core and the local server", () => {
    const core = source("api/src/core/support.ts");
    const local = source("scripts/create-api/server.mjs");
    expect(pick(core, /export const SUPPORT_SUBJECT_MAX = (\d+);/, "core subject")).toBe(
      String(types.SUPPORT_SUBJECT_MAX),
    );
    expect(pick(core, /export const SUPPORT_BODY_MAX = (\d+);/, "core body")).toBe(String(types.SUPPORT_BODY_MAX));
    expect(pick(local, /const SUPPORT_SUBJECT_MAX = (\d+);/, "server subject")).toBe(String(types.SUPPORT_SUBJECT_MAX));
    expect(pick(local, /const SUPPORT_BODY_MAX = (\d+);/, "server body")).toBe(String(types.SUPPORT_BODY_MAX));
    for (const name of ["SUPPORT_MAX_ENTRIES", "SUPPORT_HOURLY_LIMIT", "SUPPORT_JSON_BYTES"]) {
      const a = pick(core, new RegExp(`export const ${name} = ([^;]+);`), `core ${name}`);
      const b = pick(local, new RegExp(`const ${name} = ([^;]+);`), `server ${name}`);
      expect(b, name).toBe(a);
    }
    expect(pick(core, /export const SUPPORT_MAX_ENTRIES = (\d+);/, "cap")).toBe("200");
    expect(pick(core, /export const SUPPORT_HOURLY_LIMIT = (\d+);/, "hourly")).toBe("10");
  });
});

describe("createApiClient: the support routes", () => {
  const view = {
    id: "t".repeat(30),
    subject: "S",
    orderId: null,
    status: "open",
    createdAt: "x",
    updatedAt: "x",
    unread: false,
    messages: [],
  };

  it("listSupportThreads GETs /api/support/threads with no body and returns the list", async () => {
    const s = stub(200, []);
    expect(await createApiClient({ fetch: s.fetch }).listSupportThreads()).toEqual([]);
    expect([s.calls[0]!.init.method, s.calls[0]!.url, s.calls[0]!.init.body]).toEqual([
      "GET",
      "/api/support/threads",
      undefined,
    ]);
  });

  it("createSupportThread POSTs the subject and body, and the order id only when given", async () => {
    const s = stub(201, view);
    const api = createApiClient({ fetch: s.fetch });
    await api.createSupportThread({ subject: "S", body: "B" });
    await api.createSupportThread({ subject: "S", body: "B", orderId: "fam-aaaaaaaa" });
    expect(s.calls.map((c) => [c.init.method, c.url])).toEqual([
      ["POST", "/api/support/threads"],
      ["POST", "/api/support/threads"],
    ]);
    expect(JSON.parse(s.calls[0]!.init.body as string)).toEqual({ subject: "S", body: "B" });
    expect(JSON.parse(s.calls[1]!.init.body as string)).toEqual({ subject: "S", body: "B", orderId: "fam-aaaaaaaa" });
    expect(header(s.calls[0]!, "content-type")).toBe("application/json");
  });

  it("get, message, close and reopen use the thread id (URL-encoded) in the documented paths and methods", async () => {
    const s = stub(200, view);
    const api = createApiClient({ fetch: s.fetch });
    await api.getSupportThread("a b");
    await api.postSupportMessage("tid", "Hello");
    await api.closeSupportThread("tid");
    await api.reopenSupportThread("tid");
    expect(s.calls.map((c) => [c.init.method, c.url])).toEqual([
      ["GET", "/api/support/threads/a%20b"],
      ["POST", "/api/support/threads/tid/messages"],
      ["POST", "/api/support/threads/tid/close"],
      ["POST", "/api/support/threads/tid/reopen"],
    ]);
    expect(JSON.parse(s.calls[1]!.init.body as string)).toEqual({ body: "Hello" });
    expect(s.calls[2]!.init.body).toBeUndefined();
    expect(s.calls[3]!.init.body).toBeUndefined();
  });

  it("a 429 and a 409 from the server arrive as ApiRequestError with the status and the server's words", async () => {
    for (const [status, error] of [
      [429, "too many messages; try again later"],
      [409, "this conversation is full; start a new one"],
    ] as const) {
      const s = stub(status, { error });
      const err = await createApiClient({ fetch: s.fetch })
        .postSupportMessage("tid", "x")
        .catch((e) => e);
      expect(err).toBeInstanceOf(ApiRequestError);
      expect(err.status).toBe(status);
      expect(err.message).toContain(error);
    }
  });
});
