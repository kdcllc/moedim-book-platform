---
domain: storage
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
working_directory: resources/storage
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.storage.dev
module_sources:
  - ../../modules/naming
  - ../../modules/storage_account
  - ../../modules/role_assignment
upstream_domains:
  - resource-group
  - identity
---
# Stack decision record: storage (tier 3)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `storage` (pack row, tier 3). Data account (containers `photos`, `work`, `orders`, `pdf`; 30-day delete policy on `photos/`) and the Durable account, both with shared keys off.
- The four storage roles of the API identity are assigned here. **Deviation:** role assignments live in the stack that owns their scope.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
The `storage_account` module repeats `storage_use_azuread = true` in its own provider block.
- **Data protection:** `storage_data` has 7-day soft delete for blobs and containers (`soft_delete_days = 7`). Reason: the live account holds family photos and orders, and a mistaken delete must be recoverable. Cost: deleted data is billed as normal Hot LRS storage while it waits (about 0.0184 USD per GB a month). `storage_durable` has none: it holds Functions host and workflow state that is constantly overwritten, so soft-deleted copies would only pile up. Both accounts and all containers carry `prevent_destroy` (module `storage_account`), so a destroy fails at plan until it is removed in a reviewed change.
