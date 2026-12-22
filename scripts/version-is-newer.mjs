#!/usr/bin/env node
// Exit 0 when version A is newer than version B (x.y.z, numeric parts), else exit 1.
// Used by CI to decide whether a pull request already raised the version.
// Usage: node scripts/version-is-newer.mjs <a> <b>

/** -1, 0 or 1 comparing "x.y.z" strings by their numeric parts; a pre-release suffix is ignored. */
export function compareVersions(a, b) {
  const parts = (v) =>
    String(v)
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parts(a),
    pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [a, b] = process.argv.slice(2);
  if (!a || !b) {
    console.error("usage: version-is-newer.mjs <a> <b>");
    process.exit(2);
  }
  process.exit(compareVersions(a, b) > 0 ? 0 : 1);
}
