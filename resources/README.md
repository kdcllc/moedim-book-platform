# Family-book back end: Terraform dev environment

Everything in Azure for the dev family-book back end is described here, one stack per domain, built from reusable
modules. **The environment is live.** `apply` creates or changes paid resources; new changes are applied only by the owner, and CI runs
them (GitHub Actions, with a reviewer approval). The foundation site's Bicep (`infra/main.bicep`) is separate and unchanged.

## Layout

```
modules/<name>/        reusable library modules (azurerm 5.x; azapi only where azurerm cannot do the job)
modules/naming/        the one naming formula, with an offline test
resources/<domain>/    one root stack per domain: main.tf, data.tf, variables.tf, providers.tf, backend.tf,
                       stack-decision.md, envs/dev.tfvars, .terraform.lock.hcl
```

Workload values (identical in every stack, in each `envs/dev.tfvars`): `organization_name = famb`, `resource = fbook`,
`environment = dev`, `location = eastus2`. Resource-group layout `single`: one resource group `rg-famb-fbook-dev`. No
subscription id, tenant id, object id, key or environment-specific resource name is committed: the reused Communication
Service names and the custom domain come from GitHub variables as `TF_VAR_*` (see `docs/public-repo/tf-variables.md`).

Every stack has its own state, key `tfstate.fbook.<domain>.dev`. A stack reads other stacks with `data` blocks only (no
`terraform_remote_state`, no ids in tfvars), rebuilding names from the workload values, and never reads an equal or higher
tier.

| Tier | Stack | Owns |
|---|---|---|
| 1 | `resource-group` | the resource group |
| 2 | `budgets` | monthly budget with an email alert at 80 % |
| 2 | `identity` | the API's user-assigned managed identity |
| 2 | `observability` | Log Analytics workspace (0.15 GB daily cap), Application Insights |
| 3 | `key-vaults` | Key Vault, roles `Key Vault Secrets User` (API) and `Key Vault Secrets Officer` (deploying principal) |
| 3 | `container-registry` | ACR Basic, roles `AcrPull` (API) and `AcrPush` (deploying principal) |
| 3 | `storage` | data account (blob containers `photos`, `work`, `orders`, `pdf` and `books` for the published books; 7-day soft delete) and Durable account, both with prevent_destroy, the four storage roles of the API |
| 3 | `databases` | Cosmos DB serverless (keys off, continuous 7-day backup, prevent_destroy), database and containers `orders`, `costs`, `audit`, `accounts`, `settings`, `support`, `catalog`, `books`, `waitlist`, `codes`, `sessions` (the last two with TTL on, `default_ttl = -1`, so each item's own `ttl` removes it), data role of the API |
| 3 | `communication` | the `noreply` sender username on the reused email domain `moedim.dev`, and the API identity's assignment of the custom role "ACS Email Sender" (created by hand, setup step 3) on the existing Communication Service |
| 4 | `container-apps` | Container Apps environment, the API Container App (`container_app_url`) |
| 5 | `static-web-apps` | dev Static Web App and its linked backend |

### Names

`modules/naming` is the only place names are built (`terraform test` checks every name and length). `<sfx>` is the first 6
hex characters of `sha1("<subscription id>-famb-fbook-dev")`.

| Resource | Name |
|---|---|
| resource group | `rg-famb-fbook-dev` |
| budget | `budget-famb-fbook-dev` |
| identity | `id-famb-fbook-dev` |
| Log Analytics / Application Insights | `log-famb-fbook-dev` / `appi-famb-fbook-dev` |
| Key Vault | `kv-famb-fbook-dev-<sfx>` |
| registry | `acrfambfbookdev<sfx>` |
| data storage / Durable storage | `stfambfbookdev<sfx>` / `stdfambfbookdev<sfx>` |
| Cosmos DB | `cosmos-famb-fbook-dev-<sfx>` |
| Container Apps environment / app | `cae-famb-fbook-dev` / `ca-famb-fbook-dev` |
| Static Web App | `swa-famb-fbook-dev` |

### Deviations from the terraform-azure pack (recorded in each affected `stack-decision.md`)

- Role assignments live in the stack that owns their **scope**. The pack catalog puts them in `identity` (tier 2), but their
  scopes are tier-3 resources and a stack may not read a higher tier.
- `static-web-apps` is a new tier-5 row instead of `app-services`, because it must read the tier-4 Container App.
- `budgets` is a new row (`rg_segment` `cost`), because the pack has no cost row.
- `modules/naming` is the one resource-free module (one naming formula shared by all stacks).
- Globally unique names add `-<sfx>`, and storage and registry names drop hyphens (global uniqueness and Azure character
  rules): a departure from the pack's single pattern.
- Each module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit the stack
  provider's settings, and module calls cannot use `count`, `for_each` or `depends_on`. A module whose resources need a stack
  setting repeats it in its own provider block (`storage_use_azuread = true` in `storage_account`, the Key Vault
  `purge_soft_delete_on_destroy = false` feature in `key_vault`). Stacks order modules through references, never
  `depends_on` on a module call.
- `communication` is the one stack that reaches outside `rg-famb-fbook-dev`: it uses the existing workload's Communication
  Service, Email Service and verified domain in `acs_resource_group` (referenced by id strings, never imported or owned; a second
  Email Service for the same domain would clash with the DKIM selectors).
- The Container App is `azurerm_container_app` (module `container_app`): on azurerm 5.x `custom_scale_rule.identity_id`
  covers the KEDA rules with a managed identity, so the azapi app of the first design is dropped. The Static Web App and
  its linked backend stay azapi, each with its why-comment.

### azurerm 5.x migration

Cosmos `local_authentication_disabled = true` is now `local_authentication_enabled = false` (inverted: keys stay OFF), and
Key Vault `enable_rbac_authorization = true` is now `rbac_authorization_enabled = true`. Stack providers set
`resource_provider_registrations = "legacy"` plus `resource_providers_to_register` for the providers a stack needs.

## Where every resource of the first design went

The first design was one root module (`infra/terraform/dev/`, never committed). Nothing was dropped; only the Static Web
App's app settings were removed on purpose.

| First-design resource | Now |
|---|---|
| `data.azurerm_client_config.current` | `data.tf` of every stack (tier 1: `main.tf`) |
| `azurerm_resource_group.main` | `resource-group`, module `resource_group` |
| `azurerm_log_analytics_workspace.main`, `azurerm_application_insights.main` | `observability`, modules `log_analytics_workspace` (0.15 GB daily cap), `application_insights` |
| `azurerm_user_assigned_identity.api` | `identity`, module `user_assigned_identity` |
| `azurerm_storage_account.data`, `azurerm_storage_container.data` (5), `azurerm_storage_management_policy.data` | `storage`, module `storage_account` (containers, 30-day `photos/` delete rule, 7-day soft delete, `prevent_destroy`) |
| `azurerm_storage_account.durable` | `storage`, module `storage_account` (`prevent_destroy`, no soft delete) |
| `azurerm_role_assignment.data_blob`, `durable_blob`, `durable_queue`, `durable_table` | `storage`, module `role_assignment` (four calls) |
| `azurerm_cosmosdb_account.main`, `..._sql_database.main`, `..._sql_container` `orders`, `costs`, `audit` | `databases`, module `cosmosdb_account` (continuous 7-day backup, `prevent_destroy`) |
| `azurerm_cosmosdb_sql_role_assignment.api` | `databases`, module `cosmosdb_sql_role_assignment` |
| `azurerm_key_vault.main`, `azurerm_role_assignment.kv_secrets_user` | `key-vaults`, modules `key_vault`, `role_assignment` (plus the new Secrets Officer role for CI) |
| `azurerm_container_registry.main`, `azurerm_role_assignment.acr_pull` | `container-registry`, modules `container_registry`, `role_assignment` (plus the new `AcrPush` role for CI) |
| `azurerm_container_app_environment.main` | `container-apps`, module `container_app_environment` |
| `azapi_resource.api` (Container App, KEDA rules, Key Vault secrets, env) | `container-apps`, module `container_app` (`azurerm_container_app`); the storage, Cosmos DB endpoints and database name are built from `modules/naming` (no data source on those accounts, so no account key reaches this state) |
| `azurerm_static_web_app.dev` | `static-web-apps`, module `static_web_app` (azapi); its `app_settings` are removed (the site has no sign-in provider any more, so CI sets no sign-in values either) |
| `azapi_resource.swa_backend` | `static-web-apps`, module `static_web_app_linked_backend` (azapi) |
| `azurerm_consumption_budget_resource_group.main` | `budgets`, module `consumption_budget` |

| First-design variable | Now |
|---|---|
| `location` | `location` (every stack) |
| `name_prefix` | `organization_name` + `resource` |
| `image_tag`, `max_parallel_orders`, `min_replicas`, `family_order_cap`, `foundry_resource`, `chat_deployment`, `image_endpoint`, `image_deployment`, `image_api_version`, `foundry_key_secret_name`, `image_key_secret_name` | `container-apps` (same defaults; `image_tag`, `foundry_resource`, `image_endpoint` have none) |
| `budget_amount`, `owner_email` | `budgets` |
| `entra_client_id`, `entra_client_secret` | removed: CI used to set `FAMILYID_CLIENT_ID` and `FAMILYID_CLIENT_SECRET` on the site; since the own sign-in `deploy-dev` no longer reads or sets them |
| `tags` | every stack (set in `envs/dev.tfvars`) |

Outputs: `resource_group`, `acr_name`, `acr_login_server`, `key_vault_name`, `container_app_url`, `static_web_app_name`,
`static_web_app_host` and `durable_queues` are outputs of the stack that owns them. The deployment token output is gone:
the deploy workflow reads it from Azure when it needs it.

## One-time setup by hand

1. Sign in with the Azure CLI as someone who may create app registrations and role assignments.
2. Run the pack's script twice (the second run reuses the app and adds a second federated credential):
   ```
   .claude/skills/terraform-azure/scripts/create-azure-oidc.sh --host github --github-org <org> --github-repo <repo> --github-environment dev
   .claude/skills/terraform-azure/scripts/create-azure-oidc.sh --host github --github-org <org> --github-repo <repo> --github-environment dev-plan
   ```
3. Give the app's principal, on the subscription: **Contributor** and **Role Based Access Control Administrator**. Limit the
   RBAC Administrator condition to the roles CI assigns: Storage Blob Data Contributor, Storage Blob Data Owner, Storage Queue
   Data Contributor, Storage Table Data Contributor, Key Vault Secrets User, Key Vault Secrets Officer, AcrPull, AcrPush, ACS Email Sender. If you
   skip the condition, the principal can assign any role on the subscription; that broader right must then be accepted knowingly.
   Create the custom role **ACS Email Sender** first, because it is not built in: actions
   `Microsoft.Communication/CommunicationServices/read`, `Microsoft.Communication/CommunicationServices/write` and
   `Microsoft.Communication/EmailServices/write`, with an assignable scope that includes the existing Communication Service
   (otherwise the `communication` plan fails at the role lookup). The `communication` stack also creates the sender username in
   `acs_resource_group`, so CI's Contributor must cover that group (the subscription-level Contributor above does; confirm it).
   Accepted risk: `CommunicationServices/write` also lets the API identity change the existing Communication Service (for
   example its linked domains).
4. In GitHub, create the environments `dev` (with **required reviewers**) and `dev-plan` (no reviewers), and restrict both
   environments' deployment branches to `main`, so a workflow edited on another branch cannot obtain the Azure token.
   Be plain about what this means: `dev-plan` uses the **same app and the same Azure rights** as `dev`, so only the reviewer
   step differs, and anyone who can change workflows on `main` can act on the subscription. (Alternative, not taken: a second
   app with read-only rights for `dev-plan`.) Required reviewers and branch rules on a private repository depend on the GitHub
   plan; check Settings > Environments.
5. Set the secrets and variables (names only here; the full list with scope, required or optional and consumers is
   `docs/public-repo/tf-variables.md`, machine-readable as `scripts/repo/variable-scopes.json`). Every variable is
   repository-scoped. The deploy secrets are scoped to the environments `dev` and `dev-plan` (set each one in both) and are
   read only by jobs that declare the environment; the workflows pass no secret to a called workflow. The
   environment-specific Terraform values are not committed: they arrive as `TF_VAR_*` from the repository variables
   `TF_<STACK>_<NAME>` (`TF_COMMUNICATION_ACS_RESOURCE_GROUP`, `TF_COMMUNICATION_ACS_NAME`, `TF_COMMUNICATION_ACS_HOST`,
   `TF_COMMUNICATION_EMAIL_SERVICE_NAME`, `TF_CONTAINER_APPS_ACS_ENDPOINT` and, optionally,
   `TF_STATIC_WEB_APPS_CUSTOM_DOMAINS`). A required one left empty fails the plan with a message naming the variable. For a
   local run, export the same `TF_VAR_<terraform variable>` environment variables.

   | Kind | Name | Used by |
   |---|---|---|
   | secret (`dev`, `dev-plan`) | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | every Azure job (OIDC) |
   | secret (`dev`, `dev-plan`) | `FOUNDRY_API_KEY`, `AZURE_IMAGE_API_KEY` | `terraform-dev-all` job `key-vault-secrets`, `deploy-dev` (sync) |
   | secret (repository) | `AZURE_STATIC_WEB_APPS_API_TOKEN` | the frozen site's tags only (`docs/hanukkah-site.md`) |
   | variable | `TF_<STACK>_<NAME>` (see above) | the Terraform base workflow |
   | variable | `TFSTATE_RESOURCE_GROUP`, `TFSTATE_STORAGE_ACCOUNT`, `TFSTATE_CONTAINER` | bootstrap, every stack |
   | variable | `AZURE_LOCATION` | bootstrap |
   | variable | `BUDGET_ALERT_EMAIL` | `terraform-budgets`, `terraform-dev-all` |
   | variable | `FOUNDRY_RESOURCE`, `IMAGE_ENDPOINT` | `terraform-container-apps`, `terraform-dev-all`, `deploy-dev` |
   | variable | `ACR_NAME` (optional) | `terraform-container-apps`, `terraform-dev-all`, `deploy-dev` |
   | variable | `ADMIN_OWNER` (optional) | `terraform-container-apps`, `terraform-dev-all`, `deploy-dev` |
   | variable | `SITE_URL` (optional) | `terraform-container-apps`, `terraform-dev-all`, `deploy-dev` |
   | variable | `CONTACT_EMAIL` (optional) | `deploy-dev` |

   `ADMIN_OWNER` becomes the app setting `OWNER_EMAIL`: your sign-in email (the address you get the codes at; compared
   ignoring case), or a userId. It makes you the first admin of the admin portal. Empty plans fine; the portal then has no owner.

   `SITE_URL` becomes the app setting `SITE_URL` (Terraform variable `site_url`): the public origin of the dev site, used for the
   links in support notice emails and by the API's Origin check: a changing request (not GET or HEAD) whose `Origin`
   header differs from it answers 403, sign-in included. So it must be the host people actually use (with a custom domain
   and the default host both in use, the other host's changing requests fail). Empty plans fine; the notices then carry no
   link and the Origin check is off.

   The sign-in settings `AUTH_PROXY_HOPS` (default 1), `AUTH_SESSION_DAYS` (default 30) and `AUTH_MAX_SENDS_PER_HOUR`
   (default 1000) are not set by the `container-apps` stack; unset or invalid, the API uses those defaults.

   Use a state resource group other than `rg-famb-fbook-dev` (for example `rg-famb-tfstate-dev`): the `resource-group` stack creates and destroys `rg-famb-fbook-dev`.

## Everything else from GitHub Actions, in this order

1. **`tfstate-bootstrap`**: creates the state resource group, storage account and container (safe to re-run).
2. **`terraform-dev-all`** with **apply**. The first run on an empty environment must be apply: a plan fails from tier 2
   on, because the resource group does not exist yet. Leave the image tag empty the first time (it runs `placeholder`). The
   workflow applies the stacks in tier order and, after `key-vaults`, sets the two Key Vault secret values before the
   Container App stack runs. The run fails at `communication` (and skips tiers 4 and 5) until the custom role
   "ACS Email Sender" and its RBAC Administrator condition exist (setup step 3).
3. **`deploy-dev`** with **apply**: builds and pushes the image, applies `container-apps` with it, looks up the dev site
   and deploys it. Before the first run with the own sign-in, follow [Switching to own sign-in](#switching-to-own-sign-in) below.

Rollout note (admin portal and allowance): after the merge that adds the `accounts` and `settings` containers,
`terraform-databases` (or `terraform-dev-all`) must be applied before `deploy-dev`, so the new API finds its containers.
Set `ADMIN_OWNER` before running `deploy-dev` (setup step 5).

Rollout note (support messaging): the same order applies to the new `support` container; apply `terraform-databases` (or
`terraform-dev-all`) before `deploy-dev`. Optionally set the repository variable `SITE_URL` first (setup step 5).

Rollout note (book catalog and book engine): the same order applies to the new `catalog` and `books` Cosmos containers and
the new `books` blob container. Apply `terraform-storage` and `terraform-databases` (or `terraform-dev-all`) through the
GitHub workflow behind the `dev` environment. The books live in storage, not in the repo, so the catalog starts empty and
there is no seed.

New environment: move Hanukkah in once with `npm run book:import`. First run `npm run api:install` and `az login`. Your
account needs Storage Blob Data Contributor on the data account and the Cosmos DB Built-in Data Contributor role;
Terraform grants these only to the API. With the book's files in place (`book.json`, `public/`, `art/`), run
`STORE=azure STORAGE_BLOB_URL=<blob endpoint> COSMOS_ENDPOINT=<endpoint> npm run book:import -- --book hanukkah --publish --dry-run`,
and, if it looks right, the same command without `--dry-run`; add `--verify` to read it back. Use `--publish`: without it the
entry is a draft, the API answers 404 for it, and the `deploy-dev` check fails. `deploy-dev` then checks that the API serves
the Hanukkah book and its cover picture before it publishes the site; a failed check leaves the old site up (apply only; a
plan skips it). Details of the flags: `npm run book:import -- --help`.

Environment already live with an old `static` Hanukkah entry: first do the same `api:install`, `az login` and role setup as above, and put `STORE=azure STORAGE_BLOB_URL=<blob endpoint> COSMOS_ENDPOINT=<endpoint>` before every `book:import` command here, including the rollback. Then: (1) import with `--no-catalog` (files only); (2) run it again
with `--verify --no-catalog`; (3) run `deploy-dev` and check the site; (4) switch the entry with `npm run book:import --
--book hanukkah --catalog-only --backup <file>` (add `--publish` if the old entry was a draft). Roll back with
`npm run book:import -- --book hanukkah --restore-catalog <file>`, then redeploy the previous commit.

Rollout note (waiting list): the same order applies to the new `waitlist` container; apply `terraform-databases` (or
`terraform-dev-all`) before `deploy-dev`. Optionally set the repository variable `CONTACT_EMAIL` first (setup step 5); see
`docs/family-book/waitlist.md`.

Rollout note (own sign-in): the same order applies to the new `codes` and `sessions` containers; the full steps are in
[Switching to own sign-in](#switching-to-own-sign-in).

Single stacks can be planned or applied later with `terraform-<domain>`. `container-apps` builds the storage and Cosmos DB names instead of reading those accounts, so its plan succeeds even if `storage` and `databases` were never applied; apply them first, or the app starts without its data stores. Runs of one stack queue on a concurrency group: one
run executes, one is pending, and a third queued run cancels the pending one.

## Checks without Azure (tier 1)

```
terraform fmt -check -recursive modules resources
for d in resources/*/ modules/*/; do (cd "$d" && terraform init -backend=false -input=false && terraform validate); done
for m in naming storage_account cosmosdb_account log_analytics_workspace; do terraform -chdir="modules/$m" test; done
```

Use `TF_PLUGIN_CACHE_DIR` to share downloaded providers between the folders. The `.terraform/` folders are git-ignored.

## Switching to own sign-in

The site signs people in itself: the sign-in page `/sign-in.html` asks for an email address, the API emails a 6-digit code
(`POST /api/auth/start`, sent through Azure Communication Services as in the next section), takes it back
(`POST /api/auth/verify`) and sets the session cookie `__Host-fb_session`. Accounts stay in the Cosmos container
`accounts`; login codes, rate-limit windows and sessions live in the containers `codes` and `sessions`. The Static Web App has
no sign-in provider, no role-guarded route and no 401 override any more (`infra/swa-dev/staticwebapp.config.json`), and
`deploy-dev` no longer reads or sets the FAMILYID secrets. The routes are in
[docs/family-book/ux-api.md](../docs/family-book/ux-api.md) ("Sign-in"). Dev runs it since 2026-12-11. To switch another
environment, use this order:

1. **Before you switch, check the old accounts.** A person who signed in before is found by the email stored on their
   account (ignoring case) and keeps their userId, so they keep their books. Open the admin portal's people list, which
   shows each account's stored email: an account that shows a name instead of an email address would sign in as a new,
   empty account; the owner can link an email to such an account (step 7).
2. **Apply `resources/databases` first** (`terraform-databases` or `terraform-dev-all`, with **apply**), so the containers
   `codes` and `sessions` exist. Without them `POST /api/auth/start` answers 500.
3. **Set the API's settings.** `SITE_URL` (repository variable, setup step 5) must be the host people use, or their
   sign-ins answer 403. `AUTH_PROXY_HOPS`, `AUTH_SESSION_DAYS` and `AUTH_MAX_SENDS_PER_HOUR` keep their defaults (1, 30 and
   1000) while unset; the `container-apps` stack does not set them, so changing one means adding it to that stack. Sign-in
   emails need the same email settings as the support notices (`EMAIL_MODE`, `EMAIL_SENDER`, `ACS_ENDPOINT`; the next
   section); without a sender `POST /api/auth/start` answers 503.
4. **Deploy:** run `deploy-dev` with **apply**.
5. **Check on dev:**
   - Sign in on the dev site with your email: the code arrives from `noreply@moedim.dev`, and after the code the page
     returns where you came from, the account menu in the site header shows your email and your books are there. This shows that the Static
     Web App's linked backend passes the `__Host-fb_session` cookie to the API and its `Set-Cookie` back to the browser.
   - Check that `AUTH_PROXY_HOPS` matches the real forwarding chain: it is the number of `x-forwarded-for` entries to the
     right of the visitor's own address when a request reaches the API through the Static Web App and the Container Apps
     ingress. The per-IP limits (20 codes and 30 code tries per IP per hour) count the address it picks; the per-email
     limits do not depend on it.
6. **Check the direct route.** The Container App's ingress is external (`external_enabled = true` in `modules/container_app`),
   but the static web app link puts platform auth on it, so a direct call
   should not reach the sign-in routes: `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' <container_app_url output>/api/auth/start`
   should be refused by platform auth (a redirect or 401), not answered by the API (400). If the API answers, a direct caller
   can write its own `x-forwarded-for` and dodge the per-IP limits (the per-email limits, one code per 30 seconds and 5 per
   hour, and the global cap `AUTH_MAX_SENDS_PER_HOUR` still apply); then limit the Container App's ingress to the Static Web App.
7. **After this change is merged, remove the Entra leftovers outside the repo.** The repo no longer has the
   `/api/auth/otp-send` route, its `OTP_*` settings and variables, or the FAMILYID entries in
   `scripts/repo/variable-scopes.json`. What is left for the owner:
   - Done on 2026-12-13: the GitHub secrets `FAMILYID_*` (environments `dev` and `dev-plan`) and the Static Web App settings
     `FAMILYID_CLIENT_ID` and `FAMILYID_CLIENT_SECRET` are deleted, and the `OTP_*` repository variables are gone.
     `az containerapp auth show -n <app> -g <rg>` shows no `excludedPaths`, so there is no auth exclusion to clear.
   - The External ID tenant: the site's sign-in app registration is deleted (there was no OnOtpSend extension and no app
     registration for it), and the deletion of the whole tenant was requested on 2026-12-13. Azure can take long over it: it is
     done when `az resource list --resource-type Microsoft.AzureActiveDirectory/ciamDirectories` no longer lists the tenant.
   - `ADMIN_OWNER` may be a userId. Before linking the owner's own email to an old account, set `ADMIN_OWNER` to that
     account's userId and run `deploy-dev` with **apply**; otherwise the next sign-in opens an account that is not the owner.
   - An old account that has no email address (made by the Entra sign-in, its stored email is empty or a name): open the
     person on the admin page as the owner and use "Link a sign-in email". That person's next code sign-in with that address
     finds the old account and its books. The form shows only to the owner and only for an account without an address; it
     refuses an address that another account with books already uses. A linked address cannot be changed through the API; a
     wrong link is corrected in the `accounts` container.

## Sign-in emails from noreply@moedim.dev (manual)

The API sends the sign-in codes (and the support notices) through Azure Communication Services, from the `noreply` sender
of the `communication` stack, with the settings `EMAIL_MODE`, `EMAIL_SENDER` and `ACS_ENDPOINT`.

1. Do setup step 3 (custom role and RBAC condition), then run `terraform-dev-all` (or `terraform-communication`) with **apply**.

## Custom domain (dev site)

The dev site can also answer on a custom domain. Its DNS zone is outside this workload, so the record is set by hand
once: a CNAME for the custom host name → the `static_web_app_host` output (if the zone has a wildcard record, the explicit
record overrides it for this name only). The binding is the `custom_domains` variable, which is not committed: CI passes it
from the GitHub variable `TF_STATIC_WEB_APPS_CUSTOM_DOMAINS` (a JSON list, empty = none; Azure issues and renews the
certificate); the CNAME must exist before that stack is applied. `SITE_URL` must then name the host people use: the API's
Origin check answers 403 to changing requests, sign-in included, from any other host.

## Scale rules and long activities

The Container App has one KEDA `azure-queue` rule per Durable task hub queue (`familybook-workitems`,
`familybook-control-00` to `-03`; output `durable_queues`), authenticated with the managed identity (no storage keys), and an
HTTP rule. A replica wakes when work is queued and stays while a queue holds messages, up to `max_parallel_orders` replicas.

- KEDA's default `queueLengthStrategy` counts invisible (in-flight) messages too, so a running activity usually keeps its
  queue non-empty and the replica stays.
- **Risk:** while one activity runs for minutes the queues can be empty, and Container Apps may scale the replica in
  mid-activity (KEDA looks at queue length, not at running work). The run then restarts that activity, and the spend of the
  lost attempt is wasted.
- **Alternative:** set `min_replicas = 1`, which keeps one replica always on (a 2 vCPU / 4 GiB replica running all month
  costs roughly 100 USD at consumption rates; check the Azure pricing page) and removes the scale-in risk for the first
  replica.

## Post-apply checks

1. `curl -s -o /dev/null -w '%{http_code}' https://<static web app host>/api/orders` signed out prints 401, and the body is
   JSON (`curl -s -i ... | head`), not an HTML redirect to a login page.
2. A forged principal straight to the Container App must be refused (the API never reads `x-ms-client-principal`; it
   reads only the session cookie):
   `curl -s -o /dev/null -w '%{http_code}' -H "x-ms-client-principal: $(echo -n '{"userId":"x","identityProvider":"familyid","userRoles":["authenticated"]}' | base64 -w0)" <container_app_url output>/api/orders`
   prints 401 or 403.
3. The API listens on port 8080: the image runs as the non-root user `app`, which cannot bind port 80, so `api/Dockerfile`
   sets `ASPNETCORE_URLS=http://+:8080` and the Container App ingress targets 8080 (port 80 only for the `placeholder`
   image). `az containerapp revision list -n <app> -g <rg> -o table` shows the newest revision `Running` with 100% traffic;
   `ActivationFailed` with "SocketException (13): Permission denied" in the console log means the image and the port
   disagree.
   A 500 on every `/api` call with "Webhooks are not configured ... `WEBSITE_HOSTNAME`" in the console log means the image
   lacks `WEBSITE_HOSTNAME` (set in `api/Dockerfile`; Container Apps does not set it).
4. Sign in on the dev site, create an order, and check the `orders` container in Cosmos DB and the `costs` entries.
   Signed in as the `ADMIN_OWNER` identity, open `/admin.html`: the admin portal loads (a non-admin sees that it is only for admins).
   The extensionless `/admin` serves the same admin page on the Static Web App. Open a book with `/?order=<id>`: signed out,
   the reader shows a sign-in link, and after sign-in it returns to `/?order=<id>`.

Checks for the own sign-in are in [Switching to own sign-in](#switching-to-own-sign-in), step 5.

## Cost note

Cosmos DB serverless, Storage, ACR Basic, Key Vault and Log Analytics cost cents to a few dollars a month idle. The SWA
Standard plan is about 9 USD a month. The Container App is free at zero replicas, then billed per vCPU-second and GiB-second
while running. Every picture and page call to Foundry is paid per order (`family_order_cap`, default 20 USD, per order), and
each person has an allowance across all their books (`user_cap_usd`, default 20 USD, app setting `USER_CAP_USD`). Caps set in
the admin portal (stored in the database) override both values. A
budget with an email alert at 80 percent (`budget_amount`, default 50 USD) is created on the resource group. The Log Analytics
workspace takes in at most 0.15 GB a day (`daily_quota_gb`; about 4.7 GB a month, inside the 5 GB monthly allowance that the
whole billing account shares). Past the allowance, ingestion costs about 2.76 USD per GB. The Cosmos 7-day backup costs 0 USD (that
is the backup storage price); a restore costs about 0.15 USD per GB. Prices as of 2026-12-13. Destroying is refused for the storage
and Cosmos DB accounts (see Teardown), so a full destroy does not remove them; the Key Vault also stays for its retention period (purge protection).

## Teardown

Run `terraform-<domain>` with **destroy** (tick the `confirm_destroy` box) one stack at a time, in reverse tier
order: `static-web-apps`, `container-apps`, `communication`, `databases`, `storage`, `container-registry`, `key-vaults`, `observability`,
`identity`, `budgets`, `resource-group`. `communication` removes only the sender username and the role assignment; the existing service, domain and other senders stay. The state storage account is not touched. The destroy button is gated by the `dev`
environment's reviewers. If the `resource-group` destroy stops because the group still holds resources Azure created on its own (the Application Insights "Failure Anomalies" alert rule and its "Application Insights Smart Detection" action group), delete only those Application Insights leftovers in the portal and run it again. Never delete the storage or Cosmos DB accounts.

The `storage` and `databases` stacks refuse a destroy: the accounts, containers, database and Cosmos containers carry `prevent_destroy`, so the plan fails. Remove it only in a reviewed change. Until then `resource-group` cannot be destroyed either, because it still holds those accounts.

## Backups and restore

Applied on 2026-12-13. Nothing deleted or changed before that day can be restored.

What is protected, and for how long:

- Data storage account (`storage_data`): deleted blobs and deleted containers can be undeleted for 7 days. Photos deleted by the 30-day rule stay recoverable 7 more days. The Durable account has no soft delete.
- Cosmos DB: continuous backup, 7 days of point-in-time restore. Restores cost about 0.15 USD per GB.
- Storage and Cosmos DB accounts, blob containers, the Cosmos database and its containers: `prevent_destroy` refuses a destroy at plan.

How to restore:

- **Blob or container:** undelete it in the portal or with `az storage blob undelete` / `az storage container restore --deleted-version <version>` (get the version from `az storage container list --include-deleted true`). Add `--auth-mode login` to every command: account keys are off, so your sign-in needs the role Storage Blob Data Contributor. An overwritten blob comes back as a snapshot; copy that snapshot over the current blob. A photo that is undeleted after the 30-day rule is deleted again, unless it is copied or rewritten.
- **Cosmos DB, deleted database or container:** restore it into the same account (preferred), by point in time: `az cosmosdb sql database restore` or `az cosmosdb sql container restore` (restore a deleted database first).
- **Cosmos DB, changed or deleted items, or a deleted account:** restore into a NEW account with `az cosmosdb restore`. Then point the app at it (the account name, the endpoint, the data role and Terraform), or copy the data back. Pass `--disable-ttl True`, so expired items are not removed during the restore.

Limits: blob soft delete does not cover a deleted storage account, and every copy stays in one region.

When you change these stacks later:

- Use the per-stack plan first. `terraform-dev-all` with apply also applies these stacks.
- Read the plan. Expect in-place updates only. Stop on any replace.
- The Cosmos account cannot go back to periodic backup.
