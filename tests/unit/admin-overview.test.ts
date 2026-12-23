import { describe, expect, it } from "vitest";
import { orderBucket } from "../../src/admin/views/orders";
import { summarize } from "../../src/admin/views/overview";
import type { AdminOrder, AdminPerson, AdminSupportThreadSummary, CatalogEntryView } from "../../src/create/api-types";

const person = (spentUsd: number, capUsd: number) => ({ spentUsd, capUsd }) as AdminPerson;
const order = (runState: string, deleted = false) => ({ runState, deleted }) as unknown as AdminOrder;
const thread = (status: string, unread: boolean) => ({ status, unread }) as unknown as AdminSupportThreadSummary;
const book = (status: string) => ({ status }) as unknown as CatalogEntryView;

describe("summarize", () => {
  it("computes every count", () => {
    const s = summarize({
      people: [person(1.5, 20), person(2, 10)],
      orders: [order("idle"), order("running"), order("stopped"), order("failed"), order("done"), order("done", true)],
      support: [thread("open", true), thread("open", false), thread("closed", true)],
      catalog: [book("published"), book("published"), book("draft"), book("hidden")],
    });
    expect(s.support).toEqual({ open: 2, unread: 1 });
    expect(s.orders).toEqual({ progress: 3, failed: 1, total: 6 });
    expect(s.spend).toEqual({ spentUsd: 3.5, allowanceUsd: 30 });
    expect(s.books).toEqual({ published: 2, draft: 1, hidden: 1 });
  });

  it("gives null counts for failed inputs, independently", () => {
    const s = summarize({ people: null, orders: [], support: null, catalog: [] });
    expect(s.spend).toBeNull();
    expect(s.support).toBeNull();
    expect(s.orders).toEqual({ progress: 0, failed: 0, total: 0 });
    expect(s.books).toEqual({ published: 0, draft: 0, hidden: 0 });
  });

  it("a deleted failed order counts as deleted, not failed", () => {
    expect(orderBucket({ runState: "failed", deleted: true })).toBe("deleted");
    expect(orderBucket({ runState: "failed", deleted: false })).toBe("failed");
  });
});
