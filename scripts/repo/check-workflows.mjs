#!/usr/bin/env node
// Workflow-safety checker for a public repository. Node built-ins only; a minimal line-based YAML reader below
// (it understands the shapes GitHub workflows use: top-level keys, jobs, job keys, folded and literal blocks).
//
// Usage: node scripts/repo/check-workflows.mjs [--dir <workflows dir>] [--scopes <variable-scopes.json>] [--help]
// Output: one finding per line as `path:job: rule`. Exit 0 clean, 1 findings, 2 usage error.
//
// Rules (see docs/public-repo/tf-variables.md for the scope model):
//   - no pull_request_target and no workflow_run trigger;
//   - a job that can run on pull_request (directly, or because a pull_request job calls its reusable workflow) must not use
//     a secret other than GITHUB_TOKEN, a variable other than AZURE_LOCATION and TFSTATE_*, `secrets: inherit`, or a
//     reusable workflow whose workflow-level env uses secrets, unless its `if:` holds the same-repo guard AND the Dependabot
//     guard (as a conjunction: an `||` that lets a pull_request through does not count), or excludes pull_request events
//     (`github.event_name != 'pull_request'`, or `== 'push'`/`'workflow_dispatch'`); the Dependabot guard is
//     `github.event.pull_request.user.login != 'dependabot[bot]'` (or `github.actor`);
//   - a caller job's `permissions:` must cover what every job of the local reusable workflow requests (GitHub fails the
//     run at startup otherwise);
//   - workflow-level env and other top-level expressions follow the same name, scope and pull_request rules;
//   - a secret that variable-scopes.json marks `env` is read only in a job that declares `environment:` and never in a
//     caller's with:/secrets:;
//   - every secrets.* / vars.* name is listed in variable-scopes.json;
//   - every workflow has a top-level `permissions:`;
//   - no plain scalar value that holds ": " or " #" in a way YAML rejects or cuts off (reported with its line);
//   - every third-party action (anything but actions/*) is pinned by a full commit SHA.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `Usage: node scripts/repo/check-workflows.mjs [--dir <workflows dir>] [--scopes <variable-scopes.json>] [--help]

Checks the GitHub workflows for public-repository safety. Prints one finding per line as "path:job: rule".
Exit codes: 0 clean, 1 findings, 2 usage error.
Defaults: --dir .github/workflows and --scopes scripts/repo/variable-scopes.json, both relative to the repository root.`;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function parseArgs(argv) {
  const opts = {
    dir: join(root, ".github/workflows"),
    scopes: join(root, "scripts/repo/variable-scopes.json"),
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--dir" || a === "--scopes") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return { error: `${a} needs a value` };
      opts[a.slice(2)] = resolve(v);
    } else return { error: `unknown argument ${a}` };
  }
  return opts;
}

// ---- minimal YAML reader -------------------------------------------------------------------------------------------

const indentOf = (l) => l.length - l.trimStart().length;
const isBlank = (l) => l.trim() === "";
const isComment = (l) => l.trim().startsWith("#");
const keyOf = (l) => {
  const m = /^\s*(?:-\s+)?["']?([A-Za-z0-9_.-]+)["']?\s*:(\s|$)/.exec(l);
  return m ? m[1] : null;
};

/** Lines of the block that starts at `start` (the key line) and continues while the indent is deeper than the key. */
function blockFrom(lines, start, keyIndent) {
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (isBlank(l)) {
      out.push(l);
      continue;
    }
    if (indentOf(l) <= keyIndent && !isComment(l)) break;
    out.push(l);
  }
  while (out.length > 1 && isBlank(out[out.length - 1])) out.pop();
  return out;
}

const stripComments = (ls) => ls.filter((l) => !isComment(l));

function parseWorkflow(text) {
  const lines = text.split(/\r?\n/);
  const top = {};
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (isBlank(l) || isComment(l) || indentOf(l) !== 0) continue;
    const k = keyOf(l);
    if (k && !(k in top)) top[k] = blockFrom(lines, i, 0);
  }
  const jobs = [];
  const jobsBlock = top.jobs ?? [];
  let jobIndent = -1;
  for (let i = 1; i < jobsBlock.length; i++) {
    const l = jobsBlock[i];
    if (isBlank(l) || isComment(l)) continue;
    if (jobIndent < 0) jobIndent = indentOf(l);
    if (indentOf(l) !== jobIndent) continue;
    const name = keyOf(l);
    if (!name) continue;
    const body = blockFrom(jobsBlock, i, jobIndent);
    const job = { name, lines: body, keys: {} };
    let keyIndent = -1;
    for (let j = 1; j < body.length; j++) {
      const bl = body[j];
      if (isBlank(bl) || isComment(bl)) continue;
      if (keyIndent < 0) keyIndent = indentOf(bl);
      if (indentOf(bl) !== keyIndent) continue;
      const k = keyOf(bl);
      if (k && !(k in job.keys)) job.keys[k] = blockFrom(body, j, keyIndent);
    }
    jobs.push(job);
  }
  return { top, jobs };
}

/** The value text of a key block: the key line without the key, plus continuation lines, comments removed, one line. */
function valueText(block) {
  if (!block) return "";
  const first = block[0].replace(/^\s*[^:]+:/, "").replace(/^\s*[>|][+-]?\d?\s*$/, "");
  return [first, ...stripComments(block.slice(1))].join(" ").replace(/\s+/g, " ").trim();
}

/** Plain (unquoted, not block) scalar values that YAML rejects (": ") or cuts off (" #" inside an open quote or ${{ }}).
 *  Returns [lineNumber, message]. Block scalars (| and >) and their content, quoted values and real comments are fine. */
function plainScalarProblems(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (isBlank(l)) continue;
    if (blockIndent >= 0) {
      if (indentOf(l) > blockIndent) continue;
      blockIndent = -1;
    }
    if (isComment(l)) continue;
    const m = /^(\s*(?:-\s+)*)(?:["']?[A-Za-z0-9_.-]+["']?)\s*:\s+(\S.*)$/.exec(l);
    if (!m) continue;
    let value = m[2];
    if (/^[|>][+-]?\d*\s*(#.*)?$/.test(value)) {
      blockIndent = indentOf(l);
      continue;
    }
    if (/^["'[{&*!]/.test(value)) continue;
    const cut = value.indexOf(" #");
    if (cut >= 0) {
      const before = value.slice(0, cut);
      const open = (before.match(/\$\{\{/g) ?? []).length > (before.match(/\}\}/g) ?? []).length;
      const quote = (before.match(/"/g) ?? []).length % 2 === 1 || (before.match(/'/g) ?? []).length % 2 === 1;
      if (open || quote) {
        out.push([i + 1, "plain scalar holds ' #' inside a quote or expression (YAML cuts it off; quote the value)"]);
        continue;
      }
      value = before; // a real comment starts here
    }
    if (value.includes(": ") || value.endsWith(":"))
      out.push([i + 1, "plain scalar holds ': ' (YAML rejects it; quote the value)"]);
  }
  return out;
}

// ---- rules ---------------------------------------------------------------------------------------------------------

const SAME_REPO = /github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository/;
const NOT_DEPENDABOT = /(github\.event\.pull_request\.user\.login|github\.actor)\s*!=\s*'dependabot\[bot\]'/;
const NOT_PR = /^github\.event_name\s*!=\s*'pull_request'$/;
const ONLY_EVENT = /^github\.event_name\s*==\s*'(push|workflow_dispatch)'$/;

// Evaluates an `if:` expression under the assumption that the event IS a pull_request. Result: null when the job cannot
// run (the expression is false for pull_request events), else the set of guard facts the expression guarantees.
// AND unions the facts, OR keeps only what every branch guarantees, anything unknown or negated guarantees nothing.
function guardFacts(expr) {
  let i = 0;
  const src = expr.replace(/^\s*\$\{\{|\}\}\s*$/g, "").trim();
  const ws = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  function atomEnd() {
    let depth = 0,
      q = null,
      j = i;
    for (; j < src.length; j++) {
      const c = src[j];
      if (q) {
        if (c === q) q = null;
        continue;
      }
      if (c === "'" || c === '"') {
        q = c;
        continue;
      }
      if (c === "(") depth++;
      else if (c === ")") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (src.startsWith("&&", j) || src.startsWith("||", j))) break;
    }
    return j;
  }
  const and = (a, b) => (a === null || b === null ? null : new Set([...a, ...b]));
  const or = (a, b) => (a === null ? b : b === null ? a : new Set([...a].filter((x) => b.has(x))));
  function parseOr() {
    let v = parseAnd();
    for (ws(); src.startsWith("||", i); ws()) {
      i += 2;
      v = or(v, parseAnd());
    }
    return v;
  }
  function parseAnd() {
    let v = parseAtom();
    for (ws(); src.startsWith("&&", i); ws()) {
      i += 2;
      v = and(v, parseAtom());
    }
    return v;
  }
  function parseAtom() {
    ws();
    if (src[i] === "(") {
      i++;
      const v = parseOr();
      ws();
      if (src[i] === ")") i++;
      return v;
    }
    const end = atomEnd();
    const t = src.slice(i, end).trim();
    i = end;
    if (t.startsWith("!") || /==\s*false\b|!=\s*true\b/.test(t)) return new Set();
    if (NOT_PR.test(t) || ONLY_EVENT.test(t)) return null;
    const f = new Set();
    if (SAME_REPO.test(t)) f.add("same-repo");
    if (NOT_DEPENDABOT.test(t)) f.add("not-dependabot");
    return f;
  }
  const v = parseOr();
  return v;
}

function guarded(ifExpr) {
  if (!ifExpr) return false;
  const f = guardFacts(ifExpr);
  return f === null || (f.has("same-repo") && f.has("not-dependabot"));
}

const PERM_RANK = { none: 0, read: 1, write: 2 };
/** Map of permission name to level from a `permissions:` key block, or null when the block is absent. */
function permsOf(block) {
  if (!block) return null;
  const m = new Map();
  for (const l of stripComments(block.slice(1))) {
    const mm = /^\s*([A-Za-z-]+):\s*(read|write|none)\s*$/.exec(l);
    if (mm) m.set(mm[1], mm[2]);
  }
  return m;
}

const refs = (text, ctx) =>
  [...text.matchAll(new RegExp(`\\b${ctx}\\.([A-Za-z_][A-Za-z0-9_]*)`, "g"))].map((m) => m[1]);
const allowedOnPr = (name) => name === "AZURE_LOCATION" || name.startsWith("TFSTATE_");

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`check-workflows: ${opts.error}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  if (!existsSync(opts.dir)) {
    console.error(`check-workflows: no such directory ${opts.dir}`);
    return 2;
  }
  let scopes;
  try {
    scopes = JSON.parse(readFileSync(opts.scopes, "utf8"));
  } catch (e) {
    console.error(`check-workflows: cannot read ${opts.scopes}: ${e.message}`);
    return 2;
  }
  if (!Array.isArray(scopes)) {
    console.error("check-workflows: variable-scopes.json must be an array");
    return 2;
  }
  const secretScope = new Map(scopes.filter((s) => s.kind === "secret").map((s) => [s.name, s]));
  const varScope = new Map(scopes.filter((s) => s.kind === "variable").map((s) => [s.name, s]));

  const files = readdirSync(opts.dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort();
  const wfs = new Map();
  for (const f of files) wfs.set(f, parseWorkflow(readFileSync(join(opts.dir, f), "utf8")));

  const findings = [];
  const add = (f, job, rule) => findings.push(`.github/workflows/${f}:${job}: ${rule}`);
  for (const f of files)
    for (const [n, msg] of plainScalarProblems(readFileSync(join(opts.dir, f), "utf8"))) add(f, `line ${n}`, msg);

  const onText = (wf) => stripComments(wf.top.on ?? wf.top["true"] ?? []).join("\n");
  const prTrigger = new Set();
  for (const [f, wf] of wfs) {
    const on = onText(wf);
    if (/\bpull_request_target\b/.test(on)) add(f, "*", "forbidden trigger pull_request_target");
    if (/\bworkflow_run\b/.test(on)) add(f, "*", "forbidden trigger workflow_run");
    if (/\bpull_request\b/.test(on)) prTrigger.add(f);
    if (!wf.top.permissions) add(f, "*", "no top-level permissions");
  }

  const localTarget = (job) => {
    const u = valueText(job.keys.uses);
    const m = /^\.\/\.github\/workflows\/([^\s]+)$/.exec(u);
    return m ? basename(m[1]) : null;
  };
  const jobIf = (job) => valueText(job.keys.if);

  // Workflows reached from an unguarded pull_request job, resolved through local reusable calls.
  const reachable = new Set(prTrigger);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [f, wf] of wfs) {
      if (!reachable.has(f)) continue;
      for (const job of wf.jobs) {
        const t = localTarget(job);
        if (t && wfs.has(t) && !guarded(jobIf(job)) && !reachable.has(t)) {
          reachable.add(t);
          changed = true;
        }
      }
    }
  }

  for (const [f, wf] of wfs) {
    for (const job of wf.jobs) {
      const body = stripComments(job.lines).join("\n");
      const prCapable = reachable.has(f) && !guarded(jobIf(job));
      const secretNames = refs(body, "secrets").filter((n) => n !== "GITHUB_TOKEN");
      const varNames = refs(body, "vars");

      // pins
      for (const l of stripComments(job.lines)) {
        const m = /^\s*(?:-\s+)?uses:\s*([^\s#]+)/.exec(l);
        if (!m) continue;
        const ref = m[1];
        if (ref.startsWith("./")) continue;
        const owner = ref.split("/")[0].toLowerCase();
        if (owner === "actions") continue;
        if (!/@[0-9a-f]{40}$/.test(ref)) add(f, job.name, `third-party action not pinned by SHA: ${ref}`);
      }

      // names missing from variable-scopes.json
      for (const n of new Set(secretNames))
        if (!secretScope.has(n)) add(f, job.name, `secret ${n} missing from variable-scopes.json`);
      for (const n of new Set(varNames))
        if (!varScope.has(n)) add(f, job.name, `variable ${n} missing from variable-scopes.json`);

      // environment-scoped secrets
      const hasEnv = Boolean(job.keys.environment);
      for (const n of new Set(secretNames)) {
        if (secretScope.get(n)?.scope === "env" && !hasEnv)
          add(f, job.name, `environment-scoped secret ${n} used in a job without environment:`);
      }
      if (localTarget(job)) {
        for (const key of ["with", "secrets"]) {
          const blk = stripComments(job.keys[key] ?? []).join("\n");
          for (const n of new Set(refs(blk, "secrets").filter((x) => x !== "GITHUB_TOKEN"))) {
            if (secretScope.get(n)?.scope === "env")
              add(f, job.name, `environment-scoped secret ${n} passed in a caller's ${key}:`);
          }
        }
      }

      // pull_request exposure
      if (prCapable) {
        for (const n of new Set(secretNames))
          add(f, job.name, `can run on pull_request and uses secret ${n} without the same-repo and Dependabot guard`);
        for (const n of new Set(varNames))
          if (!allowedOnPr(n))
            add(
              f,
              job.name,
              `can run on pull_request and uses variable ${n} without the same-repo and Dependabot guard`,
            );
        if (/^\s*secrets:\s*inherit\b/m.test(body))
          add(f, job.name, "can run on pull_request and uses secrets: inherit");
        const t = localTarget(job);
        if (t && wfs.has(t)) {
          const envBody = stripComments(wfs.get(t).top.env ?? []).join("\n");
          const sec = refs(envBody, "secrets").filter((n) => n !== "GITHUB_TOKEN");
          if (sec.length)
            add(
              f,
              job.name,
              `can run on pull_request and calls ${t}, whose workflow-level env uses secrets (${[...new Set(sec)].join(", ")})`,
            );
        }
      }
    }
  }

  // Workflow-level expressions (env and any other top-level key except jobs and on).
  for (const [f, wf] of wfs) {
    const text = stripComments(
      Object.entries(wf.top)
        .filter(([k]) => k !== "jobs" && k !== "on" && k !== "true")
        .flatMap(([, b]) => b),
    ).join("\n");
    const sec = [...new Set(refs(text, "secrets").filter((n) => n !== "GITHUB_TOKEN"))];
    const vs = [...new Set(refs(text, "vars"))];
    for (const n of sec) {
      if (!secretScope.has(n)) add(f, "*", `workflow-level secret ${n} missing from variable-scopes.json`);
      if (secretScope.get(n)?.scope === "env")
        add(f, "*", `workflow-level use of environment-scoped secret ${n} (no environment: at workflow level)`);
      if (reachable.has(f)) add(f, "*", `workflow-level secret ${n} reaches pull_request runs`);
    }
    for (const n of vs) {
      if (!varScope.has(n)) add(f, "*", `workflow-level variable ${n} missing from variable-scopes.json`);
      if (reachable.has(f) && !allowedOnPr(n)) add(f, "*", `workflow-level variable ${n} reaches pull_request runs`);
    }
  }

  // A caller job's permissions must cover every job of the local called workflow.
  for (const [f, wf] of wfs) {
    for (const job of wf.jobs) {
      const t = localTarget(job);
      if (!t || !wfs.has(t)) continue;
      const callerPerms = permsOf(job.keys.permissions) ?? permsOf(wf.top.permissions) ?? new Map();
      const calleeTop = permsOf(wfs.get(t).top.permissions);
      for (const cj of wfs.get(t).jobs) {
        const req = permsOf(cj.keys.permissions) ?? calleeTop ?? new Map();
        for (const [perm, level] of req) {
          const allowed = callerPerms.get(perm) ?? "none";
          if (PERM_RANK[level] > PERM_RANK[allowed])
            add(f, job.name, `nested job ${cj.name} requests ${perm}: ${level} but caller allows ${allowed}`);
        }
      }
    }
  }

  for (const line of findings) console.log(line);
  return findings.length ? 1 : 0;
}

process.exit(main());
