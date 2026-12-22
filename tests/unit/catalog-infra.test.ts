// The databases stack declares the `catalog` Cosmos container (partition /id), read as text (no terraform, no network).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(join(__dirname, "..", "..", "resources/databases/main.tf"), "utf8");

describe("catalog container in resources/databases", () => {
  it("declares catalog with partition key /id", () => {
    expect(main).toMatch(/^\s*catalog\s*=\s*\{\s*partition_key_path\s*=\s*"\/id"\s*\}\s*$/m);
  });
});
