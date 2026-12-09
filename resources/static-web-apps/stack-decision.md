---
domain: static-web-apps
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
working_directory: resources/static-web-apps
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.static-web-apps.dev
module_sources:
  - ../../modules/naming
  - ../../modules/static_web_app
  - ../../modules/static_web_app_linked_backend
upstream_domains:
  - resource-group
  - container-apps
---
# Stack decision record: static-web-apps (tier 5)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `static-web-apps`, tier 5, `rg_segment` `swa` (unused in the `single` layout). **Deviation:** a new row instead of `app-services`, because the stack must read the tier-4 Container App (an `app-services` tier-4 row could not).
- The site is an `azapi_resource` `Microsoft.Web/staticSites`: `azurerm_static_web_app` reads the app settings back on every refresh, which would put the sign-in secret in the state; the azapi GET returns no app settings and no deployment token. CI sets the sign-in values and reads the deployment token; they never pass through Terraform.
- The linked backend (`Microsoft.Web/staticSites/linkedBackends`, azapi) points at the Container App; no azurerm resource links a Container App.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
- **Auth exclusion for the sign-in email callout:** an `azapi_update_resource` patches the Container App's existing auth config (`Microsoft.App/containerApps/authConfigs`, name `current`, created by the linked backend) with `globalValidation.excludedPaths = ["/api/auth/otp-send"]` and nothing else (`unauthenticatedClientAction` and the `azureStaticWebApps` provider are untouched). Why: Entra must call the Container App FQDN with its own bearer token, and SWA proxying replaces `Authorization`, so that one path skips platform auth and the API's token check protects it. Risk: re-linking the backend may reset the auth config; `replace_triggers_external_values` on the link id re-applies the exclusion on the next apply. The auth config name was confirmed read-only on 2026-12-02: `az rest GET <container app id>/authConfigs?api-version=2024-03-01` returns `current`, and `az containerapp auth show` shows `platform.enabled: true`, provider `azureStaticWebApps`, `unauthenticatedClientAction: RedirectToLoginPage`, `excludedPaths` null (its output has no `name` field). azapi_update_resource reads the existing config and merges this body into it, so the other fields are kept; destroying the resource leaves the exclusion in place.
