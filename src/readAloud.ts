export type ReadSpeed = "slow" | "normal" | "fast";

export interface ReadAloudSettings {
  /** voiceURI of the chosen voice (device or online); null = the device's default voice. */
  voiceURI: string | null;
  speed: ReadSpeed;
}

export const DEFAULT_READ_SETTINGS: Readonly<ReadAloudSettings> = Object.freeze({
  voiceURI: null,
  speed: "normal",
});

export const SPEED_RATES: Readonly<Record<ReadSpeed, number>> = Object.freeze({
  slow: 0.85,
  normal: 0.95,
  fast: 1.15,
});

const SPEEDS: readonly ReadSpeed[] = ["slow", "normal", "fast"];

/** Reads saved settings; anything missing or invalid falls back to the defaults. Never throws. */
export function parseReadSettings(raw: string | null | undefined): ReadAloudSettings {
  const out: ReadAloudSettings = { ...DEFAULT_READ_SETTINGS };
  if (!raw) return out;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return out;
  const o = data as Record<string, unknown>;
  if (typeof o.voiceURI === "string" && o.voiceURI !== "") out.voiceURI = o.voiceURI;
  if (typeof o.speed === "string" && (SPEEDS as readonly string[]).includes(o.speed)) out.speed = o.speed as ReadSpeed;
  return out;
}

/** BCP 47 language for speech: the book's language, English by default. */
export function speechLang(bookLanguage: string | undefined): string {
  return !bookLanguage || bookLanguage === "en" ? "en-US" : bookLanguage;
}

// Some browsers list voices with an empty or missing lang; those match no language.
function primary(lang: string | undefined): string {
  return (lang ?? "").toLowerCase().replace(/_/g, "-").split("-")[0] ?? "";
}

/**
 * Voices in the given language, split into on-device voices (localService true or missing)
 * and online voices (localService false). Input order is kept.
 */
export function groupVoices<V extends { lang?: string; localService?: boolean }>(
  voices: readonly V[],
  lang: string,
): { device: V[]; online: V[] } {
  const want = primary(lang);
  const device: V[] = [];
  const online: V[] = [];
  for (const v of voices) {
    if (!want || primary(v.lang) !== want) continue;
    if (v.localService === false) online.push(v);
    else device.push(v);
  }
  return { device, online };
}

/**
 * The voice to speak with. An online voice is used only while the device is online; otherwise
 * `fellBack` is true and the device default is used. An unlisted saved voice is not a fallback.
 */
export function resolveVoice<V extends { voiceURI: string }>(
  device: readonly V[],
  online: readonly V[],
  voiceURI: string | null,
  isOnline: boolean,
): { voice: V | undefined; fellBack: boolean } {
  if (voiceURI === null) return { voice: undefined, fellBack: false };
  const d = device.find((v) => v.voiceURI === voiceURI);
  if (d) return { voice: d, fellBack: false };
  const o = online.find((v) => v.voiceURI === voiceURI);
  if (o) return isOnline ? { voice: o, fellBack: false } : { voice: undefined, fellBack: true };
  return { voice: undefined, fellBack: false };
}

export function speechRate(speed: ReadSpeed): number {
  return SPEED_RATES[speed];
}
