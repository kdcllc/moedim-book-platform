---
domain: key-vaults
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
working_directory: resources/key-vaults
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.key-vaults.dev
module_sources:
  - ../../modules/naming
  - ../../modules/key_vault
  - ../../modules/role_assignment
upstream_domains:
  - resource-group
  - identity
---
# Stack decision record: key-vaults (tier 3)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `key-vaults` (pack row, tier 3). The vault is RBAC-only with purge protection. Secret values are set by CI, never in Terraform.
- Roles here: `Key Vault Secrets User` for the API identity, `Key Vault Secrets Officer` for the deploying principal (`data.azurerm_client_config.current.object_id`), so CI can set the Foundry and image key values. **Deviation:** role assignments live in the stack that owns their scope (see the `identity` record).
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
The `key_vault` module repeats the Key Vault feature `purge_soft_delete_on_destroy = false` in its own provider block.
