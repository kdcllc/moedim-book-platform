// Copies the pipeline's per-call cost log into the cost log port.
//
// The pipeline (scripts/family/lib.mjs createLedger) keeps orders-work/<id>/ledger.json ({ spentUsd, calls }) and appends
// one JSON line per AI call to orders-work/<id>/calls.jsonl:
//   { at, script, step, kind: "claude" | "image-generate" | "image-edit", model, inputTokens?, outputTokens?, images?,
//     latencyMs, outcome: "ok" | "refused" | "error" | "invalid", status?, error?, costUsd, page?, person? }
// Mapping to CostEntry: kind claude -> "claude"; image-* -> "image" (images: entry.images, default 1); outcome ok and
// refused stay, every other outcome ("error", "invalid") -> "error"; usd = costUsd; latencyMs = latencyMs or null.
// No error text, prompt or photo detail is copied.
//
// Entries already copied are skipped by a high-water mark (the number of lines copied) kept in the order's work area as
// cost-sync.json. Only complete lines are read (a line being written is picked up next time).
import { promises as fsp } from "node:fs";
import path from "node:path";
import type { CostEntry, Stores } from "../ports.js";

const MARK_FILE = "cost-sync.json";
const MARK_EVERY = 25;

export function mapCallLine(orderId: string, line: unknown): CostEntry | null {
  if (!line || typeof line !== "object") return null;
  const e = line as Record<string, unknown>;
  const kind =
    typeof e.kind === "string" && e.kind.startsWith("image") ? "image" : e.kind === "claude" ? "claude" : null;
  if (!kind) return null;
  const outcome = e.outcome === "ok" || e.outcome === "refused" ? e.outcome : "error";
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const entry: CostEntry = {
    orderId,
    at: typeof e.at === "string" ? e.at : new Date().toISOString(),
    kind,
    model: typeof e.model === "string" ? e.model : null,
    latencyMs: num(e.latencyMs) ?? null,
    outcome,
    usd: num(e.costUsd) ?? 0,
  };
  if (kind === "claude") {
    const i = num(e.inputTokens);
    const o = num(e.outputTokens);
    if (i !== undefined) entry.inputTokens = i;
    if (o !== undefined) entry.outputTokens = o;
  } else {
    entry.images = num(e.images) ?? 1;
  }
  return entry;
}

async function readMark(stores: Stores, orderId: string): Promise<number> {
  const got = await stores.files.get("work", orderId, MARK_FILE);
  if (!got) return 0;
  try {
    const n = Number(JSON.parse(Buffer.from(got.bytes).toString("utf8")).lines);
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

async function writeMark(stores: Stores, orderId: string, lines: number): Promise<void> {
  await stores.files.put("work", orderId, MARK_FILE, Buffer.from(JSON.stringify({ lines }) + "\n"), "application/json");
}

/** Copies new calls.jsonl entries of the workspace into the cost log. Returns how many were added. */
export async function syncCosts(stores: Stores, orderId: string, dir: string): Promise<number> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(dir, "orders-work", orderId, "calls.jsonl"), "utf8");
  } catch {
    return 0;
  }
  const lines = text.split("\n");
  lines.pop(); // the part after the last newline is empty or a line still being written
  const done = await readMark(stores, orderId);
  let at = done;
  let added = 0;
  for (; at < lines.length; at++) {
    const raw = lines[at];
    if (raw.trim() === "") continue;
    let entry: CostEntry | null = null;
    try {
      entry = mapCallLine(orderId, JSON.parse(raw));
    } catch {
      entry = null; // an unreadable line is skipped, never retried
    }
    if (entry) {
      await stores.costs.add(entry);
      added++;
    }
    if ((at + 1 - done) % MARK_EVERY === 0) await writeMark(stores, orderId, at + 1);
  }
  if (at > done) await writeMark(stores, orderId, at);
  return added;
}

/** The pipeline ledger's total ($), or 0 when there is none. */
export async function ledgerSpent(dir: string, orderId: string): Promise<number> {
  try {
    const n = Number(
      JSON.parse(await fsp.readFile(path.join(dir, "orders-work", orderId, "ledger.json"), "utf8")).spentUsd,
    );
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}
