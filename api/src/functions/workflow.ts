// Registers the Durable orchestration and its two activities with the Functions host.
import * as df from "durable-functions";
import { createStores } from "../adapters/index.js";
import type { Stores } from "../ports.js";
import { type FinishInput, finishRun, runStage, type StageInput } from "../workflow/activities.js";
import {
  type BookFinishInput,
  type BookStageInput,
  finishBookRun,
  runBookStageActivity,
} from "../workflow/book-activities.js";
import { bookRun } from "../workflow/book-orchestrator.js";
import { familyRun } from "../workflow/orchestrator.js";

let stores: Stores | null = null;
const getStores = (): Stores => (stores ??= createStores(process.env));

df.app.orchestration("familyRun", familyRun);

df.app.activity("runStage", {
  handler: (input: StageInput) => runStage(input, { stores: getStores(), env: process.env }),
});

df.app.activity("finishRun", {
  handler: (input: FinishInput) => finishRun(input, { stores: getStores() }),
});

df.app.orchestration("bookRun", bookRun);

df.app.activity("runBookStage", {
  handler: (input: BookStageInput) => runBookStageActivity(input, { stores: getStores(), env: process.env }),
});

df.app.activity("finishBookRun", {
  handler: (input: BookFinishInput) => finishBookRun(input, { stores: getStores() }),
});
