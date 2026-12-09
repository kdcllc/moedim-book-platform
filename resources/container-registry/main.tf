# Tier 3. The container registry and the roles on it.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "container_registry" {
  source = "../../modules/container_registry"

  organization_name   = var.organization_name
  name                = module.naming.container_registry
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  tags                = var.tags
}

module "acr_pull" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.container_registry.id
  role_definition_name = "AcrPull"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}

# The deploying principal pushes the image.
module "acr_push" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.container_registry.id
  role_definition_name = "AcrPush"
  principal_id         = data.azurerm_client_config.current.object_id
}
