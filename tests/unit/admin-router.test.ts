import { describe, expect, it } from "vitest";
import { hrefOf, parseRoute } from "../../src/admin/router";

describe("parseRoute", () => {
  it.each([
    ["", "overview", []],
    ["#", "overview", []],
    ["#overview", "overview", []],
    ["#people", "people", []],
    ["#people/u%201", "people", ["u 1"]],
    ["#orders/o1", "orders", ["o1"]],
    ["#books/new", "books", ["new"]],
    ["#books/x", "books", ["x"]],
    ["#books/x/edit", "books", ["x", "edit"]],
    ["#books/x/approve", "books", ["x", "approve"]],
    ["#books/x/setup", "books", ["x", "setup"]],
    ["#support/t1", "support", ["t1"]],
    ["#settings", "settings", []],
    ["#waitlist", "waitlist", []],
    ["#nope", "notfound", []],
  ])("%s", (hash, view, params) => {
    const r = parseRoute(hash);
    expect(r.view).toBe(view);
    expect(r.params).toEqual(params);
  });

  it("reads the query after ?", () => {
    const r = parseRoute("#orders?state=failed");
    expect(r.view).toBe("orders");
    expect(r.params).toEqual([]);
    expect(r.query.get("state")).toBe("failed");
    expect(parseRoute("#orders").query.get("state")).toBeNull();
  });

  it("reads the waiting list's ?list", () => {
    const r = parseRoute("#waitlist?list=x");
    expect(r.view).toBe("waitlist");
    expect(r.params).toEqual([]);
    expect(r.query.get("list")).toBe("x");
    expect(parseRoute("#waitlists").view).toBe("notfound");
  });

  it("hrefOf round-trips", () => {
    const hash = hrefOf("people", "a/b c");
    expect(hash).toBe("#people/a%2Fb%20c");
    expect(parseRoute(hash)).toMatchObject({ view: "people", params: ["a/b c"] });
  });
});
