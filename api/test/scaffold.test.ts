import { describe, expect, it } from "vitest";
import * as pipeline from "../src/pipeline.js";

describe("pipeline bridge", () => {
  it("resolves the .mjs modules", () => {
    expect(typeof pipeline.validateFamily).toBe("function");
    expect(typeof pipeline.estimateRun).toBe("function");
    expect(typeof pipeline.runFamilyBook).toBe("function");
    expect(typeof pipeline.MAX_PAGE_REDOS).toBe("number");
  });
});
