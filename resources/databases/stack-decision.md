---
domain: databases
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
working_directory: resources/databases
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.databases.dev
module_sources:
  - ../../modules/naming
  - ../../modules/cosmosdb_account
  - ../../modules/cosmosdb_sql_role_assignment
upstream_domains:
  - resource-group
  - identity
---
# Stack decision record: databases (tier 3)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `databases` (pack row, tier 3). Cosmos DB serverless, local (key) authentication OFF, database `familybook` with containers `orders`, `costs`, `audit`, `accounts` (partition key `/id`), `settings` (partition key `/id`) and `support` (partition key `/id`).
- The Cosmos DB built-in data role of the API identity is assigned here. **Deviation:** role assignments live in the stack that owns their scope.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
