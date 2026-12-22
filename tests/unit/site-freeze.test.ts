// The frozen Hanukkah site: nothing on main may publish it again. Read as text/JSON, no build, no network.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const SECRET = "AZURE_STATIC_WEB_APPS_API_TOKEN";
const text = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const workflowFiles = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
const swa = text(".github/workflows/azure-static-web-apps.yml");

/** The names of the top-level jobs: two-space-indented keys under `jobs:`. */
function jobNames(yaml: string): string[] {
  const after = yaml.split(/^jobs:\s*$/m)[1] ?? "";
  return [...after.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1] as string);
}

describe("azure-static-web-apps.yml, kept for the fix route", () => {
  it("keeps its file name", () => {
    expect(existsSync(join(WORKFLOWS, "azure-static-web-apps.yml"))).toBe(true);
  });
  it("keeps the workflow_dispatch trigger", () => {
    expect(swa).toMatch(/^ {2}workflow_dispatch:/m);
  });
  it("has the jobs version and build", () => {
    const jobs = jobNames(swa);
    expect(jobs).toContain("version");
    expect(jobs).toContain("build");
  });
});

describe("no workflow on main can publish the site", () => {
  it("finds the workflow files to check", () => {
    expect(workflowFiles.length).toBeGreaterThan(3);
    expect(workflowFiles).toContain("azure-static-web-apps.yml");
  });
  it("no workflow mentions AZURE_STATIC_WEB_APPS_API_TOKEN", () => {
    const readers = workflowFiles.filter((f) => readFileSync(join(WORKFLOWS, f), "utf8").includes(SECRET));
    expect(readers).toEqual([]);
  });
});

describe("the secret stays registered", () => {
  it("variable-scopes.json still lists it as required", () => {
    const scopes = JSON.parse(text("scripts/repo/variable-scopes.json"));
    const all: Array<{ name?: string; required?: boolean }> = scopes;
    const entry = all.find((e) => e && e.name === SECRET);
    expect(entry, SECRET).toBeDefined();
    expect(entry?.required).toBe(true);
  });
});

describe("docs/hanukkah-site.md", () => {
  const doc = text("docs/hanukkah-site.md");
  it("names the tag", () => {
    expect(doc).toContain("hanukkah-v1.3.12");
    expect(doc).toContain("hanukkah-v*");
  });
  it("gives the gh workflow run command with --ref", () => {
    expect(doc).toMatch(/gh workflow run azure-static-web-apps\.yml --ref \S+/);
  });
});
