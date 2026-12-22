// Helpers shared by the book scripts.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Short fingerprint of a page's words. A picture scene is marked with the
 *  fingerprint of the text it was written for (image.forText). */
export function textHash(page) {
  const words = [...(page.text ?? []), ...(page.questions ?? [])].join("\n");
  return createHash("sha1").update(words).digest("hex").slice(0, 8);
}

/** A new, unused file name such as "images/p07-3fa2c1.jpg". */
export function freshFileName(dir, number, text, ext, taken, publicDir) {
  const hash = createHash("sha1").update(text).digest("hex").slice(0, 6);
  const base = `${dir}/p${String(number).padStart(2, "0")}-${hash}`;
  let name = `${base}.${ext}`;
  for (let k = 2; taken.has(name) || existsSync(join(publicDir, name)); k++) name = `${base}-${k}.${ext}`;
  taken.add(name);
  return name;
}

/** Words that make image models refuse a prompt. */
export const RISKY_WORDS = [/\bkill/i, /\bblood/i, /\bdead\b/i, /\battack/i, /\bstab/i, /\btortur/i];

/** Reads KEY=value lines from .env into process.env (values already set win). */
export function loadDotEnv(file = ".env") {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

/** The comment block at the top of a script (after the #! line), for --help. */
export function headerComment(source) {
  const lines = source.split("\n").slice(1);
  while (lines.length && lines[0].trim() === "") lines.shift(); // the formatter may leave a blank line after #!
  const end = lines.findIndex((l) => !l.startsWith("//"));
  return lines
    .slice(0, end < 0 ? lines.length : end)
    .map((l) => l.replace(/^\/\/ ?/, ""))
    .join("\n");
}
