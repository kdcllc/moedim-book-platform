// The run's "what am I working on now" file: orders-work/<id>/progress.json (v: 1).
// The pipeline writes it before each item and removes it at run end; the local API reads it.
// Only node:fs and node:path (no imports from src/ or api/).

import fs from "node:fs";
import path from "node:path";

export const PROGRESS_FILE = "progress.json";
const LABEL_MAX = 80;

export function writeProgress(workDir, { step, index, total, label, itemStartedAt, avgItemMs }) {
  fs.mkdirSync(workDir, { recursive: true });
  const file = path.join(workDir, PROGRESS_FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, step, index, total, label, itemStartedAt, avgItemMs })}\n`);
  fs.renameSync(tmp, file);
}

export function clearProgress(workDir) {
  fs.rmSync(path.join(workDir, PROGRESS_FILE), { force: true });
}

/** Pure: a valid RunCurrent (six keys, no `v`) from any value, or null. */
export function readRunCurrent(raw, steps, runStartedAt) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.v !== undefined && raw.v !== 1) return null;
  const { step, index, total, label, itemStartedAt, avgItemMs } = raw;
  if (typeof step !== "string" || step === "") return null;
  if (!Number.isInteger(index) || !Number.isInteger(total) || index < 1 || index > total) return null;
  if (typeof label !== "string") return null;
  if (typeof itemStartedAt !== "string") return null;
  const itemMs = Date.parse(itemStartedAt);
  if (Number.isNaN(itemMs)) return null;
  if (steps && steps[step] === "done") return null;
  if (typeof runStartedAt === "string") {
    const runMs = Date.parse(runStartedAt);
    if (!Number.isNaN(runMs) && itemMs < runMs) return null;
  }
  return {
    step,
    index,
    total,
    label: label.trim().slice(0, LABEL_MAX),
    itemStartedAt,
    avgItemMs: typeof avgItemMs === "number" && Number.isFinite(avgItemMs) && avgItemMs > 0 ? avgItemMs : null,
  };
}
