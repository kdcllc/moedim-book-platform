import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, put, SCRIPTS, tempDir } from "../fixtures/repo-tools/shims";

const SCRIPT = join(SCRIPTS, "check-workflows.mjs");

// A temp variable-scopes.json: one repo secret, one environment secret (dev), one deploy variable, one TFSTATE_ variable.
const SCOPES = [
  { name: "DEPLOY_KEY", kind: "secret", scope: "repo" },
  { name: "ENV_SECRET", kind: "secret", scope: "env", environments: ["dev"] },
  { name: "DEPLOY_VAR", kind: "variable", scope: "repo" },
  { name: "TFSTATE_ACCOUNT", kind: "variable", scope: "repo" },
  { name: "AZURE_LOCATION", kind: "variable", scope: "repo" },
];

const GUARD = "github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]'";
const SHA = "0123456789abcdef0123456789abcdef01234567";

/** A workflow text. `triggers` is the body of `on:`; `jobs` the body of `jobs:`; `extra` goes before jobs. */
function wf(opts: { on?: string; perms?: boolean; extra?: string; jobs: string }): string {
  return (
    [
      "name: t",
      "on:",
      opts.on ?? "  push:\n    branches: [main]\n  pull_request:",
      ...(opts.perms === false ? [] : ["permissions:", "  contents: read"]),
      opts.extra ?? "",
      "jobs:",
      opts.jobs,
    ].join("\n") + "\n"
  );
}

const job = (name: string, body: string, head = "") =>
  `  ${name}:\n${head}    runs-on: ubuntu-latest\n    steps:\n${body}`;
const step = (line: string) => `      - ${line}\n`;

interface Run {
  status: number | null;
  lines: string[];
  out: string;
  err: string;
}
function check(files: Record<string, string>, scopes: unknown = SCOPES): Run {
  const root = tempDir("check-wf-");
  for (const [name, text] of Object.entries(files)) put(root, `.github/workflows/${name}`, text);
  const sc = put(
    tempDir("check-wf-scopes-"),
    "scopes.json",
    typeof scopes === "string" ? scopes : JSON.stringify(scopes),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "--dir", join(root, ".github/workflows"), "--scopes", sc], {
    encoding: "utf8",
    cwd: root,
  });
  return { status: r.status, lines: r.stdout.split("\n").filter(Boolean), out: r.stdout, err: r.stderr };
}

afterEach(cleanupTempDirs);

describe("check-workflows: baseline", () => {
  it("a clean workflow exits 0 and prints nothing", () => {
    const r = check({ "ci.yml": wf({ jobs: job("build", step("uses: actions/checkout@v4") + step("run: echo hi")) }) });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });

  it("findings are printed as .github/workflows/<file>:<job>: <rule> and exit 1", () => {
    const r = check({ "ci.yml": wf({ perms: false, jobs: job("build", step("run: echo hi")) }) });
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([".github/workflows/ci.yml:*: no top-level permissions"]);
  });
});

describe("check-workflows: forbidden triggers", () => {
  it("flags pull_request_target (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  pull_request_target:", jobs: job("b", step("run: echo")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:*: forbidden trigger pull_request_target");
  });
  it("flags workflow_run (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  workflow_run:\n    workflows: [x]", jobs: job("b", step("run: echo")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:*: forbidden trigger workflow_run");
  });
  it("allows pull_request, push, schedule and workflow_dispatch (TN)", () => {
    const r = check({
      "a.yml": wf({
        on: "  pull_request:\n  push:\n  schedule:\n    - cron: '0 0 * * 0'\n  workflow_dispatch:",
        jobs: job("b", step("run: echo")),
      }),
    });
    expect(r.status).toBe(0);
  });
});

describe("check-workflows: secrets and variables on pull_request", () => {
  it("flags an unguarded PR job that uses a non-GITHUB_TOKEN secret (TP)", () => {
    const r = check({ "a.yml": wf({ jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      "a.yml:deploy: can run on pull_request and uses secret DEPLOY_KEY without the same-repo and Dependabot guard",
    );
  });
  it("allows GITHUB_TOKEN in a PR job (TN)", () => {
    const r = check({ "a.yml": wf({ jobs: job("b", step("run: echo ${{ secrets.GITHUB_TOKEN }}")) }) });
    expect(r.status).toBe(0);
  });
  it("allows the secret in a job guarded by the same-repo and Dependabot guards (TN)", () => {
    const r = check({
      "a.yml": wf({ jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}"), `    if: ${GUARD}\n`) }),
    });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("allows the secret in a push-only workflow (TN)", () => {
    const r = check({
      "a.yml": wf({ on: "  push:", jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}")) }),
    });
    expect(r.status).toBe(0);
  });
  it("allows a job that excludes pull_request events (TN)", () => {
    const r = check({
      "a.yml": wf({
        jobs: job(
          "deploy",
          step("run: echo ${{ secrets.DEPLOY_KEY }}"),
          "    if: github.event_name != 'pull_request'\n",
        ),
      }),
    });
    expect(r.status).toBe(0);
  });
  it("an `||` guard that lets a pull_request through does not count (TP)", () => {
    const r = check({
      "a.yml": wf({
        jobs: job(
          "deploy",
          step("run: echo ${{ secrets.DEPLOY_KEY }}"),
          "    if: github.event.pull_request.head.repo.full_name == github.repository || github.actor != 'dependabot[bot]'\n",
        ),
      }),
    });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:deploy: can run on pull_request and uses secret DEPLOY_KEY");
  });
  it("only the same-repo guard (no Dependabot guard) is not enough (TP)", () => {
    const r = check({
      "a.yml": wf({
        jobs: job(
          "deploy",
          step("run: echo ${{ secrets.DEPLOY_KEY }}"),
          "    if: github.event.pull_request.head.repo.full_name == github.repository\n",
        ),
      }),
    });
    expect(r.status).toBe(1);
  });
  it("a job guarded by a folded multi-line `if: >-` with both guards is clean (TN)", () => {
    const head =
      "    if: >-\n      github.event.pull_request.head.repo.full_name == github.repository &&\n      github.actor != 'dependabot[bot]'\n";
    const r = check({ "a.yml": wf({ jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}"), head) }) });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("the same job without the guard is a finding (TP)", () => {
    const r = check({ "a.yml": wf({ jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:deploy: can run on pull_request and uses secret DEPLOY_KEY");
  });
  it("a folded `if:` that has only one of the two guards is a finding (TP)", () => {
    const head = "    if: >-\n      github.event.pull_request.head.repo.full_name == github.repository\n";
    const r = check({ "a.yml": wf({ jobs: job("deploy", step("run: echo ${{ secrets.DEPLOY_KEY }}"), head) }) });
    expect(r.status).toBe(1);
  });

  it("flags a deploy variable in an unguarded PR job (TP)", () => {
    const r = check({ "a.yml": wf({ jobs: job("b", step("run: echo ${{ vars.DEPLOY_VAR }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      "a.yml:b: can run on pull_request and uses variable DEPLOY_VAR without the same-repo and Dependabot guard",
    );
  });
  it("allows AZURE_LOCATION and TFSTATE_* variables in a PR job (TN)", () => {
    const r = check({
      "a.yml": wf({ jobs: job("b", step("run: echo ${{ vars.AZURE_LOCATION }} ${{ vars.TFSTATE_ACCOUNT }}")) }),
    });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("allows a deploy variable in a push-only workflow (TN)", () => {
    const r = check({ "a.yml": wf({ on: "  push:", jobs: job("b", step("run: echo ${{ vars.DEPLOY_VAR }}")) }) });
    expect(r.status).toBe(0);
  });
  it("flags a workflow-level env secret in a PR workflow (TP)", () => {
    const r = check({
      "a.yml": wf({ extra: "env:\n  K: ${{ secrets.DEPLOY_KEY }}", jobs: job("b", step("run: echo")) }),
    });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:*: workflow-level secret DEPLOY_KEY reaches pull_request runs");
  });
});

describe("check-workflows: top-level permissions", () => {
  it("flags a workflow without top-level permissions (TP)", () => {
    const r = check({ "a.yml": wf({ perms: false, jobs: job("b", step("run: echo")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:*: no top-level permissions");
  });
  it("a job-level permissions block does not stand in for the top-level one (TP)", () => {
    const r = check({
      "a.yml": wf({ perms: false, jobs: job("b", step("run: echo"), "    permissions:\n      contents: read\n") }),
    });
    expect(r.status).toBe(1);
  });
  it("accepts a top-level permissions block (TN)", () => {
    expect(check({ "a.yml": wf({ jobs: job("b", step("run: echo")) }) }).status).toBe(0);
  });
});

describe("check-workflows: action pinning", () => {
  it("flags a third-party action pinned by tag (TP)", () => {
    const r = check({ "a.yml": wf({ jobs: job("b", step("uses: hashicorp/setup-terraform@v3")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:b: third-party action not pinned by SHA: hashicorp/setup-terraform@v3");
  });
  it("flags a third-party action pinned by a short SHA (TP)", () => {
    const r = check({ "a.yml": wf({ jobs: job("b", step("uses: hashicorp/setup-terraform@0123456")) }) });
    expect(r.status).toBe(1);
  });
  it("accepts a third-party action pinned by a full 40-hex SHA (TN)", () => {
    const r = check({ "a.yml": wf({ jobs: job("b", step(`uses: hashicorp/setup-terraform@${SHA} # v3`)) }) });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("accepts actions/* by tag (TN)", () => {
    expect(check({ "a.yml": wf({ jobs: job("b", step("uses: actions/setup-node@v4")) }) }).status).toBe(0);
  });
});

describe("check-workflows: reusable workflows", () => {
  const callee = (extra = "") => wf({ on: "  workflow_call:", extra, jobs: job("inner", step("run: echo")) });
  const caller = (body: string, head = "") =>
    wf({ jobs: `  call:\n${head}    uses: ./.github/workflows/reuse.yml\n${body}` });

  it("flags a PR-capable caller with `secrets: inherit` (TP)", () => {
    const r = check({ "reuse.yml": callee(), "main.yml": caller("    secrets: inherit\n") });
    expect(r.status).toBe(1);
    expect(r.out).toContain("main.yml:call: can run on pull_request and uses secrets: inherit");
  });
  it("accepts `secrets: inherit` from a guarded caller (TN)", () => {
    const r = check({ "reuse.yml": callee(), "main.yml": caller("    secrets: inherit\n", `    if: ${GUARD}\n`) });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("accepts `secrets: inherit` from a push-only caller (TN)", () => {
    const r = check({
      "reuse.yml": callee(),
      "main.yml": wf({
        on: "  push:",
        jobs: "  call:\n    uses: ./.github/workflows/reuse.yml\n    secrets: inherit\n",
      }),
    });
    expect(r.status).toBe(0);
  });
  it("flags a PR-capable caller of a reusable workflow whose workflow-level env holds secrets (TP)", () => {
    const r = check({ "reuse.yml": callee("env:\n  K: ${{ secrets.DEPLOY_KEY }}"), "main.yml": caller("") });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      "main.yml:call: can run on pull_request and calls reuse.yml, whose workflow-level env uses secrets (DEPLOY_KEY)",
    );
  });
  it("accepts a guarded caller of a reusable workflow with env secrets (TN)", () => {
    const r = check({
      "reuse.yml": callee("env:\n  K: ${{ secrets.DEPLOY_KEY }}"),
      "main.yml": caller("", `    if: ${GUARD}\n`),
    });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("flags a caller whose permissions do not cover the called workflow's jobs (TP)", () => {
    const writer = wf({
      on: "  workflow_call:",
      jobs: job("inner", step("run: echo"), "    permissions:\n      contents: write\n"),
    });
    const r = check({ "reuse.yml": writer, "main.yml": caller("") });
    expect(r.status).toBe(1);
    expect(r.out).toContain("main.yml:call: nested job inner requests contents: write but caller allows read");
  });
  it("flags an environment-scoped secret passed in a caller's secrets: block (TP)", () => {
    const r = check({
      "reuse.yml": callee(),
      "main.yml": wf({
        on: "  push:",
        jobs: "  call:\n    uses: ./.github/workflows/reuse.yml\n    secrets:\n      X: ${{ secrets.ENV_SECRET }}\n",
      }),
    });
    expect(r.status).toBe(1);
    expect(r.out).toContain("main.yml:call: environment-scoped secret ENV_SECRET passed in a caller's secrets:");
  });
});

describe("check-workflows: scopes", () => {
  it("flags an environment-scoped secret read in a job without environment: (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  push:", jobs: job("b", step("run: echo ${{ secrets.ENV_SECRET }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:b: environment-scoped secret ENV_SECRET used in a job without environment:");
  });
  it("accepts the same secret inside an environment job (TN)", () => {
    const r = check({
      "a.yml": wf({
        on: "  push:",
        jobs: job("b", step("run: echo ${{ secrets.ENV_SECRET }}"), "    environment: dev\n"),
      }),
    });
    expect(r.out).toBe("");
    expect(r.status).toBe(0);
  });
  it("flags a secret name missing from variable-scopes.json (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  push:", jobs: job("b", step("run: echo ${{ secrets.NOT_LISTED }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:b: secret NOT_LISTED missing from variable-scopes.json");
  });
  it("flags a variable name missing from variable-scopes.json (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  push:", jobs: job("b", step("run: echo ${{ vars.NOT_LISTED }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("a.yml:b: variable NOT_LISTED missing from variable-scopes.json");
  });
  it("accepts names that the scopes file lists (TN)", () => {
    const r = check({
      "a.yml": wf({
        on: "  push:",
        jobs: job("b", step("run: echo ${{ secrets.DEPLOY_KEY }} ${{ vars.DEPLOY_VAR }}")),
      }),
    });
    expect(r.status).toBe(0);
  });
  it("a secret listed as a variable (wrong kind) counts as missing (TP)", () => {
    const r = check({ "a.yml": wf({ on: "  push:", jobs: job("b", step("run: echo ${{ secrets.DEPLOY_VAR }}")) }) });
    expect(r.status).toBe(1);
    expect(r.out).toContain("secret DEPLOY_VAR missing from variable-scopes.json");
  });
});

describe("check-workflows: usage and exit codes", () => {
  const raw = (args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd: tempDir("check-wf-cwd-") });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };

  it("--help exits 0 with the usage", () => {
    const r = raw(["--help"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage: node scripts/repo/check-workflows.mjs");
  });
  it("an unknown flag exits 2", () => {
    const r = raw(["--nope"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("unknown argument --nope");
  });
  it("a flag without a value exits 2", () => {
    const r = raw(["--dir"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("--dir needs a value");
  });
  it("a missing workflows directory exits 2", () => {
    const d = tempDir("check-wf-none-");
    const sc = put(d, "s.json", "[]");
    const r = raw(["--dir", join(d, "absent"), "--scopes", sc]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("no such directory");
  });
  it("an unreadable or non-array scopes file exits 2", () => {
    expect(check({ "a.yml": wf({ jobs: job("b", step("run: echo")) }) }, "{not json").status).toBe(2);
    const r = check({ "a.yml": wf({ jobs: job("b", step("run: echo")) }) }, "{}");
    expect(r.status).toBe(2);
    expect(r.err).toContain("must be an array");
  });
  it("exit 0 for clean and 1 for findings", () => {
    expect(check({ "a.yml": wf({ jobs: job("b", step("run: echo")) }) }).status).toBe(0);
    expect(check({ "a.yml": wf({ perms: false, jobs: job("b", step("run: echo")) }) }).status).toBe(1);
  });
});

describe("check-workflows: plain scalars YAML rejects", () => {
  const withStep = (line: string) => wf({ jobs: job("b", step(line)) });
  it("flags the exact old deploy-dev line 154 with file and line (TP)", () => {
    const r = check({ "a.yml": withStep('run: echo "Plan only: the book check runs on apply."') });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^\.github\/workflows\/a\.yml:line \d+: plain scalar holds ': '/m);
  });
  it("flags ' #' inside an open quote or expression (TP)", () => {
    expect(check({ "a.yml": withStep('run: echo "a #b"') }).status).toBe(1);
    expect(check({ "a.yml": withStep("run: echo ${{ a }} ${{ b # c") }).status).toBe(1);
  });
  it("accepts quoted values, block scalars with their content, real comments (TN)", () => {
    const ok = [
      "run: 'echo \"Plan only, x: y\"'",
      'run: "echo a: b"',
      'run: |\n          echo "a: b # c"\n          echo x: y',
      "run: >-\n          echo a: b",
      "run: echo hi # a real comment: yes",
      "uses: actions/checkout@v4 # v4",
    ];
    for (const line of ok) {
      const r = check({ "a.yml": withStep(line) });
      expect(r.out, line).toBe("");
      expect(r.status, line).toBe(0);
    }
  });
});
