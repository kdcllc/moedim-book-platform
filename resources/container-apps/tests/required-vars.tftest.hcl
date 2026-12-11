# Offline test (no Azure call): an empty Foundry resource name fails the plan, so a missing GitHub variable never blanks
# the hosted API's settings. The other required values are dummies.
mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      subscription_id = "00000000-0000-0000-0000-000000000000"
      tenant_id       = "00000000-0000-0000-0000-000000000000"
      client_id       = "00000000-0000-0000-0000-000000000000"
      object_id       = "00000000-0000-0000-0000-000000000000"
    }
  }

  mock_data "azurerm_log_analytics_workspace" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-example/providers/Microsoft.OperationalInsights/workspaces/log-example"
    }
  }
}

# The modules below carry their own azurerm provider block, which mock_provider does not reach, so the test
# stands them in with fixed outputs. Without this the plan tries to sign in to Azure.
override_module {
  target = module.container_app_environment
  outputs = {
    id   = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-example/providers/Microsoft.App/managedEnvironments/cae-example"
    name = "cae-example"
  }
}

override_module {
  target = module.container_app
  outputs = {
    id   = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-example/providers/Microsoft.App/containerApps/ca-example"
    name = "ca-example"
    fqdn = "ca-example.example.invalid"
  }
}

variables {
  organization_name = "famb"
  resource          = "fbook"
  environment       = "dev"
  location          = "eastus2"
  image_tag         = "placeholder"
  image_endpoint    = "https://example.invalid"
  acs_endpoint      = "https://example.invalid"
}

run "foundry_resource_required" {
  command = plan

  variables {
    foundry_resource = ""
  }

  expect_failures = [var.foundry_resource]
}
