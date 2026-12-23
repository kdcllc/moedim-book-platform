# Tier 3. The data account (photos, work files, orders, PDFs, published books) and the Durable account (Functions host and task
# hub), and the roles of the API identity on them.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "storage_data" {
  source = "../../modules/storage_account"

  organization_name   = var.organization_name
  name                = module.naming.storage_data
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  containers          = ["photos", "work", "orders", "pdf", "books"]
  soft_delete_days    = 7
  tags                = var.tags

  # Photos of the family are kept only for the run: delete them 30 days after the last change. Blob soft delete
  # (7 days) keeps what the rule deletes recoverable for 7 more days.
  delete_rules = [{
    name              = "delete-photos-after-30-days"
    prefix_match      = ["photos/"]
    delete_after_days = 30
  }]
}

module "storage_durable" {
  source = "../../modules/storage_account"

  organization_name   = var.organization_name
  name                = module.naming.storage_durable
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  tags                = var.tags

  # No soft_delete_days here: this account holds Functions host and workflow state that is constantly overwritten,
  # so soft-deleted copies would only pile up.
}

module "data_blob" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.storage_data.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}

module "durable_blob" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.storage_durable.id
  role_definition_name = "Storage Blob Data Owner"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}

module "durable_queue" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.storage_durable.id
  role_definition_name = "Storage Queue Data Contributor"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}

module "durable_table" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = module.storage_durable.id
  role_definition_name = "Storage Table Data Contributor"
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}
