# Tier 2. Log Analytics workspace and the workspace-based Application Insights.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "log_analytics_workspace" {
  source = "../../modules/log_analytics_workspace"

  organization_name   = var.organization_name
  name                = module.naming.log_analytics_workspace
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  daily_quota_gb      = var.daily_quota_gb
  tags                = var.tags
}

module "application_insights" {
  source = "../../modules/application_insights"

  organization_name   = var.organization_name
  name                = module.naming.application_insights
  location            = var.location
  resource_group_name = data.azurerm_resource_group.this.name
  workspace_id        = module.log_analytics_workspace.id
  tags                = var.tags
}
