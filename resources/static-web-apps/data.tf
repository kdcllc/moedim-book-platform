# Cross-stack reads are data blocks only. Names come from modules/naming (one formula for every stack).
data "azurerm_client_config" "current" {}

# single layout: the workload's one resource group, owned by the resource-group stack (tier 1).
data "azurerm_resource_group" "this" {
  name = module.naming.resource_group
}

# Tier 4 - container-apps stack
data "azurerm_container_app" "api" {
  name                = module.naming.container_app
  resource_group_name = data.azurerm_resource_group.this.name
}
