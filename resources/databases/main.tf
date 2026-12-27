# Tier 3. Cosmos DB (serverless, Entra ID only) and the data role of the API identity.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "cosmosdb_account" {
  source = "../../modules/cosmosdb_account"

  organization_name   = var.organization_name
  name                = module.naming.cosmos
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  database_name       = module.naming.cosmos_database
  tags                = var.tags

  containers = {
    orders   = { partition_key_path = "/id" }
    costs    = { partition_key_path = "/orderId" }
    audit    = { partition_key_path = "/action" }
    accounts = { partition_key_path = "/id" }
    settings = { partition_key_path = "/id" }
    support  = { partition_key_path = "/id" }
    catalog  = { partition_key_path = "/id" }
    books    = { partition_key_path = "/id" }
    waitlist = { partition_key_path = "/id" }
    codes    = { partition_key_path = "/id", default_ttl = -1 }
    sessions = { partition_key_path = "/id", default_ttl = -1 }
  }
}

# Built-in "Cosmos DB Built-in Data Contributor" data-plane role (fixed id, defined on every account).
module "cosmos_data_contributor" {
  source = "../../modules/cosmosdb_sql_role_assignment"

  organization_name   = var.organization_name
  resource_group_name = data.azurerm_resource_group.this.name
  account_name        = module.cosmosdb_account.name
  account_id          = module.cosmosdb_account.id
  role_definition_id  = "${module.cosmosdb_account.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002"
  principal_id        = data.azurerm_user_assigned_identity.api.principal_id
}
