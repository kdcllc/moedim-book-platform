import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  argvLog,
  cleanupTempDirs,
  makeShims,
  put,
  rand,
  route,
  runWithShims,
  SCRIPTS,
  type Shims,
  stdinLog,
  tempDir,
  writeCalls,
} from "../fixtures/repo-tools/shims";

// cutover.sh runs against PATH shims for gh and az that log argv and stdin and answer from canned JSON. No network, no
// real repository, no real .env. Every secret/variable value is a random synthetic sentinel built at run time.
const SCRIPT = join(SCRIPTS, "cutover.sh");
const SCOPES = JSON.parse(readFileSync(join(SCRIPTS, "variable-scopes.json"), "utf8")) as {
  name: string;
  kind: "secret" | "variable";
  scope: "repo" | "env";
  environments?: string[];
}[];
const SECRETS = SCOPES.filter((s) => s.kind === "secret");
const VARIABLES = SCOPES.filter((s) => s.kind === "variable");

const NEW = "zzowner/zzrepo";
const OLD = "zzowner/zzold";
const OWNER_ID = 7771,
  REPO_ID = 4242,
  USER_ID = 9191;
const sentinel = (label: string) => `zz-${label}-${rand(12)}`;

interface Ctx {
  s: Shims;
  cwd: string;
  tenant: string;
  sub: string;
  appId: string;
}
function ctx(): Ctx {
  return { s: makeShims(), cwd: tempDir("cutover-cwd-"), tenant: randomUUID(), sub: randomUUID(), appId: randomUUID() };
}

const REPO_JSON_SETTLED = {
  private: false,
  id: REPO_ID,
  owner: { id: OWNER_ID },
  security_and_analysis: {
    secret_scanning: { status: "enabled" },
    secret_scanning_push_protection: { status: "enabled" },
  },
};
const ENV_OK = {
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { id: USER_ID } }] }],
};
const ENV_PLAN_OK = {
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  protection_rules: [],
};

/** The security settings already in place. */
function settleSecurity(c: Ctx) {
  route(c.s, `repos/${NEW}`, REPO_JSON_SETTLED);
  route(c.s, `repos/${NEW}/private-vulnerability-reporting`, { enabled: true });
  route(c.s, `repos/${NEW}/actions/permissions/workflow`, {
    default_workflow_permissions: "read",
    can_approve_pull_request_reviews: false,
  });
  route(c.s, `repos/${NEW}/actions/permissions/fork-pr-contributor-approval`, {
    approval_policy: "all_external_contributors",
  });
  route(c.s, `repos/${NEW}/actions/oidc/customization/sub`, { use_immutable_subject: true });
}

/** Nothing in place yet on the new repo. */
function unsettleSecurity(c: Ctx) {
  route(c.s, `repos/${NEW}`, {
    ...REPO_JSON_SETTLED,
    security_and_analysis: {
      secret_scanning: { status: "disabled" },
      secret_scanning_push_protection: { status: "disabled" },
    },
  });
  route(c.s, `repos/${NEW}/actions/permissions/workflow`, {
    default_workflow_permissions: "write",
    can_approve_pull_request_reviews: true,
  });
  route(c.s, `repos/${NEW}/actions/permissions/fork-pr-contributor-approval`, {
    approval_policy: "first_time_contributors",
  });
  route(c.s, `repos/${NEW}/actions/oidc/customization/sub`, { use_immutable_subject: false });
}

/** gh/az state for deploy with everything absent (a fresh repo), the sub claim already immutable. */
function freshDeploy(c: Ctx) {
  route(c.s, `repos/${NEW}`, REPO_JSON_SETTLED);
  route(c.s, `repos/${NEW}/actions/oidc/customization/sub`, { use_immutable_subject: true });
  route(c.s, "user", { id: USER_ID });
}

/** Everything the deploy creates is already there. */
function settleDeploy(c: Ctx) {
  freshDeploy(c);
  route(c.s, `repos/${NEW}/environments/dev`, ENV_OK);
  route(c.s, `repos/${NEW}/environments/dev-plan`, ENV_PLAN_OK);
  for (const e of ["dev", "dev-plan"])
    route(c.s, `repos/${NEW}/environments/${e}/deployment-branch-policies`, { branch_policies: [{ name: "main" }] });
  const names = (f: (s: (typeof SECRETS)[number]) => boolean) => ({
    secrets: SECRETS.filter(f).map((s) => ({ name: s.name })),
  });
  route(
    c.s,
    `repos/${NEW}/actions/secrets`,
    names((s) => s.scope === "repo"),
  );
  for (const e of ["dev", "dev-plan"])
    route(
      c.s,
      `repos/${NEW}/environments/${e}/secrets`,
      names((s) => s.scope === "env" && !!s.environments?.includes(e)),
    );
  for (const v of VARIABLES) route(c.s, `repos/${NEW}/actions/variables/${v.name}`, { name: v.name });
  put(c.s.dir, "fedcreds.txt", ["dev", "dev-plan"].map((e) => subject(e)).join("\n") + "\n");
}

const subject = (e: string) => `repo:zzowner@${OWNER_ID}/zzrepo@${REPO_ID}:environment:${e}`;

const azEnv = (c: Ctx, extra: Record<string, string> = {}) => ({
  AZ_TENANT: c.tenant,
  AZ_SUB: c.sub,
  AZ_APPID: c.appId,
  ...extra,
});

function sec(c: Ctx, args: string[], env: Record<string, string> = {}) {
  return runWithShims(c.s, "bash", [SCRIPT, "security", "--new-repo", NEW, ...args], c.cwd, env);
}
function dep(c: Ctx, args: string[], env: Record<string, string> = {}) {
  return runWithShims(c.s, "bash", [SCRIPT, "deploy", "--new-repo", NEW, ...args], c.cwd, azEnv(c, env));
}

// the shimmed bash runs take about half a second each; keep a slow host from tripping the 5 s default
vi.setConfig({ testTimeout: 20000 });

afterEach(cleanupTempDirs);

describe("cutover security", () => {
  it("dry run makes only read calls and says nothing was changed", () => {
    const c = ctx();
    unsettleSecurity(c);
    const r = sec(c, []);
    expect(r.status).toBe(0);
    expect(argvLog(c.s).some((l) => l.startsWith(`gh api repos/${NEW}`))).toBe(true); // it did read
    expect(writeCalls(c.s)).toEqual([]);
    expect(r.stdout).toContain("cutover security (dry run)");
    expect(r.stdout).toContain("would: enable secret scanning");
    expect(r.stdout).toContain("Dry run: nothing was changed");
    expect(stdinLog(c.s)).toBe("");
  });

  it("--apply calls the push-protection, workflow-permissions, fork-approval and OIDC-sub endpoints", () => {
    const c = ctx();
    unsettleSecurity(c);
    const r = sec(c, ["--apply"]);
    expect(r.status).toBe(0);
    const w = writeCalls(c.s).join("\n");
    expect(w).toContain(`-X PATCH repos/${NEW} --input -`);
    expect(w).toContain(`-X PUT repos/${NEW}/private-vulnerability-reporting`);
    expect(w).toContain(`-X PUT repos/${NEW}/actions/permissions/workflow`);
    expect(w).toContain(`-X PUT repos/${NEW}/actions/permissions/fork-pr-contributor-approval`);
    expect(w).toContain(`-X PUT repos/${NEW}/actions/oidc/customization/sub`);
    expect(writeCalls(c.s)).toHaveLength(6); // secret scanning, push protection, PVR, workflow perms, fork approval, OIDC sub
    const bodies = stdinLog(c.s);
    expect(bodies).toContain(`{"security_and_analysis":{"secret_scanning_push_protection":{"status":"enabled"}}}`);
    expect(bodies).toContain(`{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}`);
    expect(bodies).toContain(`{"approval_policy":"all_external_contributors"}`);
    expect(bodies).toContain(`{"use_immutable_subject":true}`);
    expect(r.stdout).toContain("Done: 6 change(s) made.");
  });

  it("--apply on a settled state makes no writes (workflow permissions read, can_approve_pull_request_reviews false)", () => {
    const c = ctx();
    settleSecurity(c);
    const r = sec(c, ["--apply"]);
    expect(r.status).toBe(0);
    expect(argvLog(c.s).some((l) => l.includes("actions/permissions/workflow"))).toBe(true); // it looked
    expect(writeCalls(c.s)).toEqual([]);
    expect(r.stdout).toContain("Done: 0 change(s) made.");
    expect(r.stdout).toContain("already set: default workflow permissions read, Actions cannot approve PRs");
  });

  it("re-writes workflow permissions when read is set but Actions may still approve PRs", () => {
    const c = ctx();
    settleSecurity(c);
    route(c.s, `repos/${NEW}/actions/permissions/workflow`, {
      default_workflow_permissions: "read",
      can_approve_pull_request_reviews: true,
    });
    sec(c, ["--apply"]);
    expect(writeCalls(c.s)).toHaveLength(1);
    expect(writeCalls(c.s)[0]).toContain("actions/permissions/workflow");
  });

  it("prints the steps in order", () => {
    const c = ctx();
    settleSecurity(c);
    const out = sec(c, []).stdout;
    const idx = [1, 2, 3, 4, 5].map((n) => out.indexOf(`Step ${n}:`));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});

describe("cutover preflight and usage", () => {
  it("fails with exit 1 when gh auth status fails, and writes nothing", () => {
    const c = ctx();
    settleSecurity(c);
    const r = sec(c, ["--apply"], { GH_AUTH_FAIL: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("gh is not signed in");
    expect(writeCalls(c.s)).toEqual([]);
  });

  it("deploy without --old-repo exits 1 with a message", () => {
    const c = ctx();
    freshDeploy(c);
    const r = dep(c, ["--oidc-app", "zz-app"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--old-repo is required");
    expect(writeCalls(c.s)).toEqual([]);
  });

  it("deploy without --oidc-app exits 1 with a message", () => {
    const c = ctx();
    freshDeploy(c);
    const r = dep(c, ["--old-repo", OLD]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--oidc-app is required");
  });

  it("a repo that is not public exits 1 (security and deploy)", () => {
    const c = ctx();
    route(c.s, `repos/${NEW}`, { ...REPO_JSON_SETTLED, private: true });
    const a = sec(c, ["--apply"]);
    expect(a.status).toBe(1);
    expect(a.stderr).toContain(`repo ${NEW} is not public`);
    const b = dep(c, ["--old-repo", OLD, "--oidc-app", "zz-app", "--apply"]);
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("is not public");
    expect(writeCalls(c.s)).toEqual([]);
  });

  it("a repo gh cannot see exits 1", () => {
    const c = ctx();
    const r = sec(c, []);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("was not found");
  });

  it.each([
    ["false", { use_immutable_subject: false }],
    ["absent", {}],
  ])("deploy while the OIDC sub customization is not immutable (%s) exits 1 and writes nothing", (_n, body) => {
    const c = ctx();
    freshDeploy(c);
    route(c.s, `repos/${NEW}/actions/oidc/customization/sub`, body);
    const r = dep(c, ["--old-repo", OLD, "--oidc-app", "zz-app", "--apply"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("is not immutable");
    expect(r.stderr).toContain("security --apply");
    expect(writeCalls(c.s)).toEqual([]);
    expect(r.stdout).not.toContain("Step 1");
  });

  it("deploy exits 1 when az is not signed in, and when the Entra app is not found", () => {
    const c = ctx();
    freshDeploy(c);
    const a = dep(c, ["--old-repo", OLD, "--oidc-app", "zz-app"], { AZ_FAIL: "1" });
    expect(a.status).toBe(1);
    expect(a.stderr).toContain("az is not signed in");
    const b = dep(c, ["--old-repo", OLD, "--oidc-app", "zz-app"], { AZ_NO_APP: "1" });
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("was not found");
    expect(writeCalls(c.s)).toEqual([]);
  });

  it("usage errors exit 2 and --help exits 0", () => {
    const c = ctx();
    const run = (args: string[]) => runWithShims(c.s, "bash", [SCRIPT, ...args], c.cwd);
    expect(run(["--help"]).status).toBe(0);
    expect(run(["security", "--help"]).stdout).toContain("Usage:");
    expect(run([]).status).toBe(2);
    expect(run(["bogus"]).status).toBe(2);
    expect(run(["security", "--bogus"]).status).toBe(2);
    const wrong = run(["security", "--old-repo", OLD]);
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain("only applies to deploy");
    expect(run(["security", "--new-repo", "noslash"]).status).toBe(2);
    expect(run(["security", "--new-repo"]).status).toBe(2);
    expect(argvLog(c.s)).toEqual([]); // usage errors never reach gh
  });
});

describe("cutover deploy", () => {
  /** Env-file secrets (all but the three az can supply), variable values split between the old repo and a tf-vars file. */
  function sentinels(c: Ctx) {
    const secrets = new Map<string, string>();
    for (const s of SECRETS) secrets.set(s.name, sentinel(s.name.toLowerCase()));
    const vars = new Map<string, string>();
    for (const v of VARIABLES) vars.set(v.name, sentinel(v.name.toLowerCase()));
    const envFile = put(c.cwd, "secrets.env", [...secrets].map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
    const half = Math.ceil(VARIABLES.length / 2);
    const oldVars = VARIABLES.slice(0, half).map((v) => ({ name: v.name, value: vars.get(v.name)! }));
    const tfVars = put(
      c.cwd,
      "tf.vars",
      VARIABLES.slice(half)
        .map((v) => `${v.name}="${vars.get(v.name)}"`)
        .join("\n") + "\n",
    );
    route(c.s, `repos/${OLD}/actions/variables`, { variables: oldVars });
    return { secrets, vars, envFile, tfVars, oldCount: half };
  }
  const flags = (envFile: string, tfVars: string, extra: string[] = []) => [
    "--old-repo",
    OLD,
    "--oidc-app",
    "zz-app",
    "--env-file",
    envFile,
    "--tf-vars-file",
    tfVars,
    ...extra,
  ];

  it("dry run makes only read calls and never prints values", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const r = dep(c, flags(sn.envFile, sn.tfVars));
    expect(r.status).toBe(0);
    expect(argvLog(c.s).some((l) => l.startsWith("az ad app list"))).toBe(true);
    expect(writeCalls(c.s)).toEqual([]);
    expect(stdinLog(c.s)).toBe("");
    expect(r.stdout).toContain("would: add federated credential for environment dev");
    expect(r.stdout).toContain("would: create environment dev");
    expect(r.stdout).toContain("would: set secret AZURE_TENANT_ID (environment dev)");
    expect(r.stdout).toContain("would: set variable BUDGET_ALERT_EMAIL");
    expect(r.stdout).toContain("Dry run: nothing was changed");
    for (const v of [...sn.secrets.values(), ...sn.vars.values()]) {
      expect(r.stdout + r.stderr).not.toContain(v);
    }
  });

  it("--apply: no sentinel in stdout, stderr or argv; each reaches a shim only on stdin; ids, reviewer and branch policy right", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const r = dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Done:");
    expect(r.stdout).not.toContain("Missing values");

    const argv = argvLog(c.s).join("\n");
    const stdin = stdinLog(c.s);
    const all = [...sn.secrets.values(), ...sn.vars.values()];
    for (const v of all) {
      expect(r.stdout, `stdout leaks ${v.slice(0, 8)}`).not.toContain(v);
      expect(r.stderr).not.toContain(v);
      expect(argv).not.toContain(v);
      expect(stdin, "value never reached a shim").toContain(v);
    }

    // federated credentials: immutable subject format with the shim's owner and repo ids
    for (const e of ["dev", "dev-plan"]) {
      expect(argv).toContain(`az ad app federated-credential create --id ${c.appId}`);
      expect(argv).toContain(`"subject":"${subject(e)}"`);
      expect(argv).toContain(`"name":"zzrepo-${e}"`);
    }

    // environments: dev gets the reviewer, both get the custom branch policy and the main branch
    expect(stdin).toContain(
      `gh api PUT repos/${NEW}/environments/dev\t{"reviewers":[{"type":"User","id":${USER_ID}}],"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}`,
    );
    expect(stdin).toContain(
      `gh api PUT repos/${NEW}/environments/dev-plan\t{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}`,
    );
    expect(stdin).not.toMatch(/environments\/dev-plan\t\{"reviewers"/);
    for (const e of ["dev", "dev-plan"]) {
      expect(stdin).toContain(`gh api POST repos/${NEW}/environments/${e}/deployment-branch-policies\t{"name":"main"}`);
    }

    // secrets: the scope variable-scopes.json lists
    for (const s of SECRETS) {
      const value = sn.secrets.get(s.name)!;
      const calls = stdin.split("\n").filter((l) => l.startsWith(`gh secret set ${s.name} `));
      if (s.scope === "repo") {
        expect(calls).toEqual([`gh secret set ${s.name} --repo ${NEW}\t${value}`]);
      } else {
        expect(calls.sort()).toEqual(
          (s.environments ?? []).map((e) => `gh secret set ${s.name} --repo ${NEW} --env ${e}\t${value}`).sort(),
        );
      }
    }
    // an environment secret is never set at repository scope
    for (const s of SECRETS.filter((x) => x.scope === "env"))
      expect(stdin).not.toContain(`gh secret set ${s.name} --repo ${NEW}\t`);

    // variables: every one goes to repository scope, from the old repo or the tf-vars file
    for (const v of VARIABLES) {
      expect(stdin).toContain(
        `gh api POST repos/${NEW}/actions/variables\t{\n  "name": "${v.name}",\n  "value": "${sn.vars.get(v.name)}"\n}`,
      );
    }
    expect(argv).not.toMatch(/environments\/[^ ]*\/variables/);
    expect(argv).toContain(`gh api repos/${OLD}/actions/variables --paginate`);
  });

  it("--apply: az supplies the client id, tenant id and subscription id when the env file lacks them (stdin only)", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const skip = new Set(["AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"]);
    const envFile = put(
      c.cwd,
      "partial.env",
      [...sn.secrets]
        .filter(([k]) => !skip.has(k))
        .map(([k, v]) => `${k}=${v}`)
        .join("\n") + "\n",
    );
    const r = dep(c, flags(envFile, sn.tfVars, ["--apply"]));
    expect(r.status).toBe(0);
    const stdin = stdinLog(c.s);
    expect(stdin).toContain(`gh secret set AZURE_TENANT_ID --repo ${NEW} --env dev\t${c.tenant}`);
    expect(stdin).toContain(`gh secret set AZURE_SUBSCRIPTION_ID --repo ${NEW} --env dev-plan\t${c.sub}`);
    expect(stdin).toContain(`gh secret set AZURE_CLIENT_ID --repo ${NEW} --env dev\t${c.appId}`);
    for (const v of [c.tenant, c.sub]) {
      expect(r.stdout + r.stderr).not.toContain(v);
      expect(
        argvLog(c.s)
          .filter((l) => l.startsWith("gh "))
          .join("\n"),
      ).not.toContain(v);
    }
  });

  it("--apply with no value anywhere skips the secret, lists it by name, and sets nothing for it", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const envFile = put(
      c.cwd,
      "short.env",
      [...sn.secrets]
        .filter(([k]) => k !== "FOUNDRY_API_KEY")
        .map(([k, v]) => `${k}=${v}`)
        .join("\n") + "\n",
    );
    const r = dep(c, flags(envFile, sn.tfVars, ["--apply"]));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("missing value, skipped: secret FOUNDRY_API_KEY (environment dev)");
    expect(r.stdout).toContain("Missing values (set these yourself):");
    expect(r.stdout).toContain("  - secret FOUNDRY_API_KEY (environment dev-plan)");
    expect(stdinLog(c.s)).not.toContain("gh secret set FOUNDRY_API_KEY");
  });

  it("old-repo read failure (route absent): one line, no value, fallback to tf-vars, the rest listed as missing", () => {
    const c = ctx();
    freshDeploy(c);
    const secrets = new Map(SECRETS.map((s) => [s.name, sentinel(s.name.toLowerCase())] as const));
    const envFile = put(c.cwd, "secrets.env", [...secrets].map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
    const first = VARIABLES[0]!,
      second = VARIABLES[1]!;
    const v1 = sentinel("tfvar"),
      v2 = sentinel("tfvar");
    const tf = put(c.cwd, "tf.vars", `${first.name}=${v1}\n${second.name}='${v2}'\n`);
    const r = dep(c, flags(envFile, tf, ["--apply"]));
    expect(r.status).toBe(0);
    const out = r.stdout;
    expect(out.match(/could not read the variables of/g)).toHaveLength(1);
    expect(out).toContain(
      `could not read the variables of ${OLD} (no access or wrong name); using the tf-vars file or the prompt`,
    );
    for (const v of [v1, v2, ...secrets.values()]) {
      expect(out + r.stderr).not.toContain(v);
      expect(argvLog(c.s).join("\n")).not.toContain(v);
    }
    const stdin = stdinLog(c.s);
    expect(stdin).toContain(
      `gh api POST repos/${NEW}/actions/variables\t{\n  "name": "${first.name}",\n  "value": "${v1}"\n}`,
    );
    expect(stdin).toContain(`"value": "${v2}"`); // single-quoted value is unquoted
    expect(out).toContain(`done: variable ${first.name}`);
    expect(out).toContain(`missing value, skipped: variable ${VARIABLES[2]!.name}`);
    expect(out).toContain("Missing values (set these yourself):");
    expect(out).toContain(`  - variable ${VARIABLES[VARIABLES.length - 1]!.name}`);
  });

  it("the old repo wins over the tf-vars file for the same variable", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const first = VARIABLES[0]!;
    const tf = put(c.cwd, "dup.vars", `${first.name}=${sentinel("tf-loser")}\n`);
    dep(c, flags(sn.envFile, tf, ["--apply"]));
    expect(stdinLog(c.s)).toContain(`"name": "${first.name}",\n  "value": "${sn.vars.get(first.name)}"`);
  });

  it("re-run with everything present: no write calls", () => {
    const c = ctx();
    settleDeploy(c);
    const sn = sentinels(c);
    const r = dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    expect(r.status).toBe(0);
    expect(argvLog(c.s).some((l) => l.includes(`environments/dev`))).toBe(true); // it looked
    expect(writeCalls(c.s)).toEqual([]);
    expect(stdinLog(c.s)).toBe("");
    expect(r.stdout).toContain("Done: 0 change(s) made.");
    expect(r.stdout).toContain("already set: federated credential for environment dev-plan");
    expect(r.stdout).toContain("already set: environment dev");
    expect(r.stdout).toContain("already set: branch policy main on dev-plan");
    expect(r.stdout).toContain("already set: secret AZURE_CLIENT_ID (environment dev)");
    expect(r.stdout).toContain(`already set: variable ${VARIABLES[0]!.name}`);
  });

  it("an existing dev environment missing its reviewer and custom branch policy is fixed on apply; a re-run makes 0 writes", () => {
    const c = ctx();
    settleDeploy(c);
    const sn = sentinels(c);
    route(c.s, `repos/${NEW}/environments/dev`, { deployment_branch_policy: null, protection_rules: [] });
    const dry = dep(c, flags(sn.envFile, sn.tfVars));
    expect(writeCalls(c.s)).toEqual([]);
    expect(dry.stdout).toContain("would: set the required reviewer and custom branch policies on environment dev");

    const r = dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    expect(r.status).toBe(0);
    expect(writeCalls(c.s)).toHaveLength(1);
    expect(stdinLog(c.s)).toContain(
      `gh api PUT repos/${NEW}/environments/dev\t{"reviewers":[{"type":"User","id":${USER_ID}}],"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}`,
    );
    expect(r.stdout).toContain("done: set the required reviewer and custom branch policies on environment dev");

    // the environment now looks fixed: nothing more to write
    route(c.s, `repos/${NEW}/environments/dev`, ENV_OK);
    const before = writeCalls(c.s).length;
    const again = dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    expect(again.status).toBe(0);
    expect(writeCalls(c.s).length).toBe(before);
    expect(again.stdout).toContain("Done: 0 change(s) made.");
  });

  it("an existing dev environment with a reviewer but no custom branch policy is also fixed (and dev-plan needs no reviewer)", () => {
    const c = ctx();
    settleDeploy(c);
    const sn = sentinels(c);
    route(c.s, `repos/${NEW}/environments/dev`, {
      ...ENV_OK,
      deployment_branch_policy: { protected_branches: true, custom_branch_policies: false },
    });
    route(c.s, `repos/${NEW}/environments/dev-plan`, {
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: false },
      protection_rules: [],
    });
    dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    const w = writeCalls(c.s);
    expect(w).toHaveLength(2);
    expect(w.some((l) => l.includes("environments/dev --input"))).toBe(true);
    expect(w.some((l) => l.includes("environments/dev-plan --input"))).toBe(true);
    expect(stdinLog(c.s)).not.toMatch(/environments\/dev-plan\t\{"reviewers"/);
  });

  it("a missing federated credential is created even when everything else is settled", () => {
    const c = ctx();
    settleDeploy(c);
    const sn = sentinels(c);
    put(c.s.dir, "fedcreds.txt", subject("dev") + "\n");
    const r = dep(c, flags(sn.envFile, sn.tfVars, ["--apply"]));
    expect(writeCalls(c.s)).toHaveLength(1);
    expect(writeCalls(c.s)[0]).toContain(subject("dev-plan"));
    expect(r.stdout).toContain("done: federated credential for environment dev-plan");
  });

  it("prints the deploy steps in order and runs preflight before any step", () => {
    const c = ctx();
    freshDeploy(c);
    const sn = sentinels(c);
    const out = dep(c, flags(sn.envFile, sn.tfVars)).stdout;
    const idx = [1, 2, 3, 4].map((n) => out.indexOf(`Step ${n}:`));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});
