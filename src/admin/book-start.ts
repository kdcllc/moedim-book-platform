// Which first part a book opens on while it has no outline and no pages: Describe or Upload. The choice lives in this
// browser only (no API change); Describe is the fallback.
const key = (id: string): string => `moedim-admin-start:${id}`;

export function rememberStart(id: string, part: "describe" | "upload"): void {
  try {
    localStorage.setItem(key(id), part);
  } catch {
    // storage may be blocked; the fallback is Describe
  }
}

export function startOf(id: string): "describe" | "upload" {
  try {
    return localStorage.getItem(key(id)) === "upload" ? "upload" : "describe";
  } catch {
    return "describe";
  }
}
