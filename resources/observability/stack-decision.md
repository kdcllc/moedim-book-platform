---
domain: observability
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
working_directory: resources/observability
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.observability.dev
module_sources:
  - ../../modules/naming
  - ../../modules/log_analytics_workspace
  - ../../modules/application_insights
upstream_domains:
  - resource-group
---
# Stack decision record: observability (tier 2)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `observability` (pack row, tier 2). Log Analytics workspace and workspace-based Application Insights.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
- **Daily cap:** the workspace takes in at most 0.15 GB a day (`daily_quota_gb = 0.15` in `envs/dev.tfvars`; the module default -1 means no cap). Reason: the best cost possible; 0.15 GB a day is about 4.7 GB a month, inside the usual 5 GB free allowance. Cost: ingestion beyond the free allowance is about 2.76 USD per GB, and the cap keeps it from growing. When the cap is reached, ingestion stops until the next day, so logs and telemetry after that point are lost.
