// The bookRun orchestration: mirrors familyRun. Deterministic: time comes from the context, all work in activities.
import type { OrchestrationContext } from "durable-functions";
import * as df from "durable-functions";
import type { BookFinishInput, BookStageResult } from "./book-activities.js";
import type { BookRunInput } from "./client.js";
import { kindMessage } from "./orchestrator.js";

export function* bookRun(context: OrchestrationContext): Generator<df.Task, unknown, unknown> {
  const input = context.df.getInput<BookRunInput>();
  const instanceId = context.df.instanceId;
  const retry = new df.RetryOptions(30_000, 2);
  retry.backoffCoefficient = 2;

  let result: BookStageResult;
  try {
    result = (yield context.df.callActivityWithRetry("runBookStage", retry, {
      ...input,
      instanceId,
    })) as BookStageResult;
  } catch (e) {
    const failed: BookFinishInput = {
      bookId: input.bookId,
      ok: false,
      status: null,
      error: kindMessage(e),
      at: context.df.currentUtcDateTime.toISOString(),
      instanceId,
    };
    yield context.df.callActivity("finishBookRun", failed);
    return { ok: false, status: null };
  }
  const done: BookFinishInput = {
    bookId: input.bookId,
    ok: result.ok,
    status: result.status,
    error: result.error ?? null,
    ...(result.refused?.length ? { refused: result.refused } : {}),
    at: context.df.currentUtcDateTime.toISOString(),
    instanceId,
  };
  yield context.df.callActivity("finishBookRun", done);
  return { ok: result.ok, status: result.status };
}
