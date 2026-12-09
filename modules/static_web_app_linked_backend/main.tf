# azapi: azurerm_static_web_app_function_app_registration only accepts a Function App resource, not a Container App,
# so the backend link goes through the ARM resource Microsoft.Web/staticSites/linkedBackends.
resource "azapi_resource" "this" {
  type      = "Microsoft.Web/staticSites/linkedBackends@2023-12-01"
  name      = "api"
  parent_id = var.static_web_app_id

  body = {
    properties = {
      backendResourceId = var.backend_resource_id
      region            = var.region
    }
  }
}
