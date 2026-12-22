import { afterEach, describe, expect, it, vi } from "vitest";
import { store } from "../../src/data";
import { speechText } from "../../src/pageView";
import {
  DEFAULT_READ_SETTINGS,
  groupVoices,
  parseReadSettings,
  resolveVoice,
  SPEED_RATES,
  speechLang,
  speechRate,
} from "../../src/readAloud";
import type { Book, Page } from "../../src/types";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("defaults and rates (R2, R3)", () => {
  it("has explicit defaults", () => {
    expect(DEFAULT_READ_SETTINGS).toEqual({ voiceURI: null, speed: "normal" });
  });
  it("has the three speed rates", () => {
    expect(SPEED_RATES).toEqual({ slow: 0.85, normal: 0.95, fast: 1.15 });
  });
});

describe("speechRate (R4)", () => {
  it("maps each speed to its rate", () => {
    expect(speechRate("slow")).toBe(0.85);
    expect(speechRate("normal")).toBe(0.95);
    expect(speechRate("fast")).toBe(1.15);
  });
});

describe("parseReadSettings (R5)", () => {
  it("returns defaults for empty or invalid input", () => {
    for (const raw of [null, undefined, "", "{nope", "[1]", "42", "null", '"x"']) {
      expect(parseReadSettings(raw)).toEqual(DEFAULT_READ_SETTINGS);
    }
  });
  it("accepts a full valid object", () => {
    const s = { voiceURI: "v1", speed: "fast" };
    expect(parseReadSettings(JSON.stringify(s))).toEqual(s);
  });
  it("keeps valid fields and defaults invalid or missing ones, dropping unknown", () => {
    const raw = JSON.stringify({ voiceURI: "v2", speed: "turbo", prayer: true, extra: 1 });
    const out = parseReadSettings(raw);
    expect(out).toEqual({ voiceURI: "v2", speed: "normal" });
    expect(parseReadSettings(JSON.stringify({ voiceURI: "", speed: "slow" }))).toEqual({
      voiceURI: null,
      speed: "slow",
    });
    expect("extra" in out).toBe(false);
  });
  it("returns a fresh object each time", () => {
    const a = parseReadSettings(null);
    a.speed = "fast";
    expect(DEFAULT_READ_SETTINGS.speed).toBe("normal");
    expect(parseReadSettings(null).speed).toBe("normal");
  });
});

describe("speechLang (R6)", () => {
  it("defaults to en-US", () => {
    expect(speechLang(undefined)).toBe("en-US");
    expect(speechLang("")).toBe("en-US");
    expect(speechLang("en")).toBe("en-US");
  });
  it("passes other values through", () => {
    expect(speechLang("fr-FR")).toBe("fr-FR");
    expect(speechLang("en-GB")).toBe("en-GB");
  });
});

describe("groupVoices (R1)", () => {
  const v = (lang: string, extra: { localService?: boolean } = {}) => ({ lang, name: lang, ...extra });
  it("matches by primary subtag, case-insensitively, _ like -, in input order", () => {
    const voices = [v("en-US"), v("fr-FR"), v("en-GB"), v("es"), v("en_AU"), v("EN"), v("enx-US")];
    expect(groupVoices(voices, "en-US").device.map((x) => x.lang)).toEqual(["en-US", "en-GB", "en_AU", "EN"]);
    expect(groupVoices(voices, "EN_gb").device.map((x) => x.lang)).toEqual(["en-US", "en-GB", "en_AU", "EN"]);
  });
  it("puts localService true or missing on device, false on online", () => {
    const voices = [
      v("en-US", { localService: false }),
      v("en-GB", { localService: true }),
      v("en-AU"),
      v("en-IN", { localService: false }),
      v("fr-FR", { localService: false }),
    ];
    const g = groupVoices(voices, "en-US");
    expect(g.device.map((x) => x.lang)).toEqual(["en-GB", "en-AU"]);
    expect(g.online.map((x) => x.lang)).toEqual(["en-US", "en-IN"]);
  });
  it("does not mutate input and handles empty", () => {
    const voices = [v("fr"), v("en")];
    const copy = [...voices];
    groupVoices(voices, "en");
    expect(voices).toEqual(copy);
    expect(groupVoices([], "en")).toEqual({ device: [], online: [] });
    expect(groupVoices(voices, "")).toEqual({ device: [], online: [] });
  });
});

describe("resolveVoice (R3)", () => {
  const dev = [{ voiceURI: "d1" }, { voiceURI: "d2" }];
  const onl = [{ voiceURI: "o1" }];
  it("null means the device default", () => {
    expect(resolveVoice(dev, onl, null, true)).toEqual({ voice: undefined, fellBack: false });
  });
  it("a device voice is used, online or not", () => {
    expect(resolveVoice(dev, onl, "d2", true)).toEqual({ voice: dev[1], fellBack: false });
    expect(resolveVoice(dev, onl, "d2", false)).toEqual({ voice: dev[1], fellBack: false });
  });
  it("an online voice is used while online", () => {
    expect(resolveVoice(dev, onl, "o1", true)).toEqual({ voice: onl[0], fellBack: false });
  });
  it("an online voice while offline falls back with a note", () => {
    expect(resolveVoice(dev, onl, "o1", false)).toEqual({ voice: undefined, fellBack: true });
  });
  it("an unlisted voice is the default with no fallback note", () => {
    expect(resolveVoice(dev, onl, "gone", true)).toEqual({ voice: undefined, fellBack: false });
    expect(resolveVoice(dev, onl, "gone", false)).toEqual({ voice: undefined, fellBack: false });
    expect(resolveVoice([], [], "x", true)).toEqual({ voice: undefined, fellBack: false });
  });
});

describe("groupVoices with a voice that has no lang", () => {
  it("skips the voice instead of failing", () => {
    const voices = [
      { voiceURI: "x", lang: undefined },
      { voiceURI: "e", lang: "en-GB" },
      { voiceURI: "y", lang: "" },
    ];
    expect(groupVoices(voices, "en-US").device.map((v) => v.voiceURI)).toEqual(["e"]);
    expect(groupVoices(voices, "").device).toEqual([]);
  });
});

describe("speechText (R9, R10)", () => {
  const book = { title: "Book", subtitle: "Sub", pages: [] } as unknown as Book;
  const page: Page = {
    number: 3,
    title: "Title",
    text: ["One.", "Two."],
    references: ["1 Macc 1"],
    image: { file: "x", alt: "Alt" },
  };

  it("reads the story paragraphs", () => {
    expect(speechText(page, book)).toBe("One.\n\nTwo.");
  });
  it("reads the questions after the story", () => {
    expect(speechText({ ...page, text: [], questions: ["Why?", "Who?"] }, book)).toBe("Why?\n\nWho?");
  });
  it("never includes the references or the picture description", () => {
    const t = speechText(page, book);
    for (const s of ["1 Macc", "Alt"]) expect(t).not.toContain(s);
  });
  it("reads the book title and subtitle on the cover", () => {
    expect(speechText({ ...page, number: 0, text: [] }, book)).toBe("Book. Sub");
  });
});

describe("store read settings (R11)", () => {
  function stubStorage() {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        data.set(k, v);
      },
    });
    return data;
  }

  it("round-trips under maccabees.readAloud", () => {
    const data = stubStorage();
    const s = { voiceURI: "v", speed: "slow" as const };
    store.setReadSettings(s);
    expect(data.has("maccabees.readAloud")).toBe(true);
    expect(store.getReadSettings()).toEqual(s);
  });
  it("returns defaults when nothing is stored or the value is corrupted", () => {
    const data = stubStorage();
    expect(store.getReadSettings()).toEqual(DEFAULT_READ_SETTINGS);
    data.set("maccabees.readAloud", "{broken");
    expect(store.getReadSettings()).toEqual(DEFAULT_READ_SETTINGS);
  });
  it("survives a throwing or missing storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(store.getReadSettings()).toEqual(DEFAULT_READ_SETTINGS);
    expect(() => store.setReadSettings({ ...DEFAULT_READ_SETTINGS })).not.toThrow();
    vi.unstubAllGlobals();
    expect(store.getReadSettings()).toEqual(DEFAULT_READ_SETTINGS);
  });
});
