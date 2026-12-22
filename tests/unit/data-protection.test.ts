// Data protection in the Terraform, read as text (no terraform, no network): the live-data resources refuse to be
// destroyed, Cosmos uses 7-day continuous backup, only the data storage account has soft delete, the workspace is capped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const text = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** The body of `<keyword> "<a>" "<b>" { ... }` found by brace matching, so a test sees only its own block. */
function block(src: string, header: RegExp): string {
  const m = header.exec(src);
  expect(m, `block ${header}`).not.toBeNull();
  const open = src.indexOf("{", m!.index + m![0].length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error(`unclosed block ${header}`);
}

const storage = text("modules/storage_account/main.tf");
const cosmos = text("modules/cosmosdb_account/main.tf");
const stack = text("resources/storage/main.tf");
const PROTECTED = /^\s*prevent_destroy\s*=\s*true\s*$/m;

describe("prevent_destroy on the five live-data resources", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["storage account", storage, /resource "azurerm_storage_account" "this" \{/],
    ["blob containers", storage, /resource "azurerm_storage_container" "this" \{/],
    ["Cosmos account", cosmos, /resource "azurerm_cosmosdb_account" "this" \{/],
    ["Cosmos SQL database", cosmos, /resource "azurerm_cosmosdb_sql_database" "this" \{/],
    ["Cosmos SQL containers", cosmos, /resource "azurerm_cosmosdb_sql_container" "this" \{/],
  ];
  for (const [label, src, header] of cases) {
    it(`${label} has prevent_destroy = true inside its own lifecycle block`, () => {
      const body = block(src, header);
      expect(block(body, /lifecycle \{/)).toMatch(PROTECTED);
    });
  }
  it("the other resources are not locked by accident", () => {
    expect(block(storage, /resource "azurerm_storage_management_policy" "this" \{/)).not.toMatch(/prevent_destroy/);
  });
});

describe("Cosmos backup", () => {
  it("is Continuous with the Continuous7Days tier", () => {
    const backup = block(block(cosmos, /resource "azurerm_cosmosdb_account" "this" \{/), /backup \{/);
    expect(backup).toMatch(/type\s*=\s*"Continuous"/);
    expect(backup).toMatch(/tier\s*=\s*"Continuous7Days"/);
  });
});

describe("storage soft delete", () => {
  it("storage_data sets soft_delete_days = 7", () => {
    expect(block(stack, /module "storage_data" \{/)).toMatch(/^\s*soft_delete_days\s*=\s*7\s*$/m);
  });
  it("storage_durable does not set soft_delete_days", () => {
    const body = block(stack, /module "storage_durable" \{/);
    expect(body).toMatch(/source/);
    expect(body).not.toMatch(/^\s*soft_delete_days\s*=/m);
  });
  it("the module turns on both blob and container soft delete from soft_delete_days", () => {
    const props = block(storage, /dynamic "blob_properties" \{/);
    expect(props).toMatch(/var\.soft_delete_days\s*>\s*0/);
    expect(block(props, /delete_retention_policy \{/)).toMatch(/days\s*=\s*blob_properties\.value/);
    expect(block(props, /container_delete_retention_policy \{/)).toMatch(/days\s*=\s*blob_properties\.value/);
  });
});

describe("observability daily cap", () => {
  it("envs/dev.tfvars sets daily_quota_gb = 0.15", () => {
    expect(text("resources/observability/envs/dev.tfvars")).toMatch(/^daily_quota_gb\s*=\s*0\.15\s*$/m);
  });
  it("the stack passes the value to the workspace module", () => {
    expect(block(text("resources/observability/main.tf"), /module "log_analytics_workspace" \{/)).toMatch(
      /daily_quota_gb\s*=\s*var\.daily_quota_gb/,
    );
  });
  it("the module applies it to the workspace", () => {
    expect(
      block(text("modules/log_analytics_workspace/main.tf"), /resource "azurerm_log_analytics_workspace" "this" \{/),
    ).toMatch(/daily_quota_gb\s*=\s*var\.daily_quota_gb/);
  });
});
