// The pure helpers of the wizard's support pages (src/create/support.ts) and the support hash routes
// (src/create/router.ts): badge text, unread counting and its silent failures. The thread view's own timers and
// DOM are driven in the browser (tests/e2e/support.create.spec.ts). No network.
import { describe, expect, it, vi } from "vitest";
import type { SupportThreadSummary } from "../../src/create/api-types";
import { supportFromHash, supportHash } from "../../src/create/router";
import { POLL_MS, setBadge, TOO_MANY, unreadCount, unreadLabel } from "../../src/create/support";

const summary = (id: string, unread: boolean): SupportThreadSummary => ({
  id,
  subject: id,
  orderId: null,
  status: "open",
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
  unread,
});
const apiWith = (list: () => Promise<unknown>) =>
  ({ listSupportThreads: vi.fn(list) }) as unknown as Parameters<typeof unreadCount>[0];

/** The few members of a badge element that setBadge touches. */
function fakeBadge() {
  const attrs = new Map<string, string>();
  const el = {
    hidden: true,
    textContent: "stale",
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
  };
  return { el: el as unknown as HTMLElement, raw: el, attrs };
}

describe("unreadLabel", () => {
  it("is singular for one and plural otherwise", () => {
    expect(unreadLabel(1)).toBe("1 unread reply");
    expect(unreadLabel(2)).toBe("2 unread replies");
    expect(unreadLabel(11)).toBe("11 unread replies");
  });
});

describe("unreadCount", () => {
  it("counts the threads with an unread reply", async () => {
    const api = apiWith(async () => [summary("a", true), summary("b", false), summary("c", true)]);
    expect(await unreadCount(api, new AbortController().signal)).toBe(2);
  });

  it("is 0 for no threads and for none unread", async () => {
    expect(
      await unreadCount(
        apiWith(async () => []),
        new AbortController().signal,
      ),
    ).toBe(0);
    expect(
      await unreadCount(
        apiWith(async () => [summary("a", false)]),
        new AbortController().signal,
      ),
    ).toBe(0);
  });

  it("is null, silently, when the request fails or the answer is not a list", async () => {
    expect(
      await unreadCount(
        apiWith(async () => {
          throw new Error("503");
        }),
        new AbortController().signal,
      ),
    ).toBeNull();
    expect(
      await unreadCount(
        apiWith(async () => ({ error: "x" })),
        new AbortController().signal,
      ),
    ).toBeNull();
    expect(
      await unreadCount(
        apiWith(async () => null),
        new AbortController().signal,
      ),
    ).toBeNull();
  });

  it("is null when the view was left (signal aborted) before the answer came", async () => {
    const ac = new AbortController();
    const api = apiWith(async () => {
      ac.abort();
      return [summary("a", true)];
    });
    expect(await unreadCount(api, ac.signal)).toBeNull();
  });
});

describe("setBadge", () => {
  it("shows the number with an image role and a spoken label", () => {
    const b = fakeBadge();
    setBadge(b.el, 3);
    expect(b.raw.hidden).toBe(false);
    expect(b.raw.textContent).toBe("3");
    expect(Object.fromEntries(b.attrs)).toEqual({ role: "img", "aria-label": "3 unread replies" });
    setBadge(b.el, 1);
    expect(b.attrs.get("aria-label")).toBe("1 unread reply");
  });

  it("hides and clears the badge for 0, null and nothing readable", () => {
    for (const n of [0, null, -1, Number.NaN]) {
      const b = fakeBadge();
      b.raw.hidden = false;
      b.attrs.set("role", "img");
      b.attrs.set("aria-label", "old");
      setBadge(b.el, n as number | null);
      expect(b.raw.hidden, String(n)).toBe(true);
      expect(b.raw.textContent).toBe("");
      expect([...b.attrs.keys()]).toEqual([]);
    }
  });
});

describe("constants and routes", () => {
  it("polls every 30 seconds and words the hourly limit kindly", () => {
    expect(POLL_MS).toBe(30_000);
    expect(TOO_MANY).toBe("You have sent many messages in the last hour. Please try again later.");
  });

  it("supportHash and supportFromHash round-trip the list, the new-message form (with and without a book) and a thread", () => {
    const tid = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3";
    for (const route of [
      { kind: "list" },
      { kind: "new", orderId: null },
      { kind: "new", orderId: "fam-aaaaaaaa" },
      { kind: "thread", tid },
    ] as const) {
      expect(supportFromHash(supportHash(route))).toEqual(route);
    }
    expect(supportHash({ kind: "list" })).toBe("#support");
    expect(supportHash({ kind: "new", orderId: "fam-aaaaaaaa" })).toBe("#support/new/fam-aaaaaaaa");
    expect(supportHash({ kind: "thread", tid })).toBe(`#support/${tid}`);
  });

  it("other hashes, and malformed support hashes, are not support routes", () => {
    for (const hash of [
      "",
      "#",
      "#family",
      "#supportx",
      "#support/",
      "#support/UPPER",
      "#support/a/b/c",
      "#support/" + "a".repeat(41),
      "#support/new/BAD ID",
    ]) {
      expect(supportFromHash(hash), hash).toBeNull();
    }
  });
});
