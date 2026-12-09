# Tier 3. The Key Vault (secret values are set by CI, never in Terraform) and the roles on it.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "key_vault" {
  source = "../../modules/key_vault"

  organization_name   = var.organization_name
  name                = module.naming.key_vault
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  tenant_id           = data.azurerm_client_config.current.tenant_id
  tags                = var.tags
}

module "kv_secrets_user" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.key_vault.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}

# The deploying principal sets the Foundry and image key values (CI step after this stack).
module "kv_secrets_officer" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.key_vault.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}
