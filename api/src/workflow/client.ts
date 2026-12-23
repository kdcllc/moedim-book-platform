// The Durable client wrapper: starts the familyRun orchestration and reads its status.
import type { DurableClient } from "durable-functions";
import type { BookRunRequest, RunRequest, Workflow } from "../ports.js";

export type RunInput = { orderId: string; req: RunRequest };
export type BookRunInput = { bookId: string; req: BookRunRequest };

/** Compact UTC timestamp for instance ids, e.g. 20261201T164500123. */
function stamp(d: Date): string {
  return d.toISOString().replace(/[-:.Z]/g, "");
}

const RUNNING = new Set(["Running", "Pending", "ContinuedAsNew"]);
const FAILED = new Set(["Failed", "Terminated", "Canceled"]);

export function createWorkflow(client: DurableClient): Workflow {
  return {
    async start(orderId, req) {
      const input: RunInput = { orderId, req };
      const instanceId = await client.startNew("familyRun", {
        instanceId: `${orderId}-${stamp(new Date())}`,
        input,
      });
      return { instanceId };
    },
    async startBook(bookId, req) {
      const input: BookRunInput = { bookId, req };
      const instanceId = await client.startNew("bookRun", { instanceId: `book-${bookId}-${stamp(new Date())}`, input });
      return { instanceId };
    },
    async status(instanceId) {
      let runtime: string | undefined;
      try {
        const s = await client.getStatus(instanceId);
        runtime = s?.runtimeStatus as string | undefined;
      } catch {
        return "running"; // a transient error must not fail a run that may still be going
      }
      if (!runtime) return "unknown";
      if (RUNNING.has(runtime)) return "running";
      if (runtime === "Completed") return "done";
      if (FAILED.has(runtime)) return "failed";
      return "unknown";
    },
  };
}
