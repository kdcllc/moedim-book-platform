import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;

// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
const { buildOrderBook, makePersonalization, personalizedPages, orderFileUrl } = order;

const SCRIPT = resolve("scripts/validate-book.mjs");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const ID = "test-order";

let root: string;
let foundation: any;

const run = (...args: string[]) => {
  const r = spawnSync("node", [SCRIPT, root, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout };
};

function makeOrder(
  id: string,
  tweak: (book: any) => void = () => {},
  members = 2,
  mouse: (n: number) => string | undefined = () => undefined,
) {
  const pages = personalizedPages(foundation);
  const people = [
    { id: "dad", name: "Dad", role: "abba", ageGroup: "adult" },
    { id: "kid", name: "Kid", role: "child", ageGroup: "child-6-9" },
  ];
  const plan: Record<number, string[]> = {};
  const replaced: Record<number, any> = {};
  for (const p of pages) {
    plan[p.number] = ["dad", "kid"].slice(0, members);
    const file = orderFileUrl(id, "image", `p${p.number}.png`);
    replaced[p.number] = { image: { file } };
    const hint = mouse(p.number);
    if (hint !== undefined) replaced[p.number].hiddenMouse = { hint };
    mkdirSync(join(root, "orders", id, "images"), { recursive: true });
    writeFileSync(join(root, file), PNG);
  }
  const pz = makePersonalization({
    orderId: id,
    foundation,
    family: { people },
    plan,
    createdAt: "2026-01-01T00:00:00Z",
  });
  const book = buildOrderBook(foundation, pz, replaced, HANUKKAH_PROFILE);
  tweak(book);
  mkdirSync(join(root, "orders", id), { recursive: true });
  writeFileSync(join(root, "orders", id, "book.json"), JSON.stringify(book));
  return book;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "validate-order-"));
  mkdirSync(join(root, "book"), { recursive: true });
  cpSync("tests/fixtures/books/hanukkah/book.json", join(root, "book", "book.json"));
  foundation = JSON.parse(readFileSync(join(root, "book", "book.json"), "utf8"));
  // the foundation's own pictures: 1-pixel files so only missing-file warnings stay quiet
  for (const p of foundation.pages)
    for (const f of [p.image?.file, p.coloring?.file]) {
      if (!f) continue;
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), PNG);
    }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("validate-book --order", () => {
  it("accepts a valid order book", () => {
    makeOrder(ID);
    const r = run("--order", ID);
    expect(r.out).toContain(`order ${ID}: `);
    expect(r.code).toBe(0);
  });

  it("names the page whose story text changed", () => {
    makeOrder(ID, (b) => {
      b.pages.find((p: any) => p.number === 3).text = ["Changed words."];
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PROBLEM: page 3: "text" differs/);
  });

  it("flags a version that differs from foundationVersion", () => {
    makeOrder(ID, (b) => {
      b.version = "0.0.1";
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PROBLEM: .*differs from personalization\.foundationVersion/);
  });

  it("only warns when the current foundation is newer", () => {
    makeOrder(ID, (b) => {
      b.version = "0.0.1";
      b.personalization.foundationVersion = "0.0.1";
      b.pages[1].text = ["Older words."];
    });
    const r = run("--order", ID);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/warning: the order is pinned to foundation 0\.0\.1/);
  });

  it("flags a reference to orders-work/", () => {
    makeOrder(ID, (b) => {
      b.pages[1].image.prompt = "see orders-work/test-order/sheets/x.png";
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PROBLEM: private file referenced/);
  });

  it("flags an unknown member", () => {
    makeOrder(ID, (b) => {
      b.personalization.pages[0].members = ["dad", "ghost"];
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/"ghost" is not a known person/);
  });

  it("flags nine members on one page", () => {
    makeOrder(ID, (b) => {
      b.personalization.pages[0].members = ["dad", "kid", "dad", "kid", "dad", "kid", "dad", "kid", "dad"];
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/9 members \(at most 8\)/);
  });

  it("flags a missing personalization block", () => {
    makeOrder(ID, (b) => {
      delete b.personalization;
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no "personalization" block/);
  });

  const bigPicture = (bytes: number) => {
    const b = makeOrder(ID);
    const file = b.pages.find((p: any) => p.image.file.startsWith(`orders/${ID}/`)).image.file;
    writeFileSync(join(root, file), Buffer.alloc(bytes));
  };

  it("fails an order picture over the 400 KB reader budget", () => {
    bigPicture(409601);
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /PROBLEM: page \d+: .* is 401 KB \(over the 400 KB reader budget; run npm run family-book again to make reader copies\)/,
    );
  });

  it("passes an order picture of exactly 409600 bytes", () => {
    bigPicture(409600);
    const r = run("--order", ID);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("reader budget");
  });

  it("plain run exits 1 when an order picture is over the budget", () => {
    bigPicture(409601);
    const r = run();
    expect(r.out).toContain("reader budget");
    expect(r.code).toBe(1);
  });

  it("plain run checks a present valid order and exits 0", () => {
    makeOrder(ID);
    const r = run();
    expect(r.out).toContain(`order ${ID}: `);
    expect(r.code).toBe(0);
  });

  it("plain run exits 1 when a present order is broken", () => {
    makeOrder(ID, (b) => {
      b.pages.find((p: any) => p.number === 3).text = ["Changed."];
    });
    const r = run();
    expect(r.out).toContain(`order ${ID}: `);
    expect(r.code).toBe(1);
  });

  it("plain run without orders prints no order block", () => {
    expect(existsSync(join(root, "orders"))).toBe(false);
    const r = run();
    expect(r.out).not.toContain("order ");
  });
});

describe("validate-book: hiddenMouse", () => {
  const firstFamilyPage = () => personalizedPages(foundation)[0].number as number;
  const page = (b: any, n: number) => b.pages.find((p: any) => p.number === n);

  it("accepts an order book whose family pages carry hiddenMouse hints from the assembly", () => {
    const book = makeOrder(
      ID,
      () => {},
      2,
      (n) => `behind the clay jar on page ${n}`,
    );
    const fam = personalizedPages(foundation).map((p: any) => p.number);
    for (const n of fam) expect(page(book, n).hiddenMouse).toEqual({ hint: `behind the clay jar on page ${n}` });
    const r = run("--order", ID);
    expect(r.out).not.toContain("PROBLEM");
    expect(r.code).toBe(0);
  });

  it("accepts a hint of exactly 160 characters and rejects 161", () => {
    const n = firstFamilyPage();
    makeOrder(ID, (b) => {
      page(b, n).hiddenMouse = { hint: "m".repeat(160) };
    });
    expect(run("--order", ID).code).toBe(0);
    makeOrder(ID, (b) => {
      page(b, n).hiddenMouse = { hint: "m".repeat(161) };
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PROBLEM: page ${n}: hiddenMouse.hint is 161 characters (at most 160)`);
  });

  it.each([
    ["an empty hint", { hint: "  " }],
    ["a missing hint", {}],
    ["a number", { hint: 3 }],
    ["an extra key", { hint: "under the bench", where: "x" }],
    ["a plain string", "under the bench"],
    ["null", null],
  ])("rejects %s", (_label, value) => {
    const n = firstFamilyPage();
    makeOrder(ID, (b) => {
      page(b, n).hiddenMouse = value;
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PROBLEM: page ${n}: "hiddenMouse" must be`);
  });

  it("accepts a hint with a name of 1 to 40 characters and rejects an empty or longer name", () => {
    const n = firstFamilyPage();
    makeOrder(ID, (b) => {
      page(b, n).hiddenMouse = { hint: "under the bench", name: "garden mouse" };
    });
    expect(run("--order", ID).code).toBe(0);
    for (const name of ["", "n".repeat(41), 7]) {
      makeOrder(ID, (b) => {
        page(b, n).hiddenMouse = { hint: "under the bench", name };
      });
      const r = run("--order", ID);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`PROBLEM: page ${n}: hiddenMouse.name must be 1 to 40 characters`);
    }
  });

  it("rejects a hiddenMouse on a page whose picture is the foundation's", () => {
    const other = foundation.pages.find(
      (p: any) => !personalizedPages(foundation).some((q: any) => q.number === p.number),
    ).number;
    makeOrder(ID, (b) => {
      page(b, other).hiddenMouse = { hint: "under the bench" };
    });
    const r = run("--order", ID);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `PROBLEM: page ${other}: has a hiddenMouse but its picture is not one drawn for the family`,
    );
  });

  it("rejects a hiddenMouse in the foundation book", () => {
    const book = JSON.parse(readFileSync(join(root, "book", "book.json"), "utf8"));
    book.pages[1].hiddenMouse = { hint: "under the bench" };
    writeFileSync(join(root, "book", "book.json"), JSON.stringify(book));
    const r = spawnSync("node", [SCRIPT, root], { encoding: "utf8", cwd: process.cwd() });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(
      `PROBLEM: page ${book.pages[1].number}: "hiddenMouse" is only allowed in a family order book`,
    );
  });
});
