// Test helpers for the repo tools (check-identifiers, check-workflows, cutover.sh): temp dirs, PATH shims for gh and az,
// and a runner. Everything acts on temp directories; no real repository, .env or network is touched.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const REPO_ROOT = join(__dirname, "..", "..", "..");
export const SCRIPTS = join(REPO_ROOT, "scripts", "repo");

const dirs: string[] = [];
export function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
export function cleanupTempDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function put(root: string, rel: string, content: string | Buffer): string {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, content);
  return f;
}

/** A random lowercase hex token, so synthetic values differ per run and never appear as literals. */
export const rand = (n = 8) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// ---- gh and az shims -----------------------------------------------------------------------------------------------

const GH_SHIM = `#!/usr/bin/env bash
D="$SHIM_DIR"
printf 'gh %s\\n' "$*" >> "$D/argv.log"
if [ "\${1:-}" = auth ]; then [ -z "\${GH_AUTH_FAIL:-}" ]; exit; fi
if [ "\${1:-}" = secret ]; then
  body=$(cat)
  printf 'gh %s\\t%s\\n' "$*" "$body" >> "$D/stdin.log"
  exit 0
fi
[ "\${1:-}" = api ] || exit 1
shift
path=""; jqx=""; method=GET; input=""
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method="$2"; shift 2 ;;
    --jq) jqx="$2"; shift 2 ;;
    --input) input="$2"; shift 2 ;;
    --paginate) shift ;;
    *) [ -n "$path" ] || path="$1"; shift ;;
  esac
done
if [ "$input" = "-" ]; then
  body=$(cat)
  printf 'gh api %s %s\\t%s\\n' "$method" "$path" "$body" >> "$D/stdin.log"
fi
if [ "$method" != GET ]; then echo '{}'; exit 0; fi
f="$D/routes/$(printf '%s' "$path" | tr '/' '_')"
[ -f "$f" ] || exit 1
if [ -n "$jqx" ]; then jq -r "$jqx" "$f"; else cat "$f"; fi
`;

const AZ_SHIM = `#!/usr/bin/env bash
D="$SHIM_DIR"
printf 'az %s\\n' "$*" >> "$D/argv.log"
case "$*" in
  "account show"*)
    [ -z "\${AZ_FAIL:-}" ] || exit 1
    case "$*" in
      *tenantId*) echo "$AZ_TENANT" ;;
      *"--query id"*) echo "$AZ_SUB" ;;
    esac
    exit 0 ;;
  "ad app list"*|"ad app show"*) [ -n "\${AZ_NO_APP:-}" ] || echo "$AZ_APPID"; exit 0 ;;
  "ad app federated-credential list"*) [ ! -f "$D/fedcreds.txt" ] || cat "$D/fedcreds.txt"; exit 0 ;;
  "ad app federated-credential create"*) exit 0 ;;
  "staticwebapp"*) echo; exit 0 ;;
esac
exit 1
`;

export interface Shims {
  dir: string; // the shim dir: bin/, routes/, logs
  bin: string;
}

export function makeShims(): Shims {
  const dir = tempDir("repo-shims-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(dir, "routes"));
  for (const [name, body] of [["gh", GH_SHIM], ["az", AZ_SHIM]] as const) {
    const f = join(bin, name);
    writeFileSync(f, body);
    chmodSync(f, 0o755);
  }
  return { dir, bin };
}

/** Make `gh api <path>` (a GET) answer with `json`. A path with no route exits 1, like a 404. */
export function route(s: Shims, path: string, json: unknown): void {
  writeFileSync(join(s.dir, "routes", path.replace(/\//g, "_")), typeof json === "string" ? json : JSON.stringify(json));
}

export const argvLog = (s: Shims): string[] => {
  const f = join(s.dir, "argv.log");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
};
export const stdinLog = (s: Shims): string => {
  const f = join(s.dir, "stdin.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
/** Calls that change something: a non-GET gh api call, gh secret set, or an az create. */
export const writeCalls = (s: Shims): string[] =>
  argvLog(s).filter((l) => / -X (?:POST|PUT|PATCH|DELETE)\b/.test(l) || /^gh secret set\b/.test(l) || /^az .* create\b/.test(l));

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run a command with the shim bin first on PATH and no controlling terminal (so a prompt can never read /dev/tty). */
export function runWithShims(s: Shims, cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): RunResult {
  const r = spawnSync("setsid", ["-w", cmd, ...args], {
    cwd,
    encoding: "utf8",
    input: "",
    env: { PATH: `${s.bin}:${process.env.PATH ?? ""}`, HOME: cwd, SHIM_DIR: s.dir, ...env },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
