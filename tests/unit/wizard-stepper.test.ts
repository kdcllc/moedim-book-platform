// The wizard's step list (src/create/stepper.ts) and "Your book so far" panel (src/create/book-panel.ts).
// biome-ignore-all lint/style/useNamingConvention: the expected keys are the panel's row labels
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OrderView, WIZARD_STEPS, type WizardStep } from "../../src/create/api-types";
import { createBookPanel } from "../../src/create/book-panel";
import { centerCurrentStep, renderStepper } from "../../src/create/stepper";
import { FakeElement, fakeDocument, must } from "./fake-dom";

let wide: boolean;

beforeEach(() => {
  wide = true;
  vi.stubGlobal("document", fakeDocument());
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({ matches: query === "(min-width: 60rem)" && wide, addEventListener: () => {} }),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("renderStepper", () => {
  const draw = (current: WizardStep, furthest: WizardStep | null, hasOrder = true) => {
    const gone: WizardStep[] = [];
    const nav = renderStepper({ current, furthest, hasOrder, go: (s) => gone.push(s) }) as unknown as FakeElement;
    const items = nav.byTag("li");
    const marks = items.map((li) => must(li.byClass("step-mark")[0]).textContent);
    const links = items.flatMap((li) => li.byTag("button"));
    return { nav, items, marks, links, gone };
  };

  it("lists all ten steps: done before the current one, the current one marked, the rest not done", () => {
    const { nav, items, marks } = draw("photos", "photos");
    expect(nav.getAttribute("aria-label")).toBe("Steps");
    expect(items).toHaveLength(WIZARD_STEPS.length);
    expect(marks).toEqual(["✓", "✓", "▶", "○", "○", "○", "○", "○", "○", "○"]);
    const current = must(nav.querySelector("[aria-current=step]"));
    expect(current.textContent).toBe("Photos");
    expect(nav.all().filter((e) => e.getAttribute("aria-current"))).toHaveLength(1);
    expect(must(items[0]).textContent).toContain(", done");
    expect(must(items[3]).textContent).toContain(", not done yet");
    expect(must(nav.byClass("stepper-line")[0]).textContent).toBe("Step 3 of 10: Photos");
  });

  it("links only the steps that can be opened, and the link goes there", () => {
    const { links, gone, items } = draw("photos", "characters");
    // earlier steps and reached later ones; never the current one or a step past the furthest
    expect(links.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Step 1, Start",
      "Step 2, Family",
      "Step 4, Describe",
      "Step 5, Characters",
    ]);
    expect(must(items[5]).byTag("button")).toEqual([]);
    expect(must(items[5]).textContent).toContain("Step 6, Dedication");
    must(links[1]).emit("click");
    expect(gone).toEqual(["family"]);
  });

  it("counts steps before the furthest one as done when looking back", () => {
    const { marks } = draw("family", "characters");
    expect(marks.slice(0, 6)).toEqual(["✓", "▶", "✓", "✓", "○", "○"]);
  });

  it("has no links without an order", () => {
    expect(draw("start", null, false).links).toEqual([]);
    expect(draw("photos", "photos", false).links).toEqual([]);
  });
});

describe("centerCurrentStep", () => {
  it("scrolls the strip so the current step sits in the middle", () => {
    const root = new FakeElement("div");
    const list = new FakeElement("ol");
    list.className = "steps";
    list.clientWidth = 300;
    const li = new FakeElement("li");
    li.offsetLeft = 500;
    li.offsetWidth = 100;
    const cur = new FakeElement("span");
    cur.setAttribute("aria-current", "step");
    li.append(cur);
    list.append(li);
    root.append(list);
    centerCurrentStep(root as unknown as HTMLElement);
    expect(list.scrollLeft).toBe(400);
  });
});

describe("createBookPanel", () => {
  const order = (over: Record<string, unknown> = {}): OrderView =>
    ({
      family: { people: [] },
      photos: {},
      run: { state: "idle", until: null },
      ...over,
    }) as unknown as OrderView;

  const panel = () => {
    const p = createBookPanel();
    const root = p.root as unknown as FakeElement;
    const rows = () =>
      Object.fromEntries(
        must(root.byTag("dl")[0]).childNodes.map((row) => {
          const r = row as FakeElement;
          return [must(r.byTag("dt")[0]).textContent, must(r.byClass("book-value")[0]).textContent];
        }),
      );
    const links = () => root.byClass("book-change").map((a) => a.getAttribute("href"));
    const update = (
      o: OrderView | null,
      current: WizardStep = "summary",
      furthest: WizardStep | null = current,
      titles = new Map<string, string>(),
    ) => p.update(o, current, furthest, titles);
    return { root, rows, links, update };
  };

  it("is hidden without an order", () => {
    const p = panel();
    expect(p.root.hidden).toBe(true);
    p.update(order());
    expect(p.root.hidden).toBe(false);
    p.update(null);
    expect(p.root.hidden).toBe(true);
  });

  it('shows "Not yet" and zero counts for a new order, with the book id as its title', () => {
    const p = panel();
    p.update(order());
    expect(p.rows()).toEqual({
      Book: "hanukkah",
      Family: "Not yet",
      Photos: "0",
      Characters: "0",
      Dedication: "Not yet",
      Delivery: "Not yet",
    });
  });

  it("shows the catalog title, names, counts and dedication", () => {
    const p = panel();
    const o = order({
      baseBook: "purim-story",
      family: { people: [{ name: "Ada" }, { name: "Bo" }], dedication: "For Ada" },
      photos: { a: [1, 2], b: [1] },
      sheets: { a: "x", b: "y" },
    });
    p.update(o);
    expect(p.rows()).toMatchObject({
      Book: "purim story",
      Family: "Ada, Bo",
      Photos: "3",
      Characters: "2",
      Dedication: "For Ada",
    });
    p.update(o, "summary", "summary", new Map([["purim-story", "The Story of Purim"]]));
    expect(p.rows().Book).toBe("The Story of Purim");
  });

  it("cuts a dedication only past 60 characters", () => {
    const p = panel();
    p.update(order({ family: { people: [], dedication: "d".repeat(60) } }));
    expect(p.rows().Dedication).toBe("d".repeat(60));
    p.update(order({ family: { people: [], dedication: "d".repeat(61) } }));
    expect(p.rows().Dedication).toBe(`${"d".repeat(60)}…`);
  });

  it.each([
    [{ share: { token: "t" }, readerUrl: "/x" }, "Ready and shared"],
    [{ readerUrl: "/x" }, "Ready"],
    [{ pdfUrl: "/x" }, "Ready"],
    [{ run: { state: "running", until: "book" } }, "Being made"],
    [{ run: { state: "running", until: "sheets" } }, "Not yet"],
  ])("delivery for %j is %s", (over, want) => {
    const p = panel();
    p.update(order(over));
    expect(p.rows().Delivery).toBe(want);
  });

  it('offers "Change" only for rows whose step can be opened', () => {
    const p = panel();
    p.update(order(), "start", null);
    expect(p.links()).toEqual([]);
    p.update(order(), "photos", "characters");
    expect(p.links()).toEqual(["#/start", "#/family", "#/characters"]);
  });

  it("does not redraw when nothing changed", () => {
    const p = panel();
    p.update(order());
    const first = must(p.root.byTag("dl")[0]).childNodes[0];
    p.update(order());
    expect(must(p.root.byTag("dl")[0]).childNodes[0]).toBe(first);
  });

  it("is a plain heading when wide, a closed reachable block when narrow", () => {
    const big = panel().root;
    expect(big.byTag("summary")).toEqual([]);
    expect(big.byTag("details")).toEqual([]);
    expect(must(big.byTag("h2")[0]).textContent).toBe("Your book so far");
    wide = false;
    const small = panel().root;
    expect(must(small.byTag("details")[0]).open).toBe(false);
    expect(must(small.byTag("summary")[0]).tabIndex).toBe(0);
  });
});
