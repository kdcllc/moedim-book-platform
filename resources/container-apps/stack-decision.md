---
domain: container-apps
resource: fbook
environments:
  - dev
region: ""
location: eastus2
subscription_id: "00000000-0000-0000-0000-000000000000"
region_in_path: false
region_in_name: false
region_in_key: false
resource_group_layout: single
resource_group_name: rg-famb-fbook-dev
working_directory: resources/container-apps
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.container-apps.dev
module_sources:
  - ../../modules/naming
  - ../../modules/container_app_environment
  - ../../modules/container_app
upstream_domains:
  - resource-group
  - identity
  - observability
  - key-vaults
  - container-registry
---
# Stack decision record: container-apps (tier 4)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `container-apps` (pack row, tier 4). Environment plus the API Container App.
- **Resource choice:** `azurerm_container_app` (module `container_app`). Re-checked on azurerm 5.x: `custom_scale_rule.identity_id` gives the KEDA azure-queue rules a managed identity, secrets take `key_vault_secret_id` + `identity`, `registry` takes `identity`, and ingress and env are covered. The whole task-05 body is therefore expressed in azurerm and the azapi Container App of the first design is dropped.
- `image_tag` has no default: the literal `placeholder` runs `mcr.microsoft.com/k8se/quickstart:latest` (target port 80); any other value runs `<registry login server>/famb-api:<image_tag>`.
- `foundry_resource` and `image_endpoint` have no default and no committed value; CI passes them with `-var`.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
The task-05 `depends_on` on the role assignments is replaced by tier order: the roles are applied by the tier-2/3 stacks first.
- Account endpoints (`STORAGE_BLOB_URL`, `COSMOS_ENDPOINT`) and the Durable account name are built from `modules/naming` names, not read from the storage and Cosmos accounts, so no account key or connection string reaches this stack's state; `COSMOS_DATABASE` comes from the same naming output as the `databases` stack. The `storage` and `databases` stacks are therefore not listed as upstream (no data block), but still apply before this one by tier order.
- **Sign-in email settings:** the Container App env adds `EMAIL_MODE=acs`, `ACS_ENDPOINT`, `EMAIL_SENDER`, `OTP_TENANT_ID` and `OTP_EXTENSION_APP_ID` (variables `acs_endpoint`, `email_sender`, `otp_tenant_id`, `otp_extension_app_id`). acs_endpoint has no default (CI passes it from TF_CONTAINER_APPS_ACS_ENDPOINT) and email_sender has a public default (the `communication` stack, tier 3, outputs the same values); the two OTP ids default to empty and CI passes them from repository variables. While either is empty the API answers 503 on the sign-in callout by design, and the stack still plans. No secret is involved (the API uses its managed identity).
- **Admin portal and allowance settings:** the Container App env adds `OWNER_EMAIL` (variable `admin_owner`, sensitive, default empty; CI passes it from the repository variable `ADMIN_OWNER`; empty means the admin portal has no owner) and `USER_CAP_USD` (variable `user_cap_usd`, default 20, must be above 0 and at most 500). Both plan fine with the defaults.
- **Support notice links:** the Container App env adds `SITE_URL` (variable `site_url`, default empty; CI passes it from the repository variable `SITE_URL`; empty means support notices carry no link).
