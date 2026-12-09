# Secrets and variables (names and scopes only)

Human view of `scripts/repo/variable-scopes.json`, which the workflow checker (`scripts/repo/check-workflows.mjs`) and the cutover script read. This page never holds a value.

Scope rules:

- Every GitHub **variable** is repository-scoped.
- **Deploy secrets** are scoped to the environments `dev` and `dev-plan` (set each in both) and are read only by jobs that declare `environment:`. In the reusable `tf-deploy-base.yaml` the environment job reads them directly; callers pass no secret (no `secrets: inherit`).
- `AZURE_STATIC_WEB_APPS_API_TOKEN` stays repository-scoped: the foundation-site deploy job has no environment (deployment token, not OIDC).
- Fork and Dependabot pull requests get no secret and no deploy variable; they run the offline checks only.

## Environment-specific Terraform values (not committed)

These reach Terraform as `TF_VAR_<terraform variable>` from the repository variable `TF_<STACK>_<NAME>`, mapped in the plan step of `tf-deploy-base.yaml`. A required one left empty fails `terraform plan` with a message naming the variable. For a local run, export the same `TF_VAR_*` variable.

| Name | Kind | Scope | Stack / Terraform variable | Holds | Required |
|---|---|---|---|---|---|
| `TF_COMMUNICATION_ACS_RESOURCE_GROUP` | variable | repo | `communication` / `acs_resource_group` | Resource group of the reused Communication Service and Email Service; empty fails plan | required |
| `TF_COMMUNICATION_ACS_NAME` | variable | repo | `communication` / `acs_name` | Name of the reused Communication Service; empty fails plan | required |
| `TF_COMMUNICATION_ACS_HOST` | variable | repo | `communication` / `acs_host` | Data-plane host name of the Communication Service; empty fails plan | required |
| `TF_COMMUNICATION_EMAIL_SERVICE_NAME` | variable | repo | `communication` / `email_service_name` | Name of the reused Email Communication Service; empty fails plan | required |
| `TF_CONTAINER_APPS_ACS_ENDPOINT` | variable | repo | `container-apps` / `acs_endpoint` | Communication Service endpoint (https:// plus the host above); empty fails plan | required |
| `TF_STATIC_WEB_APPS_CUSTOM_DOMAINS` | variable | repo | `static-web-apps` / `custom_domains` | JSON list of custom host names for the dev site, e.g. ["site.example.org"]; unset = [] | optional |

## All other secrets and variables

| Name | Kind | Scope | Consumers | Holds | Required |
|---|---|---|---|---|---|
| `AZURE_CLIENT_ID` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml`, `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml` | Application (client) id of the Entra app used for Azure OIDC login | required |
| `AZURE_TENANT_ID` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml`, `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml` | Entra tenant id used for Azure OIDC login | required |
| `AZURE_SUBSCRIPTION_ID` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml`, `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml` | Azure subscription id the stacks deploy into | required |
| `FOUNDRY_API_KEY` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml`, `terraform-dev-all.yaml` | API key of the Claude (Foundry) resource; written to Key Vault by the key-vault-secrets steps | optional |
| `AZURE_IMAGE_API_KEY` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml`, `terraform-dev-all.yaml` | API key of the image deployment; written to Key Vault by the key-vault-secrets steps | optional |
| `FAMILYID_CLIENT_ID` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml` | Client id of the sign-in app registration (dev site) | required |
| `FAMILYID_CLIENT_SECRET` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml` | Client secret of the sign-in app registration (dev site) | required |
| `FAMILYID_OPENID_CONFIG_URL` | secret | `dev`, `dev-plan` environment | `deploy-dev.yml` | OpenID configuration URL of the sign-in tenant | required |
| `AZURE_STATIC_WEB_APPS_API_TOKEN` | secret | repo | `azure-static-web-apps.yml` | Deployment token of the foundation Static Web App (no OIDC, no environment) | required |
| `TFSTATE_RESOURCE_GROUP` | variable | repo | `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml` | Resource group of the Terraform state storage | required |
| `TFSTATE_STORAGE_ACCOUNT` | variable | repo | `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml`, `deploy-dev.yml`, `terraform-dev-all.yaml` and every `terraform-<stack>.yaml` caller | Storage account of the Terraform state; empty makes stack runs offline | required |
| `TFSTATE_CONTAINER` | variable | repo | `tf-deploy-base.yaml`, `tfstate-bootstrap.yaml` | Blob container of the state (default tfstate) | optional |
| `AZURE_LOCATION` | variable | repo | `tfstate-bootstrap.yaml` | Azure region for the state storage (default eastus2) | optional |
| `BUDGET_ALERT_EMAIL` | variable | repo | `terraform-budgets.yaml`, `terraform-dev-all.yaml` | Address that receives the budget alert mail | required |
| `FOUNDRY_RESOURCE` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Foundry resource name for Claude; Terraform variable foundry_resource of container-apps; empty fails plan | required |
| `IMAGE_ENDPOINT` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Image deployment endpoint; Terraform variable image_endpoint of container-apps; empty fails plan | required |
| `ACR_NAME` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Container registry name (default: found in the resource group) | optional |
| `OTP_TENANT_ID` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Entra tenant id of the sign-in callout (empty = the sign-in email endpoint answers 503) | optional |
| `OTP_EXTENSION_APP_ID` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Application id of the Entra custom extension app (empty = 503) | optional |
| `ADMIN_OWNER` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Sign-in email or id of the first admin (empty = no owner) | optional |
| `SITE_URL` | variable | repo | `deploy-dev.yml`, `terraform-container-apps.yaml`, `terraform-dev-all.yaml` | Public origin of the dev site, for links in support emails (empty = no link) | optional |

`GITHUB_TOKEN` is provided by GitHub and is not listed in `variable-scopes.json`.
