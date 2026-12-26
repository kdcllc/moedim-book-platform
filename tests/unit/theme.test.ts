// The System / Light / Dark choice (src/shared/theme.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, mountThemeToggle, readTheme, saveTheme, THEME_KEY } from "../../src/shared/theme";
import { type FakeElement, fakeDocument, must } from "./fake-dom";

let stored: Map<string, string>;
let doc: ReturnType<typeof fakeDocument>;
let onStorage: ((ev: { key: string | null }) => void)[];

const storage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => {
    stored.set(k, v);
  },
};
const root = () => doc.documentElement as unknown as HTMLElement;
const broken = () => {
  throw new Error("SecurityError");
};

beforeEach(() => {
  stored = new Map();
  doc = fakeDocument();
  onStorage = [];
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", {
    addEventListener: (type: string, fn: (ev: { key: string | null }) => void) => {
      if (type === "storage") onStorage.push(fn);
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("readTheme", () => {
  it("is system with nothing stored or an unknown value, else the stored choice", () => {
    expect(readTheme()).toBe("system");
    stored.set(THEME_KEY, "purple");
    expect(readTheme()).toBe("system");
    for (const v of ["light", "dark"] as const) {
      stored.set(THEME_KEY, v);
      expect(readTheme()).toBe(v);
    }
  });

  it("is system when storage cannot be read", () => {
    expect(readTheme({ getItem: broken })).toBe("system");
  });
});

describe("applyTheme", () => {
  it("sets data-theme for light and dark and removes it for system", () => {
    applyTheme("dark", root());
    expect(doc.documentElement.getAttribute("data-theme")).toBe("dark");
    applyTheme("light");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    applyTheme("system");
    expect(doc.documentElement.getAttribute("data-theme")).toBeNull();
  });
});

describe("saveTheme", () => {
  it("stores the choice under the shared key", () => {
    saveTheme("dark");
    expect(stored.get("moedim-theme")).toBe("dark");
  });

  it("ignores a storage failure", () => {
    vi.stubGlobal("localStorage", { getItem: broken, setItem: broken });
    expect(() => saveTheme("dark")).not.toThrow();
  });
});

describe("mountThemeToggle", () => {
  const mount = () => mountThemeToggle() as unknown as FakeElement;
  const radios = (g: FakeElement) => g.byTag("input");
  const checked = (g: FakeElement) =>
    radios(g)
      .filter((r) => r.checked)
      .map((r) => r.value);

  it("offers the three choices with the stored one checked", () => {
    stored.set(THEME_KEY, "dark");
    const g = mount();
    expect(must(g.byTag("legend")[0]).textContent).toBe("Theme");
    expect(g.byTag("label").map((l) => l.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(radios(g).map((r) => r.type)).toEqual(["radio", "radio", "radio"]);
    expect(checked(g)).toEqual(["dark"]);
  });

  it("applies and stores a choice on change", () => {
    const g = mount();
    expect(checked(g)).toEqual(["system"]);
    must(radios(g)[2]).emit("change");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(stored.get(THEME_KEY)).toBe("dark");
    must(radios(g)[0]).emit("change");
    expect(doc.documentElement.getAttribute("data-theme")).toBeNull();
    expect(stored.get(THEME_KEY)).toBe("system");
  });

  it("gives each toggle its own radio group name", () => {
    expect(must(radios(mount())[0]).name).not.toBe(must(radios(mount())[0]).name);
  });

  it("follows a change made in another tab, and ignores other keys", () => {
    const g = mount();
    stored.set(THEME_KEY, "light");
    must(onStorage[0])({ key: "something-else" });
    expect(checked(g)).toEqual(["system"]);
    must(onStorage[0])({ key: THEME_KEY });
    expect(checked(g)).toEqual(["light"]);
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    stored.clear();
    must(onStorage[0])({ key: null });
    expect(checked(g)).toEqual(["system"]);
    expect(doc.documentElement.getAttribute("data-theme")).toBeNull();
  });
});
