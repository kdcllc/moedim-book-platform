#!/usr/bin/env node
// Copies "version" from package.json into public/book/book.json, so the book carries the same
// version as the app (the version names the offline caches; see README "Version and cache reset").
// `npm version …` runs this automatically (the "version" script in package.json).
//
// Usage: node scripts/sync-book-version.mjs [package.json] [book.json]
import { readFileSync, writeFileSync } from "node:fs";

/** Returns the book object with `version` set, keeping "version" right after title/subtitle. */
export function withVersion(book, version) {
  const out = {};
  let placed = false;
  for (const [key, value] of Object.entries(book)) {
    if (key === "version") continue;
    out[key] = value;
    if (!placed && key === (book.subtitle !== undefined ? "subtitle" : "title")) {
      out.version = version;
      placed = true;
    }
  }
  if (!placed) return { version, ...out };
  return out;
}

export function syncBookVersion(packagePath = "package.json", bookPath = "public/book/book.json") {
  const { version } = JSON.parse(readFileSync(packagePath, "utf8"));
  if (typeof version !== "string" || !version) throw new Error(`${packagePath} has no "version"`);
  const book = JSON.parse(readFileSync(bookPath, "utf8"));
  if (book.version === version) return { version, changed: false };
  writeFileSync(bookPath, JSON.stringify(withVersion(book, version), null, 2) + "\n");
  return { version, changed: true };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    const { version, changed } = syncBookVersion(process.argv[2], process.argv[3]);
    console.log(changed ? `book.json version set to ${version}` : `book.json already at version ${version}`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
