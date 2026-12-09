# The one naming formula of the workload, shared by every stack and module call.
#
# Pattern: {type}-{organization_name}-{resource}-{environment}
# Departures, both forced by Azure rules (recorded in resources/README.md):
#   - globally unique names (Key Vault, Cosmos DB, storage, registry) add a stable 6-hex suffix `<sfx>`;
#   - storage account and registry names allow no hyphens, so the same segments are joined without them.
locals {
  base   = "${var.organization_name}-${var.resource}-${var.environment}"
  joined = "${var.organization_name}${var.resource}${var.environment}"
  sfx    = substr(sha1("${var.subscription_id}-${local.base}"), 0, 6)

  names = {
    resource_group          = "rg-${local.base}"
    budget                  = "budget-${local.base}"
    identity                = "id-${local.base}"
    log_analytics_workspace = "log-${local.base}"
    application_insights    = "appi-${local.base}"
    key_vault               = "kv-${local.base}-${local.sfx}"
    container_registry      = "acr${local.joined}${local.sfx}"
    storage_data            = "st${local.joined}${local.sfx}"
    # `std` = Durable: two accounts of one type in one workload need two names.
    storage_durable           = "std${local.joined}${local.sfx}"
    cosmos                    = "cosmos-${local.base}-${local.sfx}"
    container_app_environment = "cae-${local.base}"
    container_app             = "ca-${local.base}"
    static_web_app            = "swa-${local.base}"
    cosmos_database           = "familybook"
  }
}
