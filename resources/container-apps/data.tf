# Cross-stack reads are data blocks only. Names come from modules/naming (one formula for every stack).
data "azurerm_client_config" "current" {}

# single layout: the workload's one resource group, owned by the resource-group stack (tier 1).
data "azurerm_resource_group" "this" {
  name = module.naming.resource_group
}

# Tier 2 - identity stack
data "azurerm_user_assigned_identity" "api" {
  name                = module.naming.identity
  resource_group_name = data.azurerm_resource_group.this.name
}

# Tier 2 - observability stack
data "azurerm_log_analytics_workspace" "this" {
  name                = module.naming.log_analytics_workspace
  resource_group_name = data.azurerm_resource_group.this.name
}

data "azurerm_application_insights" "this" {
  name                = module.naming.application_insights
  resource_group_name = data.azurerm_resource_group.this.name
}

# Tier 3 - key-vaults stack
data "azurerm_key_vault" "this" {
  name                = module.naming.key_vault
  resource_group_name = data.azurerm_resource_group.this.name
}

# Tier 3 - container-registry stack
data "azurerm_container_registry" "this" {
  name                = module.naming.container_registry
  resource_group_name = data.azurerm_resource_group.this.name
}
