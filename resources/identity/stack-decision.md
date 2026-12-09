---
domain: identity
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
working_directory: resources/identity
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.identity.dev
module_sources:
  - ../../modules/naming
  - ../../modules/user_assigned_identity
upstream_domains:
  - resource-group
---
# Stack decision record: identity (tier 2)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `identity` (pack row, tier 2). Owns only the API's managed identity.
- **Deviation:** the pack catalog lists role assignments under `identity`, but every role of this workload has a tier-3 resource as its scope and a stack may not read a higher tier. Role assignments therefore live in the stack that owns their **scope** (`key-vaults`, `container-registry`, `storage`, `databases`).
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
