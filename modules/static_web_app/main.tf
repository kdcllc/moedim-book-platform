# azapi, not azurerm_static_web_app: the azurerm resource reads the site's configuration settings back on every
# refresh, which would put the sign-in client secret (set by CI after the site exists) into the Terraform state.
# The azapi GET of the site returns neither configuration settings nor the deployment token, so neither can reach
# the state. Only the properties the site needs are declared, and nothing is exported from the response beyond the host name.
resource "azapi_resource" "this" {
  type      = "Microsoft.Web/staticSites@2023-12-01"
  name      = var.name
  location  = var.location
  parent_id = var.resource_group_id
  tags      = var.tags

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
    properties = {
      allowConfigFileUpdates   = true
      stagingEnvironmentPolicy = "Enabled"
    }
  }

  response_export_values = ["properties.defaultHostname"]
}

# Custom domains (CNAME validation). The CNAME record itself lives in the domain's DNS zone, outside this workload,
# and must exist before apply (see resources/README.md, Custom domain). Azure issues and renews the certificate.
resource "azapi_resource" "custom_domain" {
  for_each = toset(var.custom_domains)

  type      = "Microsoft.Web/staticSites/customDomains@2023-12-01"
  name      = each.value
  parent_id = azapi_resource.this.id

  body = {
    properties = {
      validationMethod = "cname-delegation"
    }
  }
}
