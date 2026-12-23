import { describe, expect, it } from "vitest";
import { checklistFor, commandsFor, type FetchFn, probe, probeEntry } from "../../src/admin/book-checklist";

const reply =
  (status: number, body: string): FetchFn =>
  async () =>
    new Response(body, { status });
const boom: FetchFn = async () => {
  throw new TypeError("network");
};

describe("probe", () => {
  it("is ready for a 200 JSON book with pages", async () => {
    expect(await probe("/b.json", reply(200, JSON.stringify({ pages: [] })), true)).toBe("ready");
  });
  it("is missing for a 404", async () => {
    expect(await probe("/b.json", reply(404, "nope"), true)).toBe("missing");
  });
  it("is unknown for a network error and for a 5xx", async () => {
    expect(await probe("/b.json", boom, true)).toBe("unknown");
    expect(await probe("/b.json", reply(503, ""), true)).toBe("unknown");
  });
  it("is missing for a 200 that is not JSON or has no pages", async () => {
    expect(await probe("/b.json", reply(200, "<html>"), true)).toBe("missing");
    expect(await probe("/b.json", reply(200, JSON.stringify({ title: "x" })), true)).toBe("missing");
  });
  it("is ready for any 200 when JSON is not required, and asks without cache", async () => {
    let init: RequestInit | undefined;
    const spy: FetchFn = async (_u, i) => {
      init = i;
      return new Response("png", { status: 200 });
    };
    expect(await probe("/c.png", spy)).toBe("ready");
    expect(init?.cache).toBe("no-store");
    expect(init?.method).toBe("GET");
  });
});

describe("checklistFor", () => {
  it("lists ready items without a fix", () => {
    const items = checklistFor({ id: "t", coverImage: "/c.png" }, { book: "ready", cover: "ready" });
    expect(items.map((i) => [i.key, i.state, i.fix])).toEqual([
      ["book", "ready", undefined],
      ["cover", "ready", undefined],
    ]);
  });
  it("gives the fix command for a missing book.json and an unchecked cover", () => {
    const items = checklistFor({ id: "t", coverImage: "/c.png" }, { book: "missing", cover: "unknown" });
    expect(items[0]?.fix).toBe("npm run book -- --book t");
    expect(items[1]?.state).toBe("unknown");
    expect(items[1]?.fix).toContain("generate-images.sh");
  });
  it("reports a cover that is not set", () => {
    const items = checklistFor({ id: "t" }, { book: "ready" });
    expect(items[1]).toMatchObject({ key: "cover", state: "missing", detail: "not set" });
  });
});

describe("commandsFor", () => {
  it("names the four commands for the book id", () => {
    expect(commandsFor("purim-tale").map((c) => c.command)).toEqual([
      "npm run book -- --book purim-tale",
      "BOOK_ID=purim-tale scripts/generate-images.sh",
      "npm run art:copies -- --book purim-tale",
      "npm run validate -- --book purim-tale",
    ]);
  });
});

describe("probeEntry", () => {
  it("skips the cover fetch when no cover is set", async () => {
    const urls: string[] = [];
    const f: FetchFn = async (u) => {
      urls.push(u);
      return new Response(JSON.stringify({ pages: [] }), { status: 200 });
    };
    const out = await probeEntry({ bundle: { kind: "static", bookUrl: "/books/t/book.json" } }, f);
    expect(out).toEqual({ book: "ready" });
    expect(urls).toEqual(["/books/t/book.json"]);
  });
});
