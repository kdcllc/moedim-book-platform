import { describe, expect, it } from "vitest";
import { filterOrders, orderBucket, timeline } from "../../src/admin/views/orders";
import { type AdminOrder, WIZARD_STEPS } from "../../src/create/api-types";

const mk = (over: Partial<AdminOrder>): AdminOrder => ({
  orderId: "o1",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  step: "start",
  runState: "idle",
  runStatus: null,
  spentUsd: 0,
  capUsd: 20,
  pdfUrl: null,
  readerUrl: null,
  deleted: false,
  ownerId: "u1",
  ownerEmail: "ann@example.com",
  baseBook: "hanukkah",
  ...over,
});

describe("orderBucket", () => {
  it.each([
    [{ runState: "idle" }, "progress"],
    [{ runState: "running" }, "progress"],
    [{ runState: "stopped" }, "progress"],
    [{ runState: "failed" }, "failed"],
    [{ runState: "done" }, "finished"],
    [{ runState: "done", deleted: true }, "deleted"],
    [{ runState: "failed", deleted: true }, "deleted"],
  ] as [Partial<AdminOrder>, string][])("%o -> %s", (over, want) => {
    expect(orderBucket(mk(over))).toBe(want);
  });
});

describe("filterOrders", () => {
  const all = [
    mk({ orderId: "a1", ownerId: "u1", ownerEmail: "ann@example.com" }),
    mk({ orderId: "b2", ownerId: "u2", ownerEmail: null, runState: "failed" }),
    mk({ orderId: "c3", ownerId: "u3", ownerEmail: "Cy@Example.com", runState: "done" }),
    mk({ orderId: "d4", ownerId: "u4", ownerEmail: "dee@example.com", deleted: true }),
  ];
  it("keeps all with no bucket and no query", () => expect(filterOrders(all, null, "")).toHaveLength(4));
  it("filters by bucket", () => {
    expect(filterOrders(all, "failed", "").map((o) => o.orderId)).toEqual(["b2"]);
    expect(filterOrders(all, "deleted", "").map((o) => o.orderId)).toEqual(["d4"]);
    expect(filterOrders(all, "progress", "").map((o) => o.orderId)).toEqual(["a1"]);
  });
  it("searches email, owner id and order id, ignoring case", () => {
    expect(filterOrders(all, null, "cy@EXAMPLE").map((o) => o.orderId)).toEqual(["c3"]);
    expect(filterOrders(all, null, "u2").map((o) => o.orderId)).toEqual(["b2"]);
    expect(filterOrders(all, null, " a1 ").map((o) => o.orderId)).toEqual(["a1"]);
  });
  it("combines bucket and query", () => expect(filterOrders(all, "failed", "ann")).toEqual([]));
});

describe("timeline", () => {
  it("marks done, current and todo", () => {
    const t = timeline("describe", "running");
    expect(t.map((s) => s.step)).toEqual([...WIZARD_STEPS]);
    expect(t.map((s) => s.state)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
      "todo",
      "todo",
      "todo",
      "todo",
      "todo",
    ]);
  });
  it("first and last steps", () => {
    expect(timeline("start", "idle")[0]?.state).toBe("current");
    const last = timeline("delivery", "done");
    expect(last.at(-1)?.state).toBe("current");
    expect(last.filter((s) => s.state === "done")).toHaveLength(WIZARD_STEPS.length - 1);
  });
  it("unknown step is all todo", () => expect(timeline("zzz", "idle").every((s) => s.state === "todo")).toBe(true));
});
