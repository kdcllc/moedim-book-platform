#!/usr/bin/env node
// Identifier leak check for a public repository. Node built-ins only.
//
// Usage: node scripts/repo/check-identifiers.mjs [--root <dir>] [--allowlist <file>] [--assert-allowlist <file>] [--help]
// Output: one finding per line as `path:line: kind: <masked value>` (the first 3 characters, then an ellipsis; a full value is
// never printed), then a summary line. Findings are sorted by path, then line. Exit 0 clean, 1 findings, 2 usage error.
//
// What it scans: the files `git ls-files --cached --others --exclude-standard` lists under --root (default: the current
// working directory). When that list is empty or there is no git index it walks the tree, honouring .gitignore and skipping
// .git/ and node_modules/. Binary files and the integrity/resolved lines of package-lock.json are skipped, and so are the
// scanner's own config files (scripts/repo/identifier-allowlist.json and .gitleaks.toml) by exact path.
//
// What it flags: GUIDs, email addresses, Azure hostnames (a host whose first label is a `<placeholder>`, an interpolation
// `${...}` / `$name` (a GitHub `${{ ... }}` expression too), or empty, as in a bare `.suffix`, is a placeholder and not a finding), AccountKey=, SharedAccessSignature
// and sig=, private key headers, and /home/<name>/ and C:\Users\<name>\ paths. A finding that an allowlist entry covers
// (value and, when the entry has `paths`, the file) is not reported.
//
// Allowlist file (default scripts/repo/identifier-allowlist.json next to this script): a JSON array of entries
//   { "match": "<exact value>" | "regex": "<pattern, matched against the whole value>", "flags": "i"?, "paths": ["<glob>"]?, "reason": "<text>" }
// or, for the test fixtures that plant fake values on purpose, { "any": true, "paths": ["<glob>", ...], "reason": "<text>" }
// (every finding in those paths; "paths" is required).
//
// --assert-allowlist <file>: instead of scanning, exit 1 when any allowlist entry (any scope) matches a line of <file> (a
// list of real values, one per line), naming the entry; exit 0 when none does. `any` entries are path-only and not tested.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `Usage: node scripts/repo/check-identifiers.mjs [--root <dir>] [--allowlist <file>] [--assert-allowlist <file>] [--help]

Fails on any Azure identifier, email address, Azure hostname, key material or personal path that the allowlist does not cover.
Prints one finding per line as "path:line: kind: <masked value>" (first 3 characters then an ellipsis), then a summary.
  --root <dir>               tree to scan (default: the current working directory)
  --allowlist <file>         allowlist JSON (default: scripts/repo/identifier-allowlist.json next to this script)
  --assert-allowlist <file>  check that no allowlist entry matches a line of <file> (real values, one per line); no scan
Exit codes: 0 clean, 1 findings, 2 usage error.`;

const OWN_CONFIG = new Set(["scripts/repo/identifier-allowlist.json", ".gitleaks.toml"]);

const HOST_SUFFIXES = [
  "azure.com",
  "azure.net",
  "windows.net",
  "azurewebsites.net",
  "azure-api.net",
  "azurecr.io",
  "azurecontainerapps.io",
  "azurestaticapps.net",
  "ciamlogin.com",
  "onmicrosoft.com",
].map((s) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&"));

// Each pattern: kind, regex (global), optional filter on the match.
const PATTERNS = [
  { kind: "guid", re: /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi },
  { kind: "email", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g },
  {
    kind: "azure-host",
    // The whole hostname token, including a leading placeholder such as <name>, ${name} or $name.
    re: new RegExp(`[A-Za-z0-9_.<>${"$"}{}-]*\\.(?:${HOST_SUFFIXES.join("|")})(?![A-Za-z0-9-])`, "gi"),
    skip: (m) => isPlaceholderHost(m),
  },
  { kind: "account-key", re: /AccountKey=/g },
  { kind: "sas", re: /SharedAccessSignature|\bsig=/g },
  { kind: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/g },
  { kind: "path", re: /\/home\/[A-Za-z0-9._-]+\//g },
  { kind: "path", re: /[A-Za-z]:\\Users\\[^\\\s"']+\\/gi },
];

/** A host is a placeholder when its first label is empty (a bare suffix), `<...>`, `${...}` or `$name`. */
function isPlaceholderHost(host) {
  const first = host.split(".")[0];
  return (
    first === "" ||
    /^<[^<>\s]+>(?:-[A-Za-z0-9-]*)?$/.test(first) ||
    /^\$\{[^}]*\}?/.test(first) ||
    /^\$[A-Za-z_]\w*$/.test(first) ||
    /^\}+(?:-[A-Za-z0-9-]*)?$/.test(first)
  );
}

const mask = (v) => `${v.slice(0, 3)}…`;

// ---- globs ---------------------------------------------------------------------------------------------------------

function globToRegex(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// ---- allowlist -----------------------------------------------------------------------------------------------------

function loadAllowlist(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(raw)) throw new Error("the allowlist must be a JSON array");
  return raw.map((e, i) => {
    const forms = ["match", "regex", "any"].filter((k) => k in e);
    if (forms.length !== 1) throw new Error(`allowlist entry ${i}: needs exactly one of match, regex, any`);
    if (typeof e.reason !== "string" || !e.reason.trim()) throw new Error(`allowlist entry ${i}: reason is required`);
    if (e.any && !(Array.isArray(e.paths) && e.paths.length))
      throw new Error(`allowlist entry ${i}: an "any" entry needs paths`);
    return {
      index: i,
      entry: e,
      re: "regex" in e ? new RegExp(`^(?:${e.regex})$`, e.flags ?? "") : null,
      reSearch: "regex" in e ? new RegExp(e.regex, e.flags ?? "") : null,
      paths: Array.isArray(e.paths) ? e.paths.map(globToRegex) : null,
    };
  });
}

function allowed(list, path, value) {
  for (const a of list) {
    if (a.paths && !a.paths.some((p) => p.test(path))) continue;
    if ("any" in a.entry) return true;
    if ("match" in a.entry ? a.entry.match === value : a.re.test(value)) return true;
  }
  return false;
}

const describe = (a) =>
  `entry ${a.index} (${"match" in a.entry ? `match ${JSON.stringify(a.entry.match)}` : `regex ${JSON.stringify(a.entry.regex)}`}; reason: ${a.entry.reason})`;

function assertAllowlist(list, file) {
  const lines = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const bad = [];
  for (const a of list) {
    if ("any" in a.entry) continue;
    for (const line of lines) {
      const hit = "match" in a.entry ? line.toLowerCase().includes(a.entry.match.toLowerCase()) : a.reSearch.test(line);
      if (hit) {
        bad.push(`allowlist ${describe(a)} matches a real value (${mask(line)})`);
        break;
      }
    }
  }
  for (const b of bad) console.log(b);
  console.log(`${bad.length} allowlist ${bad.length === 1 ? "entry matches" : "entries match"} a real value`);
  return bad.length ? 1 : 0;
}

// ---- file list -----------------------------------------------------------------------------------------------------

function gitFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
    return [...new Set(out.toString("utf8").split("\0").filter(Boolean))];
  } catch {
    return [];
  }
}

function gitignoreRules(root) {
  const f = join(root, ".gitignore");
  if (!existsSync(f)) return [];
  const rules = [];
  for (let line of readFileSync(f, "utf8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#")) continue;
    let neg = false;
    if (line.startsWith("!")) {
      neg = true;
      line = line.slice(1);
    }
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.startsWith("/") || line.includes("/");
    line = line.replace(/^\//, "");
    const body = globToRegex(line).source.slice(1, -1);
    rules.push({ neg, dirOnly, re: new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`) });
  }
  return rules;
}

function walkFiles(root) {
  const rules = gitignoreRules(root);
  const ignored = (rel, isDir) => {
    let res = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) res = !r.neg;
    return res;
  };
  const out = [];
  const visit = (dir) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.name === ".git" || d.name === "node_modules") continue;
      const abs = join(dir, d.name);
      const rel = relative(root, abs).split(sep).join("/");
      if (d.isDirectory()) {
        if (!ignored(rel, true)) visit(abs);
      } else if (d.isFile() && !ignored(rel, false)) out.push(rel);
    }
  };
  visit(root);
  return out;
}

// ---- scan ----------------------------------------------------------------------------------------------------------

function scan(root, list) {
  let files = gitFiles(root);
  if (!files.length) files = walkFiles(root);
  files = [...new Set(files.map((f) => f.split(sep).join("/")))].sort();
  const findings = [];
  for (const rel of files) {
    if (OWN_CONFIG.has(rel)) continue;
    const abs = join(root, rel);
    let buf;
    try {
      if (!statSync(abs).isFile()) continue;
      buf = readFileSync(abs);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8000).includes(0)) continue;
    const isLock = rel === "package-lock.json" || rel.endsWith("/package-lock.json");
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n];
      if (isLock && /"(?:integrity|resolved)"\s*:/.test(line)) continue;
      for (const p of PATTERNS) {
        for (const m of line.matchAll(p.re)) {
          const value = m[0];
          if (p.skip?.(value)) continue;
          if (allowed(list, rel, value)) continue;
          findings.push({ rel, line: n + 1, kind: p.kind, value });
        }
      }
    }
  }
  findings.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line));
  return { findings, scanned: files.length };
}

// ---- main ----------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    allowlist: join(dirname(fileURLToPath(import.meta.url)), "identifier-allowlist.json"),
    assert: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--root" || a === "--allowlist" || a === "--assert-allowlist") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return { error: `${a} needs a value` };
      if (a === "--assert-allowlist") opts.assert = resolve(v);
      else opts[a.slice(2)] = resolve(v);
    } else return { error: `unknown argument ${a}` };
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`check-identifiers: ${opts.error}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  if (!existsSync(opts.root) || !statSync(opts.root).isDirectory()) {
    console.error(`check-identifiers: no such directory ${opts.root}`);
    return 2;
  }
  let list;
  try {
    list = loadAllowlist(opts.allowlist);
  } catch (e) {
    console.error(`check-identifiers: cannot read the allowlist ${opts.allowlist}: ${e.message}`);
    return 2;
  }
  if (opts.assert) {
    if (!existsSync(opts.assert)) {
      console.error(`check-identifiers: no such file ${opts.assert}`);
      return 2;
    }
    return assertAllowlist(list, opts.assert);
  }
  const { findings, scanned } = scan(opts.root, list);
  for (const f of findings) console.log(`${f.rel}:${f.line}: ${f.kind}: ${mask(f.value)}`);
  console.log(`check-identifiers: ${findings.length} finding${findings.length === 1 ? "" : "s"} in ${scanned} files`);
  return findings.length ? 1 : 0;
}

process.exit(main());
