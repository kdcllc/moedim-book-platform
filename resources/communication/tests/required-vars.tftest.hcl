# Offline test (no Azure call): an empty required Communication Service name fails the plan, and the message names the
# GitHub variable to set. The other required values are dummies.
mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      subscription_id = "00000000-0000-0000-0000-000000000000"
      tenant_id       = "00000000-0000-0000-0000-000000000000"
      client_id       = "00000000-0000-0000-0000-000000000000"
      object_id       = "00000000-0000-0000-0000-000000000000"
    }
  }
}

variables {
  organization_name  = "famb"
  resource           = "fbook"
  environment        = "dev"
  location           = "eastus2"
  acs_resource_group = "rg-example"
  acs_host           = "example.communication.azure.com"
  email_service_name = "email-example"
}

run "acs_name_required" {
  command = plan

  variables {
    acs_name = ""
  }

  expect_failures = [var.acs_name]
}
