# Tier 1. Owns the workload's one resource group (single layout); every other stack reads it with a data block.
# The client config is read here (not in data.tf) only to feed the naming module; it is not another stack's resource.
data "azurerm_client_config" "current" {}

module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "resource_group" {
  source = "../../modules/resource_group"

  organization_name = var.organization_name
  name              = module.naming.resource_group
  location          = var.location
  tags              = var.tags
}
