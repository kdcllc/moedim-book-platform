import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const { LEGACY_HANUKKAH_PROFILE: HANUKKAH_PROFILE } = (await import("../../scripts/family/profile.mjs")) as Record<
  string,
  any
>;

// @ts-expect-error plain .mjs script, no type declarations
const order = (await import("../../scripts/family/order.mjs")) as Record<string, any>;
const {
  validateFamily,
  readFamilyFolder,
  orderPaths,
  orderFileUrl,
  READER_MAX_BYTES,
  readerFileName,
  personalizedPages,
  pageBudgets,
  checkPlan,
  fallbackPlan,
  buildOrderBook,
  makePersonalization,
  isChildAge,
  mouseHint,
  MOUSE_HINT_MAX,
  modernPageNumbers,
  isGrandparent,
  GRANDPARENT_ROLES,
} = order;

const book = JSON.parse(readFileSync("tests/fixtures/books/hanukkah/book.json", "utf8"));

const person = (id: string, ageGroup = "adult", extra: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  role: ageGroup.startsWith("child") ? "child" : "abba",
  ageGroup,
  ...extra,
});
const goodFamily = () => ({ consent: true, people: [person("dad"), person("kid", "child-6-9")] });

describe("validateFamily", () => {
  it("accepts a minimal and a full family", () => {
    expect(validateFamily(goodFamily())).toEqual({ ok: true, problems: [] });
    const full = { ...goodFamily(), titleLine: "For us", dedication: "For Noa", orderId: "levi-2026" };
    full.people[0] = person("dad", "adult", { mode: "reference" }) as any;
    expect(validateFamily(full).ok).toBe(true);
  });

  it("rejects a non-object", () => {
    for (const v of [null, [], "x", 3]) {
      const r = validateFamily(v);
      expect(r.ok).toBe(false);
      expect(r.problems[0]).toMatch(/^family\.json: must be a JSON object/);
    }
  });

  it("names unknown top-level and person keys", () => {
    const f: any = { ...goodFamily(), color: "red" };
    f.people[1].shoe = 9;
    const { problems } = validateFamily(f);
    expect(problems).toContain("color: unknown key (allowed: consent, people, titleLine, dedication, orderId)");
    expect(problems.some((p: string) => p.startsWith("people[1].shoe: unknown key"))).toBe(true);
  });

  it("requires consent to be exactly true", () => {
    for (const c of [undefined, false, "true", 1]) {
      const f: any = { ...goodFamily(), consent: c };
      expect(validateFamily(f).problems.some((p: string) => p.startsWith("consent: must be exactly true"))).toBe(true);
    }
  });

  it("limits titleLine to 80 and dedication to 300 characters", () => {
    expect(validateFamily({ ...goodFamily(), titleLine: "x".repeat(80), dedication: "y".repeat(300) }).ok).toBe(true);
    const r = validateFamily({ ...goodFamily(), titleLine: "x".repeat(81), dedication: "y".repeat(301) });
    expect(r.problems.some((p: string) => p.startsWith("titleLine:"))).toBe(true);
    expect(r.problems.some((p: string) => p.startsWith("dedication:"))).toBe(true);
    expect(validateFamily({ ...goodFamily(), titleLine: 5 }).problems[0]).toMatch(/^titleLine:/);
  });

  it("checks the orderId pattern", () => {
    for (const bad of ["../x", "UPPER", "-a", "a b", "a".repeat(41), 7]) {
      expect(validateFamily({ ...goodFamily(), orderId: bad }).problems[0]).toMatch(/^orderId:/);
    }
    expect(validateFamily({ ...goodFamily(), orderId: "a".repeat(40) }).ok).toBe(true);
  });

  it("needs 1 to 8 people", () => {
    expect(validateFamily({ consent: true }).problems).toContain("people: must be an array of 1 to 8 people");
    expect(validateFamily({ consent: true, people: [] }).problems).toContain(
      "people: must have 1 to 8 people (found 0)",
    );
    const nine = Array.from({ length: 9 }, (_, i) => person(`p${i}`));
    expect(validateFamily({ consent: true, people: nine }).problems).toContain(
      "people: must have 1 to 8 people (found 9)",
    );
    expect(validateFamily({ consent: true, people: nine.slice(0, 8) }).ok).toBe(true);
  });

  it("names the path of each bad person field", () => {
    const f: any = {
      consent: true,
      people: [
        "not an object",
        { id: "Bad Id", name: "", role: "uncle", ageGroup: "baby", mode: "magic" },
        person("dup"),
        person("dup"),
        { ...person("longname"), name: "n".repeat(41) },
      ],
    };
    const { problems } = validateFamily(f);
    expect(problems).toContain("people[0]: must be an object");
    for (const prefix of [
      "people[1].id:",
      "people[1].name:",
      "people[1].role:",
      "people[1].ageGroup:",
      "people[1].mode:",
      'people[3].id: "dup" is used twice',
      "people[4].name:",
    ]) {
      expect(
        problems.some((p: string) => p.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }
  });
});

describe("readFamilyFolder", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "family-order-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writeFamily = (f: unknown) => writeFileSync(join(dir, "family.json"), JSON.stringify(f));
  const photo = (id: string, name: string, bytes = 4) => {
    mkdirSync(join(dir, "photos", id), { recursive: true });
    writeFileSync(join(dir, "photos", id, name), Buffer.alloc(bytes));
  };

  it("reports a missing family.json", () => {
    const r = readFamilyFolder(dir);
    expect(r.family).toBeNull();
    expect(r.problems[0]).toMatch(/^family\.json: not found in /);
  });

  it("reports invalid JSON", () => {
    writeFileSync(join(dir, "family.json"), "{ nope");
    const r = readFamilyFolder(dir);
    expect(r.family).toBeNull();
    expect(r.problems[0]).toMatch(/^family\.json: not valid JSON/);
  });

  it("lists photos sorted, accepting any case of .jpg .jpeg .png", () => {
    writeFamily({ consent: true, people: [person("dad")] });
    photo("dad", "b.JPG");
    photo("dad", "a.png");
    photo("dad", "c.JpEg");
    const r = readFamilyFolder(dir);
    expect(r.problems).toEqual([]);
    expect(r.photos.dad.map((f: string) => f.slice(f.lastIndexOf("/") + 1))).toEqual(["a.png", "b.JPG", "c.JpEg"]);
  });

  it("ignores other file types and reports a person with no photos", () => {
    writeFamily({ consent: true, people: [person("dad")] });
    photo("dad", "notes.txt");
    photo("dad", "pic.gif");
    const r = readFamilyFolder(dir);
    expect(r.photos.dad).toEqual([]);
    expect(r.problems).toContain("photos/dad: no photos found (add 1 to 3 .jpg or .png files)");
  });

  it("reports 4 photos as too many", () => {
    writeFamily({ consent: true, people: [person("dad")] });
    for (const n of ["1.jpg", "2.jpg", "3.jpg", "4.jpg"]) photo("dad", n);
    expect(readFamilyFolder(dir).problems).toContain("photos/dad: 4 photos found (use at most 3)");
  });

  it("reports a photo over 5 MB", () => {
    writeFamily({ consent: true, people: [person("dad")] });
    photo("dad", "big.jpg", 5 * 1024 * 1024 + 1);
    const r = readFamilyFolder(dir);
    expect(r.problems.some((p: string) => p.includes("big.jpg") && p.includes("resize it to under 5 MB"))).toBe(true);
  });

  it("includes validateFamily problems alongside photo problems", () => {
    writeFamily({ consent: false, people: [person("dad")] });
    photo("dad", "a.jpg");
    const r = readFamilyFolder(dir);
    expect(r.problems.some((p: string) => p.startsWith("consent:"))).toBe(true);
    expect(r.family.consent).toBe(false);
  });
});

describe("orderPaths and orderFileUrl", () => {
  it("lays out the order's folders", () => {
    const p = orderPaths("/repo", "levi-2026");
    expect(p.orderDir).toBe("/repo/public/orders/levi-2026");
    expect(p.bookFile).toBe("/repo/public/orders/levi-2026/book.json");
    expect(p.imagesDir).toBe("/repo/public/orders/levi-2026/images");
    expect(p.coloringDir).toBe("/repo/public/orders/levi-2026/coloring");
    expect(p.workDir).toBe("/repo/orders-work/levi-2026");
    expect(p.stateFile).toBe("/repo/orders-work/levi-2026/state.json");
    expect(p.descriptionsFile).toBe("/repo/orders-work/levi-2026/descriptions.json");
    expect(p.sheetsDir).toBe("/repo/orders-work/levi-2026/sheets");
  });

  it("adds the masters, reader-copies, print and PDF paths without changing the old ones", () => {
    const p = orderPaths("/repo", "levi-2026");
    expect(p.publicDir).toBe("/repo/public");
    expect(p.masterImagesDir).toBe("/repo/orders-work/levi-2026/images");
    expect(p.masterColoringDir).toBe("/repo/orders-work/levi-2026/coloring");
    expect(p.readerCopiesFile).toBe("/repo/orders-work/levi-2026/reader-copies.json");
    expect(p.printDir).toBe("/repo/orders-work/levi-2026/print");
    expect(p.pdfFile).toBe("/repo/orders-work/levi-2026/book.pdf");
  });

  it("throws on a bad order id", () => {
    for (const bad of ["../x", "", "A", "a/b", undefined, "-x"])
      expect(() => orderPaths("/repo", bad)).toThrow(/invalid orderId/);
  });

  it("builds public-relative picture paths", () => {
    expect(orderFileUrl("o1", "image", "page-04.png")).toBe("orders/o1/images/page-04.png");
    expect(orderFileUrl("o1", "coloring", "page-04.png")).toBe("orders/o1/coloring/page-04.png");
    expect(() => orderFileUrl("o1", "sound", "x")).toThrow(/unknown kind/);
  });
});

describe("READER_MAX_BYTES and readerFileName", () => {
  it("budgets 400 KiB per reader picture", () => {
    expect(READER_MAX_BYTES).toBe(400 * 1024);
  });

  it("names image reader copies .jpg", () => {
    expect(readerFileName("image", "page-04.png")).toBe("page-04.jpg");
    expect(readerFileName("image", "page-04.jpg")).toBe("page-04.jpg");
  });

  it("names coloring reader copies .png", () => {
    expect(readerFileName("coloring", "coloring-04.jpg")).toBe("coloring-04.png");
    expect(readerFileName("coloring", "page-04.png")).toBe("page-04.png");
  });

  it("throws on an unknown kind", () => {
    expect(() => readerFileName("sound", "a.png")).toThrow(/unknown kind/);
  });

  it("throws on an empty name, a path, a parent reference or a missing extension", () => {
    for (const bad of ["", "a/b.png", "a\\b.png", "..png", "a..b.png", "page-04", "page-04.", ".png"]) {
      expect(() => readerFileName("image", bad)).toThrow();
    }
  });
});

describe("readerFileName throw messages", () => {
  it("names the kind in the unknown-kind message", () => {
    expect(() => readerFileName("sound", "a.png")).toThrow(/^unknown kind "sound" \(image or coloring\)$/);
  });

  it("rejects an empty name as an invalid name, not as a missing extension", () => {
    expect(() => readerFileName("image", "")).toThrow(/^invalid master file name ""$/);
    expect(() => readerFileName("coloring", "")).toThrow(/invalid master file name/);
  });

  it("rejects non-strings as an invalid name", () => {
    for (const bad of [undefined, null, 5]) {
      expect(() => readerFileName("image", bad)).toThrow(/^invalid master file name "/);
    }
  });

  it("rejects a path separator or a parent reference as an invalid name", () => {
    for (const bad of ["a/b.png", "a\\b.png", "..png", "a..b.png"]) {
      expect(() => readerFileName("image", bad), bad).toThrow(
        new RegExp(`^invalid master file name "${bad.replace(/[\\.]/g, "\\$&")}"$`),
      );
    }
  });

  it("rejects a missing extension with the no-extension message", () => {
    for (const bad of ["page-04", "page-04.", ".png"]) {
      expect(() => readerFileName("image", bad), bad).toThrow(
        new RegExp(`^master file name "${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" has no extension$`),
      );
    }
  });
});

describe("personalizedPages and pageBudgets on the real book", () => {
  it("returns the pages (the cover included) whose cast has family or modern, sorted", () => {
    const pages = personalizedPages(book);
    expect(pages.map((p: any) => p.number)).toEqual([0, 3, 4, 5, 7, 10, 14, 16, 17, 19, 20]);
    for (const p of pages) expect(p.image.cast.some((c: string) => c === "family" || c === "modern")).toBe(true);
    expect(pages.some((p: any) => p.number === 1)).toBe(false);
  });

  it("pageBudgets with people: max(1, 4 - heroes, children), plus an adult place on no-hero and modern pages", () => {
    const fam = [person("m", "adult"), person("a", "child-6-9"), person("b", "child-6-9"), person("c", "child-6-9")];
    const b = pageBudgets(book, fam, HANUKKAH_PROFILE);
    expect(b[14]).toBe(3); // heroes judah+brothers: max(1, 2, 3); hero page, not modern: no extra adult place
    expect(b[3]).toBe(4); // no heroes: max(4, 3, 3 + 1)
    expect(b[19]).toBe(4); // modern, no heroes
    expect(b[20]).toBe(4); // modern with a hero (judah): max(3, 3, 3 + 1)
    const kidsOnly = pageBudgets(book, fam.slice(1), HANUKKAH_PROFILE);
    expect(kidsOnly[20]).toBe(3); // no adult: no extra place
    expect(
      Object.values(
        pageBudgets(
          book,
          Array.from({ length: 8 }, (_, i) => person(`k${i}`, "child-6-9")),
          HANUKKAH_PROFILE,
        ),
      ).every((v) => v === 8),
    ).toBe(true);
  });

  it("computes budgets as max(1, 4 - heroes)", () => {
    const b = pageBudgets(book, [], HANUKKAH_PROFILE);
    expect(Object.keys(b).map(Number)).toEqual(personalizedPages(book).map((p: any) => p.number));
    expect(b[3]).toBe(4); // judea, family: no heroes
    expect(b[14]).toBe(2); // judah and brothers are heroes
    expect(b[20]).toBe(3); // judah only
    expect(b[16]).toBe(2); // judah and priests
    expect(b[0]).toBe(2);
    expect(Object.values(b).every((v) => (v as number) >= 1 && (v as number) <= 4)).toBe(true);
  });
});

describe("checkPlan", () => {
  const people = [person("dad"), person("kid", "child-6-9")];
  const pages = [3, 4];

  it("accepts a valid plan", () => {
    expect(checkPlan(people, pages, { 3: ["dad", "kid"], 4: ["kid", "dad"] })).toEqual([]);
  });

  it("flags a page that is not personalized", () => {
    expect(checkPlan(people, pages, { 3: ["dad", "kid"], 4: ["dad", "kid"], 9: ["dad"] })).toContain(
      "page 9: not a personalized page",
    );
  });

  it("flags an empty, missing or over-budget page", () => {
    expect(checkPlan(people, pages, { 3: ["dad", "kid"] })).toContain("page 4: needs 1 to 4 members (has 0)");
    expect(checkPlan(people, pages, { 3: [], 4: ["dad", "kid"] })).toContain("page 3: needs 1 to 4 members (has 0)");
    expect(checkPlan(people, pages, { 3: ["dad", "kid"], 4: ["dad", "kid"] }, { 4: 1 })).toContain(
      "page 4: needs 1 to 1 members (has 2)",
    );
  });

  it("flags unknown and repeated members", () => {
    const p = checkPlan(people, pages, { 3: ["dad", "kid", "ghost"], 4: ["dad", "dad", "kid"] });
    expect(p).toContain('page 3: "ghost" is not a known person');
    expect(p).toContain('page 4: "dad" is listed twice');
  });

  it("requires each adult on at least min(2, pages) pages when the places allow", () => {
    const p = checkPlan(people, pages, { 3: ["dad", "kid"], 4: ["kid"] });
    expect(p).toContain("DAD: appears on 1 page(s), needs at least 2");
    expect(checkPlan([person("solo")], [3], { 3: ["solo"] })).toEqual([]); // one page: needs only 1
  });

  it("flags a page that is missing a child", () => {
    const p = checkPlan(people, pages, { 3: ["dad", "kid"], 4: ["dad"] });
    expect(p).toContain("page 4: KID must be on every page");
  });

  it("asks nothing of an adult when the pages leave no adult place", () => {
    const fam = [person("dad"), person("a", "child-6-9"), person("b", "child-6-9")];
    expect(checkPlan(fam, [3, 4], { 3: ["a", "b"], 4: ["a", "b"] }, { 3: 2, 4: 2 })).toEqual([]);
    const two = [person("dad"), person("mom"), person("a", "child-6-9"), person("b", "child-6-9")];
    expect(checkPlan(two, [3, 4], { 3: ["a", "b", "dad"], 4: ["a", "b", "mom"] }, { 3: 3, 4: 3 })).toEqual([]); // 2 adult places: each adult needs 1
    expect(checkPlan(two, [3, 4], { 3: ["a", "b", "dad"], 4: ["a", "b", "dad"] }, { 3: 3, 4: 3 })).toContain(
      "MOM: appears on 0 page(s), needs at least 1",
    );
  });

  it("requires children to appear at least as often as adults on average", () => {
    const three = [person("dad"), person("kid", "child-6-9"), person("mom")];
    const p = checkPlan(three, [3, 4, 5], { 3: ["dad", "mom", "kid"], 4: ["dad", "mom", "kid"], 5: ["dad", "mom"] });
    expect(p).toContain("children must appear at least as often as adults on average (children 2.00, adults 3.00)");
  });
});

describe("fallbackPlan", () => {
  const mix = (n: number, kids: number) =>
    Array.from({ length: n }, (_, i) => person(`p${i}`, i < kids ? "child-6-9" : "adult"));
  const nums = (P: number) => Array.from({ length: P }, (_, i) => i + 3);

  const everyChildEverywhere = (people: any[], pages: number[], plan: any, label: string) => {
    for (const pg of pages)
      for (const k of people.filter((p) => p.ageGroup.startsWith("child")))
        expect(plan[pg], `${label} page ${pg}`).toContain(k.id);
  };

  it("gives every family of up to 8 a valid plan with every child on every page (no budgets)", () => {
    for (let n = 1; n <= 8; n++)
      for (let kids = 0; kids <= n; kids++)
        for (let P = 1; P <= 11; P++) {
          const people = mix(n, kids);
          const pages = nums(P);
          const label = `n=${n} kids=${kids} P=${P}`;
          const plan = fallbackPlan(people, pages);
          expect(checkPlan(people, pages, plan), label).toEqual([]);
          everyChildEverywhere(people, pages, plan, label);
        }
  });

  it("throws 'too many people' for a family above 8", () => {
    expect(() => fallbackPlan(mix(9, 3), nums(4))).toThrow(/too many people/);
  });

  it("throws when a page's budget is below the number of children", () => {
    expect(() => fallbackPlan(mix(3, 3), nums(2), { 3: 2, 4: 3 })).toThrow(/too many people/);
  });

  it("follows the budgets rule over every prefix of the real personalized pages", () => {
    const all = personalizedPages(book).map((p: any) => p.number);
    for (let n = 1; n <= 8; n++)
      for (let kids = 0; kids <= n; kids++)
        for (let P = 1; P <= all.length; P++) {
          const people = mix(n, kids);
          const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
          const pages = all.slice(0, P);
          const label = `n=${n} kids=${kids} P=${P}`;
          const plan = fallbackPlan(people, pages, budgets);
          expect(checkPlan(people, pages, plan, budgets), label).toEqual([]);
          everyChildEverywhere(people, pages, plan, label);
        }
  });

  it("a 3-child, 2-adult family gets all children everywhere and each adult on at least 2 pages, page 20 included", () => {
    const people = [
      person("mom", "adult"),
      person("dad", "adult"),
      person("a", "child-6-9"),
      person("b", "child-3-5"),
      person("c", "child-6-9"),
    ];
    const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
    const pages = personalizedPages(book).map((p: any) => p.number);
    const plan = fallbackPlan(people, pages, budgets);
    expect(checkPlan(people, pages, plan, budgets)).toEqual([]);
    everyChildEverywhere(people, pages, plan, "3 kids");
    for (const adult of ["mom", "dad"])
      expect(pages.filter((n: number) => plan[n].includes(adult)).length).toBeGreaterThanOrEqual(2);
    expect(plan[20].length).toBeGreaterThanOrEqual(4); // modern page with Judah: 3 children + an adult
    expect(plan[20].some((id: string) => id === "mom" || id === "dad")).toBe(true);
  });

  it("a 5-child family gets budgets above 4 and a valid plan", () => {
    const people = mix(6, 5);
    const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
    expect(Object.values(budgets).every((v) => (v as number) >= 5)).toBe(true);
    expect(Object.values(budgets).some((v) => (v as number) > 4)).toBe(true);
    const pages = personalizedPages(book).map((p: any) => p.number);
    expect(checkPlan(people, pages, fallbackPlan(people, pages, budgets), budgets)).toEqual([]);
  });

  it("a 1-child family behaves as before (budgets and a plan with both people)", () => {
    const people = mix(2, 1);
    expect(pageBudgets(book, [person("p0", "child-6-9")], HANUKKAH_PROFILE)).toEqual(
      pageBudgets(book, [], HANUKKAH_PROFILE),
    );
    const pages = personalizedPages(book).map((p: any) => p.number);
    const plan = fallbackPlan(people, pages, pageBudgets(book, people, HANUKKAH_PROFILE));
    expect(checkPlan(people, pages, plan, pageBudgets(book, people, HANUKKAH_PROFILE))).toEqual([]);
  });

  it("is deterministic and puts children first", () => {
    const people = mix(5, 2);
    const a = fallbackPlan(people, nums(6));
    const b = fallbackPlan(structuredClone(people), nums(6));
    expect(b).toEqual(a);
    expect(a[3].slice(0, 2)).toEqual(["p0", "p1"]);
  });

  it("throws on no people", () => {
    expect(() => fallbackPlan([], [3, 4])).toThrow(/too many people/);
  });
});

describe("grandparents only on the modern pages", () => {
  const pages = (): number[] => personalizedPages(book).map((p: any) => p.number as number);
  const modern = () => modernPageNumbers(book) as number[];
  const savta = person("savta", "older-adult", { role: "savta", name: "Savta Rina" });
  const saba = person("saba", "older-adult", { role: "saba", name: "Saba Eli" });
  const family = () => [
    person("ima", "adult", { role: "ima" }),
    person("abba", "adult", { role: "abba" }),
    savta,
    saba,
    person("k1", "child-6-9", { role: "child" }),
    person("k2", "child-2-5", { role: "child" }),
  ];

  it("finds the modern pages (the last two) and the grandparent roles", () => {
    expect(modern()).toEqual([19, 20]);
    expect(GRANDPARENT_ROLES).toEqual(["savta", "saba"]);
    expect(isGrandparent(savta)).toBe(true);
    expect(isGrandparent(person("ima", "adult", { role: "ima" }))).toBe(false);
  });

  it("gives the modern page with no heroes room for the whole family", () => {
    const b = pageBudgets(book, family(), HANUKKAH_PROFILE);
    expect(b[19]).toBe(6);
    expect(b[20]).toBe(3); // judah is on page 20: unchanged
    expect(b[3]).toBe(4); // historical pages unchanged
  });

  it("refuses a grandparent on a historical page and a grandparent left out of the modern pages", () => {
    const people = family();
    const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
    const plan = fallbackPlan(people, pages(), budgets, modern());
    expect(checkPlan(people, pages(), plan, budgets, modern())).toEqual([]);
    const bad = structuredClone(plan);
    bad[3] = ["k1", "k2", "savta"];
    bad[19] = bad[19].filter((id: string) => id !== "saba");
    bad[20] = bad[20].filter((id: string) => id !== "saba");
    const problems = checkPlan(people, pages(), bad, budgets, modern());
    expect(problems).toContain(
      "page 3: Savta Rina is a grandparent and appears only on the modern pages (19, 20), not on a historical page",
    );
    expect(problems).toContain("Saba Eli: appears on 0 page(s), needs at least 1 of the modern pages (19, 20)");
  });

  it("fallbackPlan keeps grandparents to the modern pages, the whole family on page 19", () => {
    const people = family();
    const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
    const plan = fallbackPlan(people, pages(), budgets, modern());
    for (const n of pages().filter((n) => !modern().includes(n))) {
      expect(plan[n].includes("savta") || plan[n].includes("saba"), `page ${n}`).toBe(false);
    }
    expect([...plan[19]].sort()).toEqual(people.map((p: any) => p.id).sort());
    expect(plan[3].length).toBeLessThanOrEqual(budgets[3]);
  });

  it("keeps the old behaviour without modern pages, and lets a grandparents-only family appear everywhere", () => {
    const people = family();
    const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
    const old = fallbackPlan(people, pages(), budgets);
    expect(pages().some((n) => n < 19 && (old[n].includes("savta") || old[n].includes("saba")))).toBe(true);
    const only = [savta, saba];
    const p2 = fallbackPlan(only, pages(), pageBudgets(book, only, HANUKKAH_PROFILE), modern());
    expect(checkPlan(only, pages(), p2, pageBudgets(book, only, HANUKKAH_PROFILE), modern())).toEqual([]);
    expect(p2[3].length).toBeGreaterThan(0);
  });

  it("works for every family mix with grandparents (fallback passes checkPlan)", () => {
    for (const kids of [0, 1, 2, 3]) {
      for (const grands of [1, 2]) {
        for (const parents of [0, 1, 2]) {
          const people = [
            ...Array.from({ length: parents }, (_, i) => person(`p${i}`, "adult", { role: i ? "abba" : "ima" })),
            ...Array.from({ length: grands }, (_, i) => person(`g${i}`, "older-adult", { role: i ? "saba" : "savta" })),
            ...Array.from({ length: kids }, (_, i) => person(`k${i}`, "child-6-9", { role: "child" })),
          ];
          const budgets = pageBudgets(book, people, HANUKKAH_PROFILE);
          const label = `${parents} parents, ${grands} grandparents, ${kids} kids`;
          const plan = fallbackPlan(people, pages(), budgets, modern());
          expect(checkPlan(people, pages(), plan, budgets, modern()), label).toEqual([]);
        }
      }
    }
  });
});

describe("buildOrderBook", () => {
  const pz = () =>
    makePersonalization({
      orderId: "o1",
      foundation: book,
      family: { titleLine: "T", people: [person("dad")] },
      plan: { 4: ["dad"] },
      createdAt: "2026-01-01T00:00:00Z",
    });

  it("returns a new book without mutating the foundation", () => {
    const before = JSON.stringify(book);
    const out = buildOrderBook(
      book,
      pz(),
      {
        4: { image: { file: "orders/o1/images/p4.png" }, coloring: { file: "orders/o1/coloring/p4.png" } },
      },
      HANUKKAH_PROFILE,
    );
    expect(JSON.stringify(book)).toBe(before);
    expect(out).not.toBe(book);
    expect(out.pages).not.toBe(book.pages);
    expect(book.personalization).toBeUndefined();
    const p4 = out.pages.find((p: any) => p.number === 4);
    expect(p4.image.file).toBe("orders/o1/images/p4.png");
    expect(p4.image.alt).toBe(book.pages.find((p: any) => p.number === 4).image.alt); // merged, not replaced
    expect(p4.coloring.file).toBe("orders/o1/coloring/p4.png");
    expect(out.personalization.orderId).toBe("o1");
  });

  it("keeps all story text identical", () => {
    const out = buildOrderBook(book, pz(), { 4: { image: { file: "orders/o1/images/p4.png" } } }, HANUKKAH_PROFILE);
    expect(out.pages.map((p: any) => [p.number, p.title, p.text])).toEqual(
      book.pages.map((p: any) => [p.number, p.title, p.text]),
    );
    expect(out.glossary).toEqual(book.glossary);
  });

  it("does not alias the personalization or replaced objects", () => {
    const personalization = pz();
    const replaced = { 4: { image: { file: "orders/o1/images/p4.png" } } };
    const out = buildOrderBook(book, personalization, replaced, HANUKKAH_PROFILE);
    personalization.people.length = 0;
    replaced[4].image.file = "changed";
    expect(out.personalization.people).toHaveLength(1);
    expect(out.pages.find((p: any) => p.number === 4).image.file).toBe("orders/o1/images/p4.png");
  });

  it("adds hiddenMouse { hint } only to a replaced page with a picture and a found mouse", () => {
    const fam = personalizedPages(book).map((p: any) => p.number as number);
    const [a, b, c] = fam;
    const out = buildOrderBook(
      book,
      pz(),
      {
        [a]: { image: { file: "orders/o1/images/a.png" }, hiddenMouse: { hint: "  under the   table on the left " } },
        [b]: { image: { file: "orders/o1/images/b.png" } },
        [c]: { coloring: { file: "orders/o1/coloring/c.png" }, hiddenMouse: { hint: "on the shelf" } },
      },
      HANUKKAH_PROFILE,
    );
    const byNum = (n: number) => out.pages.find((p: any) => p.number === n);
    expect(byNum(a).hiddenMouse).toEqual({ hint: "under the table on the left" });
    expect(byNum(b).hiddenMouse).toBeUndefined(); // drawn, but no mouse found
    expect(byNum(c).hiddenMouse).toBeUndefined(); // no picture drawn for the family
    const withMouse = out.pages.filter((p: any) => "hiddenMouse" in p).map((p: any) => p.number);
    expect(withMouse).toEqual([a]); // foundation pages never get one
  });

  it("drops an unusable hint and any hiddenMouse the foundation carries", () => {
    const n = personalizedPages(book)[0].number;
    const base = structuredClone(book);
    base.pages[1].hiddenMouse = { hint: "stray" };
    for (const hint of ["", "   ", 7, null, "x".repeat(MOUSE_HINT_MAX + 1)]) {
      const out = buildOrderBook(
        base,
        pz(),
        {
          [n]: { image: { file: "orders/o1/images/a.png" }, hiddenMouse: { hint } },
        },
        HANUKKAH_PROFILE,
      );
      expect(
        out.pages.some((p: any) => "hiddenMouse" in p),
        String(hint),
      ).toBe(false);
    }
  });

  it("mouseHint trims, collapses spaces and allows at most 160 characters", () => {
    expect(MOUSE_HINT_MAX).toBe(160);
    expect(mouseHint(" by the\n jar ")).toBe("by the jar");
    expect(mouseHint("x".repeat(160))).toHaveLength(160);
    for (const v of ["x".repeat(161), "", " ", null, undefined, 3, {}]) expect(mouseHint(v)).toBeNull();
  });

  it("throws on a page that is not personalized, and does not build", () => {
    expect(() => buildOrderBook(book, pz(), { 1: { image: { file: "x.png" } } }, HANUKKAH_PROFILE)).toThrow(
      "page 1 is not a personalized page",
    );
    expect(() => buildOrderBook(book, pz(), { 2: { image: { file: "x.png" } } }, HANUKKAH_PROFILE)).toThrow(
      /page 2 is not a personalized page/,
    );
  });
});

describe("makePersonalization", () => {
  const family = {
    titleLine: "For the Levis",
    dedication: "For Noa",
    people: [
      {
        id: "dad",
        name: "Dad",
        role: "abba",
        ageGroup: "adult",
        photos: ["/home/x/photos/dad/a.jpg"],
        description: "tall, red beard",
        mode: "reference",
      },
      { id: "kid", name: "Kid", role: "child", ageGroup: "child-6-9" },
    ],
  };

  it("builds the block with sorted pages and per-person modes", () => {
    const out = makePersonalization({
      orderId: "o1",
      foundation: book,
      family,
      plan: { 10: ["kid"], 4: ["dad", "kid"] },
      modes: { kid: "reference" },
      createdAt: "2026-01-01T00:00:00Z",
    });
    expect(out.orderId).toBe("o1");
    expect(out.foundationVersion).toBe(book.version);
    expect(out.createdAt).toBe("2026-01-01T00:00:00Z");
    expect(out.titleLine).toBe("For the Levis");
    expect(out.dedication).toBe("For Noa");
    expect(out.pages).toEqual([
      { number: 4, members: ["dad", "kid"] },
      { number: 10, members: ["kid"] },
    ]);
    expect(out.people.map((p: any) => [p.id, p.mode])).toEqual([
      ["dad", "reference"],
      ["kid", "reference"],
    ]);
  });

  it("defaults the mode to described and omits an empty title line and dedication", () => {
    const out = makePersonalization({
      orderId: "o1",
      foundation: book,
      family: { people: [{ id: "kid", name: "Kid", role: "child", ageGroup: "child-6-9" }] },
      plan: { 4: ["kid"] },
      createdAt: "t",
    });
    expect(out.people[0].mode).toBe("described");
    expect("titleLine" in out).toBe(false);
    expect("dedication" in out).toBe(false);
  });

  it("never carries a photo path or an appearance description", () => {
    const out = makePersonalization({ orderId: "o1", foundation: book, family, plan: { 4: ["dad"] }, createdAt: "t" });
    const json = JSON.stringify(out);
    expect(json).not.toContain("/home/x");
    expect(json).not.toContain("a.jpg");
    expect(json).not.toContain("red beard");
    for (const p of out.people) expect(Object.keys(p).sort()).toEqual(["ageGroup", "id", "mode", "name", "role"]);
  });

  it("does not alias the plan's member arrays", () => {
    const plan = { 4: ["dad"] };
    const out = makePersonalization({ orderId: "o1", foundation: book, family, plan, createdAt: "t" });
    plan[4].push("kid");
    expect(out.pages[0].members).toEqual(["dad"]);
  });
});

describe("isChildAge", () => {
  it("is true for child-* and teen only", () => {
    expect(["child-2-5", "child-6-9", "child-10-13", "teen"].every(isChildAge)).toBe(true);
    expect(["adult", "older-adult", undefined, 3].some(isChildAge)).toBe(false);
  });
});
