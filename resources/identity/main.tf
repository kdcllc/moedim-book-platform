# Tier 2. The user-assigned managed identity of the API. Role assignments for it live in the stack that owns
# their scope (key-vaults, container-registry, storage, databases), because a stack may not read a higher tier.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "user_assigned_identity" {
  source = "../../modules/user_assigned_identity"

  organization_name   = var.organization_name
  name                = module.naming.identity
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  tags                = var.tags
}
