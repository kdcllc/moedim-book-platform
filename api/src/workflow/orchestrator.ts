// The familyRun orchestration. It must stay deterministic: no clocks, no I/O, no randomness; time comes from
// context.df.currentUtcDateTime and everything else happens in activities.

import type { OrchestrationContext } from "durable-functions";
import * as df from "durable-functions";
import type { FinishInput, StageResult } from "./activities.js";
import type { RunInput } from "./client.js";

/** One line, no stack, bounded: what a failed activity tells the run record. */
export function kindMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  const line = raw.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return line.trim().slice(0, 300) || "the run failed";
}

export function* familyRun(context: OrchestrationContext): Generator<df.Task, unknown, any> {
  const input = context.df.getInput<RunInput>();
  const instanceId = context.df.instanceId;
  const retry = new df.RetryOptions(30_000, 2);
  retry.backoffCoefficient = 2;

  let result: StageResult;
  try {
    result = yield context.df.callActivityWithRetry("runStage", retry, { ...input, instanceId });
  } catch (e) {
    const failed: FinishInput = {
      orderId: input.orderId,
      ok: false,
      status: null,
      error: kindMessage(e),
      at: context.df.currentUtcDateTime.toISOString(),
      instanceId,
    };
    yield context.df.callActivity("finishRun", failed);
    return { ok: false, status: null };
  }
  const done: FinishInput = {
    orderId: input.orderId,
    ok: result.ok,
    status: result.status,
    error: result.error ?? null,
    at: context.df.currentUtcDateTime.toISOString(),
    instanceId,
  };
  yield context.df.callActivity("finishRun", done);
  return { ok: result.ok, status: result.status };
}
