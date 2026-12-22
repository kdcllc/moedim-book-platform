// Family book wizard: runs the real pipeline (node scripts/family/book.mjs) for one order.
// Dev only. The runner never reads .env: the child process loads its own settings. The child gets the
// parent's environment as it is, never a shell, and its output goes to orders-work/<id>/ux-run.log.

import { spawn as nodeSpawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { redactKeys } from "../family/lib.mjs";
import { orderPaths } from "../family/order.mjs";

const SCRIPT = "scripts/family/book.mjs";
const ESTIMATE_TIMEOUT_MS = 60_000;

// The base book travels in family-test/<id>/family.json (baseBook); the pipeline reads it there.
/** The exact argument list (after the node executable) for one run or dry run. */
export function buildArgs(orderId, { until, redo, capUsd, dryRun = false } = {}) {
  return [
    SCRIPT,
    `family-test/${orderId}`,
    "--order-id",
    orderId,
    ...(capUsd !== undefined && capUsd !== null ? ["--cap", String(capUsd)] : []),
    ...(until === "descriptions" || until === "sheets" ? ["--stop-after", until] : []),
    ...(Array.isArray(redo?.pages) && redo.pages.length ? ["--redo", `pages=${redo.pages.join(",")}`] : []),
    ...(dryRun ? ["--dry-run"] : []),
  ];
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    return e?.code === "EPERM";
  }
  // Where /proc exists, the process must still be our pipeline (a reused pid is not a run).
  const cmd = `/proc/${pid}/cmdline`;
  if (existsSync(cmd)) {
    try {
      return readFileSync(cmd, "utf8").includes("book.mjs");
    } catch {
      return true;
    }
  }
  return true;
}

/** createProcessRunner({ repoRoot, nodePath, spawn, env }): { start, estimate, isRunning, logTail }. */
export function createProcessRunner({ repoRoot, nodePath = process.execPath, spawn = nodeSpawn, env = process.env }) {
  const lockFile = (id) => join(orderPaths(repoRoot, id).workDir, "ux-run.lock");
  const logFile = (id) => join(orderPaths(repoRoot, id).workDir, "ux-run.log");

  function isRunning(id) {
    const file = lockFile(id);
    if (!existsSync(file)) return false;
    let pid = NaN;
    try {
      pid = Number(readFileSync(file, "utf8").trim());
    } catch {
      /* unreadable: treated as stale */
    }
    if (pidAlive(pid)) return true;
    rmSync(file, { force: true }); // stale lock: the process is gone
    return false;
  }

  async function start(id, { until, redo, capUsd } = {}) {
    if (isRunning(id)) throw Object.assign(new Error("a run is already in progress"), { code: "RUNNING" });
    const { workDir } = orderPaths(repoRoot, id);
    mkdirSync(workDir, { recursive: true });
    appendFileSync(logFile(id), `\n--- run ${new Date().toISOString()} (until ${until}) ---\n`);
    const fd = openSync(logFile(id), "a");
    let child;
    try {
      child = spawn(nodePath, buildArgs(id, { until, redo, capUsd }), {
        cwd: repoRoot,
        env,
        stdio: ["ignore", fd, fd],
        shell: false,
        windowsHide: true,
      });
    } finally {
      closeSync(fd); // the child has its own copy
    }
    if (!child?.pid) throw new Error("could not start the pipeline");
    const pid = child.pid;
    writeFileSync(lockFile(id), String(pid));
    const release = () => {
      try {
        if (readFileSync(lockFile(id), "utf8").trim() === String(pid)) rmSync(lockFile(id), { force: true });
      } catch {
        /* already gone */
      }
    };
    child.on?.("exit", release);
    child.on?.("error", (err) => {
      try {
        appendFileSync(logFile(id), `could not run the pipeline: ${err?.message ?? err}\n`);
      } catch {
        /* ignore */
      }
      release();
    });
    child.unref?.();
  }

  /** The dry run's stdout (nothing is called or written by the pipeline). No lock: it is never "a run". */
  function estimate(id, { capUsd } = {}) {
    return new Promise((done) => {
      let out = "";
      let child;
      try {
        child = spawn(nodePath, buildArgs(id, { capUsd, dryRun: true }), {
          cwd: repoRoot,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          shell: false,
          windowsHide: true,
        });
      } catch (e) {
        done(`could not run the dry run: ${e?.message ?? e}`);
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill?.();
        } catch {
          /* ignore */
        }
        done(out);
      }, ESTIMATE_TIMEOUT_MS);
      timer.unref?.();
      child.stdout?.on("data", (d) => {
        out += d;
      });
      child.stderr?.on("data", (d) => {
        out += d;
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        done(`${out}${e?.message ?? e}`);
      });
      child.on("close", () => {
        clearTimeout(timer);
        done(out);
      });
    });
  }

  function logTail(id, n = 20) {
    const file = logFile(id);
    if (!existsSync(file)) return [];
    const size = statSync(file).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, len, size - len);
    } finally {
      closeSync(fd);
    }
    const lines = buf
      .toString("utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "");
    const tail = lines.slice(-n);
    if (tail.length === 0) return [];
    return redactKeys(tail.join("\n"), [env.ANTHROPIC_FOUNDRY_API_KEY, env.AZURE_IMAGE_API_KEY]).split("\n");
  }

  return { start, estimate, isRunning, logTail };
}
