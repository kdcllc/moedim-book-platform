---
domain: budgets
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
working_directory: resources/budgets
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.budgets.dev
module_sources:
  - ../../modules/naming
  - ../../modules/consumption_budget
upstream_domains:
  - resource-group
---
# Stack decision record: budgets (tier 2)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `budgets`, tier 2, `rg_segment` `cost` (unused in the `single` layout). **Deviation:** the pack has no cost row, so this row is added.
- `owner_email` has no default and no committed value (sensitive); CI passes it with `-var`.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
