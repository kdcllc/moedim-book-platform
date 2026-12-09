// Registers the Durable orchestration and its two activities with the Functions host.
import * as df from "durable-functions";
import { createStores } from "../adapters/index.js";
import type { Stores } from "../ports.js";
import { finishRun, runStage, type FinishInput, type StageInput } from "../workflow/activities.js";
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
