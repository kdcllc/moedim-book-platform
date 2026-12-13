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

# The Entra sign-in email callout is gone (the site signs people in itself), so no caller reaches the Container App
# directly any more. Earlier applies set an excludedPaths entry on the Container App's auth config; this resource now
# clears it. Destroying the resource would leave that exclusion in Azure, and an excluded path prefix lets direct
# callers skip platform auth, so it stays with an empty list. The auth config is created by the link above ("current"),
# so it is patched, not owned; the link id is a replace trigger because recreating the link resets the auth config.
# This resource can be deleted after it has been applied once.
resource "azapi_update_resource" "container_app_auth_exclusion" {
  type      = "Microsoft.App/containerApps/authConfigs@2024-03-01"
  name      = "current"
  parent_id = data.azurerm_container_app.api.id

  body = {
    properties = {
      globalValidation = {
        excludedPaths = []
      }
    }
  }

  replace_triggers_external_values = {
    link = module.static_web_app_linked_backend.id
  }
}
