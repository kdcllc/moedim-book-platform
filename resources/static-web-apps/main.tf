# Tier 5 (added catalog row, rg_segment swa). The dev Static Web App and its linked backend (the API Container App).
# The site's sign-in settings and deployment token are handled by CI and never pass through Terraform.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "static_web_app" {
  source = "../../modules/static_web_app"

  organization_name = var.organization_name
  name              = module.naming.static_web_app
  location          = var.location
  resource_group_id = data.azurerm_resource_group.this.id
  custom_domains    = var.custom_domains
  tags              = var.tags
}

module "static_web_app_linked_backend" {
  source = "../../modules/static_web_app_linked_backend"

  organization_name   = var.organization_name
  static_web_app_id   = module.static_web_app.id
  backend_resource_id = data.azurerm_container_app.api.id
  region              = var.location
}
