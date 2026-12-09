# Cutover: security settings and Azure deploy

How to open the public repo safely and move the Azure deploy from the private repo. The script is
`scripts/repo/cutover.sh`; this page lists names only and never a value. Both subcommands are a dry run
until you pass `--apply`; a dry run makes read calls only.

## Prerequisites

- `gh` (2.4 or later) signed in as an owner of the new repo, `jq`, and for `deploy` also `az` signed in
  (`az login`) with rights to add federated credentials to the existing Entra app.
  `security` needs `gh` and `jq` only (no Azure CLI).
- An empty **public** repo (default `kdcllc/moedim-book-platform`; `--new-repo` overrides).
- The private (old) repo, still holding the variables to copy (`--old-repo`).
- The Entra app that signs the private repo in (`--oidc-app`, display name or appId).
- A KEY=value env file with the secret values (default `./.env`; keep it outside the repo or git-ignored) and,
  optionally, a KEY=value `--tf-vars-file` outside the repo for variables missing in the old repo. Without
  them each missing value is prompted for silently; an empty answer skips it by name.
- Optional `--swa-name` and `--swa-resource-group` so `az` reads the Static Web App deployment token.
- Names, kinds and scopes come from `scripts/repo/variable-scopes.json` (human view: `tf-variables.md`).

## Order of operations

1. Create the empty public repo on GitHub (no files, no README).
2. `scripts/repo/cutover.sh security` (dry run), then `scripts/repo/cutover.sh security --apply`.
3. Stage, scan, commit and push: run `npm run check:identifiers` and let the `secret-scan` workflow run on the
   push. Push only when both are clean.
4. `scripts/repo/cutover.sh deploy --old-repo <owner/name> --oidc-app <app>` (dry run), then the same with `--apply`.
5. Run the `terraform-dev-all` workflow from the new repo with action `plan`.
6. Run `deploy-dev` from the new repo.
7. Switch off the private repo's deploy (below).

## What each step changes

`security` (needs `gh` and `jq`, no Azure CLI; preflight: signed in, the repo exists and is public, else exit 1):

- secret scanning and push protection on (`PATCH repos/<r>` `security_and_analysis`);
- private vulnerability reporting on (`PUT repos/<r>/private-vulnerability-reporting`);
- Actions default workflow permissions `read`, Actions may not approve PRs (`PUT repos/<r>/actions/permissions/workflow`);
- approval required for fork PR workflows from all outside contributors
  (`PUT repos/<r>/actions/permissions/fork-pr-contributor-approval`, `all_external_contributors`);
- immutable OIDC subject claim (`PUT repos/<r>/actions/oidc/customization/sub`, `use_immutable_subject: true`).

After `security --apply`, confirm each setting in the GitHub UI (Settings, Code security; Settings, Actions,
General): the endpoint names were not verified against live docs.

`deploy` (needs `gh` and `az`; preflight: both signed in, new repo public, the OIDC subject claim is immutable
else stop with "run `cutover.sh security --apply` first", the Entra app exists; any failure exits 1):

1. OIDC: adds a federated credential on the existing app for each of `dev` and `dev-plan`, subject
   `repo:<owner>@<owner id>/<repo>@<repo id>:environment:<env>` (ids read from GitHub at run time); skips ones that exist.
2. Environments: creates `dev` (you as required reviewer) and `dev-plan`, both limited to branch `main`.
3. Secrets: the names in `tf-variables.md` (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`,
   `FOUNDRY_API_KEY`, `AZURE_IMAGE_API_KEY`, `FAMILYID_CLIENT_ID`, `FAMILYID_CLIENT_SECRET`,
   `FAMILYID_OPENID_CONFIG_URL` in the environments `dev` and `dev-plan`; `AZURE_STATIC_WEB_APPS_API_TOKEN` at
   repo scope). Values come from the env file, then `az` (app id, tenant, subscription, SWA token), then a silent
   prompt. A missing value is listed by name and skipped.
4. Variables: every variable in `tf-variables.md`, at repo scope. Values are copied from the old repo, else the
   tf-vars file, else prompted. Nothing is written to disk or printed; values reach `gh` on stdin only.

Re-running after success makes no write call and prints "already set" per item. Nothing creates Azure
resources.

## Expect many approvals

A required reviewer on `dev` means one approval per environment job: about 11 in `terraform-dev-all`
(apply and destroy jobs run in `dev`) and 3 in `deploy-dev`. Plan runs use `dev-plan`, which has no reviewer.

## Pull requests and forks

Every PR stack check runs offline (inline fmt and validate), and the online jobs are dispatch-only, so a fork
PR never reaches an environment, a secret or Azure.

## If the first `terraform-dev-all` plan sees empty `AZURE_*` ids

The environment secrets are not reaching the `tf-deploy-base` environment job. Check, in order:

1. the secrets exist on both `dev` and `dev-plan` (Settings, Environments);
2. the job in `tf-deploy-base.yaml` declares `environment:` (it must, or it sees no environment secret);
3. if still empty, pass them from the caller with `secrets:` on the `uses:` job, and record the change in the
   repo's decision notes.

## Switch off the private repo's deploy (manual)

After the new repo's `deploy-dev` succeeds: remove the private repo's federated credentials from the Entra app
(Entra, App registrations, Certificates and secrets, Federated credentials), then disable its workflows
(Actions, each workflow, Disable) and remove its Azure secrets.

## Rollback

- `security`: set each setting back in the GitHub UI; nothing else depends on them.
- `deploy`: delete the new repo's `dev` and `dev-plan` environments (this removes their secrets), delete the
  repo variables and `AZURE_STATIC_WEB_APPS_API_TOKEN`, and remove the two new federated credentials. The
  private repo's deploy is untouched until you switch it off, so it keeps working.

## If a leak is found after the push

Rotate the exposed value first (key, token or secret at its source), then delete and recreate the repo; a
public history cannot be cleaned reliably. Before you redo the order of operations from step 1, remove the two federated credentials created for the old
repo (`moedim-book-platform-dev` and `moedim-book-platform-dev-plan`, see Rollback): the recreated repo has a new
id, so the create call would fail on the duplicate name.
