#!/usr/bin/env bash
# Repo security and Azure deploy cutover for the public platform repo.
#   cutover.sh security [flags]   harden the empty public repo (run BEFORE the first push)
#   cutover.sh deploy   [flags]   move the Azure deploy over from the private repo (run AFTER the push)
# Both default to a dry run (reads only, prints the plan). --apply makes the writes.
# Output names only: no secret, variable value, token or key is ever printed. Values reach `gh`
# only on stdin; `az` receives only non-secret ids. Never run with `set -x`.
# Needs: bash, gh (2.4 or later), jq; deploy also needs az. Runbook: docs/public-repo/cutover.md
set -euo pipefail

SELF=$(basename "$0")
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCOPES_FILE="$SCRIPT_DIR/variable-scopes.json"

usage() {
  cat <<USAGE
Usage:
  $SELF security [--new-repo <owner/name>] [--apply]
  $SELF deploy --old-repo <owner/name> --oidc-app <display name or appId> [flags] [--apply]

Common flags:
  --new-repo <owner/name>  the public repo (default kdcllc/moedim-book-platform)
  --apply                  make the changes (default: dry run, prints the plan, names only)
  --help                   this text

deploy flags:
  --old-repo <owner/name>  private repo to copy variable values from (required)
  --oidc-app <name|appId>  Entra app that already signs the private repo in (required)
  --env-file <path>        KEY=value file with secret values (default ./.env)
  --tf-vars-file <path>    KEY=value file with variable values, kept outside the repo (default none;
                           without it a missing value is prompted for silently, empty answer skips it)
  --swa-name <name>        Static Web App name (optional; lets az read the deployment token)
  --swa-resource-group <rg>  its resource group (optional, with --swa-name)

Exit codes: 0 ok, 1 preflight or run failure, 2 usage error.
USAGE
}

die_usage() { echo "$SELF: $1" >&2; usage >&2; exit 2; }
fail() { echo "$SELF: $1" >&2; exit 1; }

# ---------- arguments ----------
SUB="${1:-}"
case "$SUB" in
  -h|--help) usage; exit 0 ;;
  security|deploy) shift ;;
  "") usage >&2; exit 2 ;;
  *) die_usage "unknown subcommand: $SUB" ;;
esac

NEW_REPO="kdcllc/moedim-book-platform"
APPLY=0
OLD_REPO=""
OIDC_APP=""
ENV_FILE="./.env"
TF_VARS_FILE=""
SWA_NAME=""
SWA_RG=""

need_val() { [ "$#" -ge 2 ] && [ -n "$2" ] || die_usage "flag $1 needs a value"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --apply) APPLY=1; shift ;;
    --new-repo) need_val "$@"; NEW_REPO="$2"; shift 2 ;;
    --old-repo|--oidc-app|--env-file|--tf-vars-file|--swa-name|--swa-resource-group)
      [ "$SUB" = "deploy" ] || die_usage "flag $1 only applies to deploy"
      need_val "$@"
      case "$1" in
        --old-repo) OLD_REPO="$2" ;;
        --oidc-app) OIDC_APP="$2" ;;
        --env-file) ENV_FILE="$2" ;;
        --tf-vars-file) TF_VARS_FILE="$2" ;;
        --swa-name) SWA_NAME="$2" ;;
        --swa-resource-group) SWA_RG="$2" ;;
      esac
      shift 2 ;;
    *) die_usage "unknown flag: $1" ;;
  esac
done

case "$NEW_REPO" in */*) ;; *) die_usage "--new-repo must be owner/name" ;; esac
NEW_OWNER=${NEW_REPO%%/*}
NEW_NAME=${NEW_REPO#*/}

if [ "$APPLY" = 1 ]; then MODE="apply"; else MODE="dry run"; fi
CHANGES=0
MISSING=()

say() { printf '%s\n' "$*"; }
already() { say "  already set: $1"; }

# write_gh_api <description> <method> <path> <json>   (json goes on stdin, never in argv)
write_gh_api() {
  local desc="$1" method="$2" path="$3" json="$4"
  if [ "$APPLY" = 1 ]; then
    printf '%s' "$json" | gh api -X "$method" "$path" --input - >/dev/null
    say "  done: $desc"
    CHANGES=$((CHANGES + 1))
  else
    say "  would: $desc"
  fi
}

# ---------- shared preflight ----------
preflight_common() {
  command -v gh >/dev/null 2>&1 || fail "gh is not installed"
  command -v jq >/dev/null 2>&1 || fail "jq is not installed"
  gh auth status >/dev/null 2>&1 || fail "gh is not signed in (run: gh auth login)"
  local priv
  priv=$(gh api "repos/$NEW_REPO" --jq '.private' 2>/dev/null) || fail "repo $NEW_REPO was not found (or gh cannot see it)"
  [ "$priv" = "false" ] || fail "repo $NEW_REPO is not public"
}

# Prints "immutable", "not-immutable" or "unknown".
oidc_sub_state() {
  local body flag
  body=$(gh api "repos/$NEW_REPO/actions/oidc/customization/sub" 2>/dev/null) || { echo unknown; return 0; }
  flag=$(jq -r 'if has("use_immutable_subject") then (.use_immutable_subject|tostring) else "absent" end' <<<"$body" 2>/dev/null || echo absent)
  case "$flag" in
    true) echo immutable ;;
    false) echo not-immutable ;;
    *) echo unknown ;;
  esac
}

# ---------- security ----------
cmd_security() {
  say "cutover security ($MODE) on $NEW_REPO"
  preflight_common

  say "Step 1: secret scanning and push protection"
  local repo_json ss pp
  repo_json=$(gh api "repos/$NEW_REPO")
  ss=$(jq -r '.security_and_analysis.secret_scanning.status // "unknown"' <<<"$repo_json")
  pp=$(jq -r '.security_and_analysis.secret_scanning_push_protection.status // "unknown"' <<<"$repo_json")
  if [ "$ss" = enabled ]; then already "secret scanning"; else
    write_gh_api "enable secret scanning" PATCH "repos/$NEW_REPO" '{"security_and_analysis":{"secret_scanning":{"status":"enabled"}}}'
  fi
  if [ "$pp" = enabled ]; then already "secret scanning push protection"; else
    write_gh_api "enable secret scanning push protection" PATCH "repos/$NEW_REPO" '{"security_and_analysis":{"secret_scanning_push_protection":{"status":"enabled"}}}'
  fi

  say "Step 2: private vulnerability reporting"
  local pvr
  pvr=$(gh api "repos/$NEW_REPO/private-vulnerability-reporting" --jq '.enabled' 2>/dev/null || echo unknown)
  if [ "$pvr" = true ]; then already "private vulnerability reporting"; else
    write_gh_api "enable private vulnerability reporting" PUT "repos/$NEW_REPO/private-vulnerability-reporting" '{}'
  fi

  say "Step 3: Actions default workflow permissions"
  local wf dwp cap
  wf=$(gh api "repos/$NEW_REPO/actions/permissions/workflow" 2>/dev/null || echo '{}')
  dwp=$(jq -r '.default_workflow_permissions // "unknown"' <<<"$wf")
  cap=$(jq -r '.can_approve_pull_request_reviews | tostring' <<<"$wf")
  if [ "$dwp" = read ] && [ "$cap" = false ]; then already "default workflow permissions read, Actions cannot approve PRs"; else
    write_gh_api "set default workflow permissions to read and stop Actions approving PRs" PUT "repos/$NEW_REPO/actions/permissions/workflow" '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}'
  fi

  say "Step 4: approval for fork pull request workflows"
  local fp
  fp=$(gh api "repos/$NEW_REPO/actions/permissions/fork-pr-contributor-approval" --jq '.approval_policy' 2>/dev/null || echo unknown)
  if [ "$fp" = all_external_contributors ]; then already "fork PR approval for all outside contributors"; else
    write_gh_api "require approval for fork PR workflows from all outside contributors" PUT "repos/$NEW_REPO/actions/permissions/fork-pr-contributor-approval" '{"approval_policy":"all_external_contributors"}'
  fi

  say "Step 5: immutable OIDC subject claim"
  local st
  st=$(oidc_sub_state)
  if [ "$st" = immutable ]; then already "OIDC subject claim is immutable"; else
    write_gh_api "set the OIDC subject claim to the immutable format" PUT "repos/$NEW_REPO/actions/oidc/customization/sub" '{"use_immutable_subject":true}'
  fi

  finish
  say "Confirm each setting in the GitHub UI (Settings > Code security; Settings > Actions > General): the endpoint names were not verified against live docs."
}

# ---------- deploy helpers ----------
# kv_value <file> <NAME>: prints the value, returns 1 when file/name/value is missing. Never sources the file.
kv_value() {
  local file="$1" name="$2" line v
  [ -n "$file" ] && [ -f "$file" ] || return 1
  line=$(grep -m1 -E "^[[:space:]]*(export[[:space:]]+)?${name}=" "$file" 2>/dev/null) || return 1
  v=${line#*=}
  v=${v%$'\r'}
  case "$v" in
    \"*\") v=${v#\"}; v=${v%\"} ;;
    \'*\') v=${v#\'}; v=${v%\'} ;;
  esac
  [ -n "$v" ] || return 1
  printf '%s' "$v"
}

# prompt_value <NAME>: silent prompt on the terminal; empty answer or no terminal returns 1.
prompt_value() {
  local v=""
  { printf 'Value for %s (empty to skip): ' "$1" >/dev/tty && IFS= read -rs v </dev/tty; } 2>/dev/null || return 1
  echo >&2
  [ -n "$v" ] || return 1
  printf '%s' "$v"
}

require_scopes() {
  [ -f "$SCOPES_FILE" ] || fail "missing $SCOPES_FILE"
  jq -e 'type=="array"' "$SCOPES_FILE" >/dev/null 2>&1 || fail "$SCOPES_FILE is not valid"
}

APP_ID=""
resolve_oidc_app() {
  local out
  if [[ "$OIDC_APP" =~ ^[0-9a-fA-F-]{36}$ ]]; then
    out=$(az ad app show --id "$OIDC_APP" --query appId -o tsv 2>/dev/null) || out=""
  else
    out=$(az ad app list --display-name "$OIDC_APP" --query "[].appId" -o tsv 2>/dev/null) || out=""
  fi
  out=$(printf '%s\n' "$out" | sed '/^$/d')
  [ -n "$out" ] || return 1
  [ "$(printf '%s\n' "$out" | wc -l)" -eq 1 ] || { echo "$SELF: more than one Entra app matches --oidc-app; pass the appId" >&2; return 1; }
  APP_ID="$out"
}

# ---------- deploy ----------
cmd_deploy() {
  say "cutover deploy ($MODE): $NEW_REPO"
  [ -n "$OLD_REPO" ] || fail "--old-repo is required"
  [ -n "$OIDC_APP" ] || fail "--oidc-app is required"
  case "$OLD_REPO" in */*) ;; *) fail "--old-repo must be owner/name" ;; esac
  command -v az >/dev/null 2>&1 || fail "az is not installed"
  preflight_common
  az account show >/dev/null 2>&1 || fail "az is not signed in (run: az login)"
  [ "$(oidc_sub_state)" = immutable ] || fail "the OIDC subject claim of $NEW_REPO is not immutable: run '$SELF security --apply' first"
  resolve_oidc_app || fail "the Entra app '$OIDC_APP' was not found"
  require_scopes

  local owner_id repo_id
  owner_id=$(gh api "repos/$NEW_REPO" --jq '.owner.id')
  repo_id=$(gh api "repos/$NEW_REPO" --jq '.id')

  # Step 1: federated credentials
  say "Step 1: federated credentials on Entra app '$OIDC_APP'"
  local envs=(dev dev-plan) e subject cname existing
  existing=$(az ad app federated-credential list --id "$APP_ID" --query "[].subject" -o tsv 2>/dev/null || true)
  for e in "${envs[@]}"; do
    subject="repo:${NEW_OWNER}@${owner_id}/${NEW_NAME}@${repo_id}:environment:${e}"
    cname="${NEW_NAME}-${e}"
    if printf '%s\n' "$existing" | grep -Fxq -- "$subject"; then
      already "federated credential for environment $e"
    elif [ "$APPLY" = 1 ]; then
      az ad app federated-credential create --id "$APP_ID" --parameters \
        "$(jq -cn --arg n "$cname" --arg s "$subject" '{name:$n,issuer:"https://token.actions.githubusercontent.com",subject:$s,audiences:["api://AzureADTokenExchange"]}')" >/dev/null
      say "  done: federated credential for environment $e"
      CHANGES=$((CHANGES + 1))
    else
      say "  would: add federated credential for environment $e"
    fi
  done

  # Step 2: environments
  say "Step 2: environments dev (required reviewer) and dev-plan, branch policy main only"
  local uid
  uid=$(gh api user --jq '.id')
  for e in "${envs[@]}"; do
    local env_json="" env_exists=0 env_ok=0 body
    if env_json=$(gh api "repos/$NEW_REPO/environments/$e" 2>/dev/null); then
      env_exists=1
      if printf '%s' "$env_json" | jq -e --arg e "$e" '
          (.deployment_branch_policy.custom_branch_policies == true)
          and ($e != "dev" or any(.protection_rules[]?; .type == "required_reviewers" and ((.reviewers // []) | length) > 0))' >/dev/null 2>&1; then
        env_ok=1
      fi
    fi
    if [ "$env_ok" = 1 ]; then
      already "environment $e"
    else
      if [ "$e" = dev ]; then
        body=$(jq -cn --argjson id "$uid" '{reviewers:[{type:"User",id:$id}],deployment_branch_policy:{protected_branches:false,custom_branch_policies:true}}')
      else
        body='{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
      fi
      if [ "$env_exists" = 1 ]; then
        write_gh_api "set the required reviewer and custom branch policies on environment $e" PUT "repos/$NEW_REPO/environments/$e" "$body"
      else
        write_gh_api "create environment $e" PUT "repos/$NEW_REPO/environments/$e" "$body"
      fi
    fi
    local pols
    pols=$(gh api "repos/$NEW_REPO/environments/$e/deployment-branch-policies" --jq '.branch_policies[].name' 2>/dev/null || true)
    if printf '%s\n' "$pols" | grep -Fxq main; then
      already "branch policy main on $e"
    else
      write_gh_api "allow only branch main to deploy to $e" POST "repos/$NEW_REPO/environments/$e/deployment-branch-policies" '{"name":"main"}'
    fi
  done

  # Step 3: secrets
  say "Step 3: secrets (names from scripts/repo/variable-scopes.json)"
  local repo_secrets env_secrets_dev env_secrets_plan
  repo_secrets=$(gh api "repos/$NEW_REPO/actions/secrets" --paginate --jq '.secrets[].name' 2>/dev/null || true)
  env_secrets_dev=$(gh api "repos/$NEW_REPO/environments/dev/secrets" --paginate --jq '.secrets[].name' 2>/dev/null || true)
  env_secrets_plan=$(gh api "repos/$NEW_REPO/environments/dev-plan/secrets" --paginate --jq '.secrets[].name' 2>/dev/null || true)
  local name scope senvs val have se
  while IFS=$'\t' read -r name scope senvs; do
    [ -n "$name" ] || continue
    if [ "$scope" = repo ]; then
      se=("-")
    else
      IFS=',' read -r -a se <<<"$senvs"
    fi
    val=""; local fetched=0
    for e in "${se[@]}"; do
      case "$e" in
        -) have=$(printf '%s\n' "$repo_secrets" | grep -Fxc -- "$name" || true) ;;
        dev) have=$(printf '%s\n' "$env_secrets_dev" | grep -Fxc -- "$name" || true) ;;
        dev-plan) have=$(printf '%s\n' "$env_secrets_plan" | grep -Fxc -- "$name" || true) ;;
        *) have=0 ;;
      esac
      local where="repository"; [ "$e" = "-" ] || where="environment $e"
      if [ "$have" != 0 ]; then already "secret $name ($where)"; continue; fi
      if [ "$APPLY" != 1 ]; then say "  would: set secret $name ($where)"; continue; fi
      if [ "$fetched" = 0 ]; then
        val=$(secret_value "$name" || true); fetched=1
      fi
      if [ -z "$val" ]; then
        say "  missing value, skipped: secret $name ($where)"
        MISSING+=("secret $name ($where)")
        continue
      fi
      if [ "$e" = "-" ]; then
        printf '%s' "$val" | gh secret set "$name" --repo "$NEW_REPO" >/dev/null
      else
        printf '%s' "$val" | gh secret set "$name" --repo "$NEW_REPO" --env "$e" >/dev/null
      fi
      say "  done: secret $name ($where)"
      CHANGES=$((CHANGES + 1))
    done
    val=""
  done < <(jq -r '.[] | select(.kind=="secret") | [.name, .scope, ((.environments // []) | if length==0 then "-" else join(",") end)] | @tsv' "$SCOPES_FILE")

  # Step 4: variables
  say "Step 4: variables (repository scope; values copied from $OLD_REPO, else tf-vars file, else prompt)"
  local old_json="" old_loaded=0 vname vval
  while IFS= read -r vname; do
    [ -n "$vname" ] || continue
    if gh api "repos/$NEW_REPO/actions/variables/$vname" >/dev/null 2>&1; then
      already "variable $vname"; continue
    fi
    if [ "$APPLY" != 1 ]; then say "  would: set variable $vname"; continue; fi
    if [ "$old_loaded" = 0 ]; then
      if old_json=$(gh api "repos/$OLD_REPO/actions/variables" --paginate 2>/dev/null | jq -es '[.[].variables[]?]' 2>/dev/null); then
        :
      else
        old_json='[]'
        say "  could not read the variables of $OLD_REPO (no access or wrong name); using the tf-vars file or the prompt"
      fi
      old_loaded=1
    fi
    vval=$(printf '%s' "$old_json" | jq -r --arg n "$vname" '[.[] | select(.name==$n) | .value][0] // empty' 2>/dev/null || true)
    [ -n "$vval" ] || vval=$(kv_value "$TF_VARS_FILE" "$vname" || true)
    [ -n "$vval" ] || vval=$(prompt_value "$vname" || true)
    if [ -z "$vval" ]; then
      say "  missing value, skipped: variable $vname"
      MISSING+=("variable $vname")
      continue
    fi
    printf '%s' "$vval" | jq -Rs --arg n "$vname" '{name:$n,value:.}' | gh api -X POST "repos/$NEW_REPO/actions/variables" --input - >/dev/null
    say "  done: variable $vname"
    CHANGES=$((CHANGES + 1))
    vval=""
  done < <(jq -r '.[] | select(.kind=="variable") | .name' "$SCOPES_FILE")
  old_json=""

  finish
}

# secret_value <NAME>: env file, then az, then silent prompt. Prints the value (captured by the caller only).
secret_value() {
  local name="$1" v=""
  v=$(kv_value "$ENV_FILE" "$name" || true)
  if [ -z "$v" ]; then
    case "$name" in
      AZURE_CLIENT_ID) v="$APP_ID" ;;
      AZURE_TENANT_ID) v=$(az account show --query tenantId -o tsv 2>/dev/null || true) ;;
      AZURE_SUBSCRIPTION_ID) v=$(az account show --query id -o tsv 2>/dev/null || true) ;;
      AZURE_STATIC_WEB_APPS_API_TOKEN)
        if [ -n "$SWA_NAME" ] && [ -n "$SWA_RG" ]; then
          v=$(az staticwebapp secrets list --name "$SWA_NAME" --resource-group "$SWA_RG" --query properties.apiKey -o tsv 2>/dev/null || true)
        fi ;;
    esac
  fi
  [ -n "$v" ] || v=$(prompt_value "$name" || true)
  [ -n "$v" ] || return 1
  printf '%s' "$v"
}

finish() {
  say ""
  if [ "$APPLY" = 1 ]; then
    say "Done: $CHANGES change(s) made."
  else
    say "Dry run: nothing was changed. Re-run with --apply to make the changes above."
  fi
  if [ "${#MISSING[@]}" -gt 0 ]; then
    say "Missing values (set these yourself):"
    local m; for m in "${MISSING[@]}"; do say "  - $m"; done
  fi
  return 0
}

case "$SUB" in
  security) cmd_security ;;
  deploy) cmd_deploy ;;
esac
