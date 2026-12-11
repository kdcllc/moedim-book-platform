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

# The modules below carry their own azurerm provider block, which mock_provider does not reach, so the test
# stands them in with fixed outputs. Without this the plan tries to sign in to Azure.
override_module {
  target = module.email_sender_username
  outputs = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-example/providers/Microsoft.Communication/emailServices/email-example/domains/example/senderUsernames/example"
  }
}

override_module {
  target = module.acs_email_sender_role
  outputs = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleAssignments/00000000-0000-0000-0000-000000000000"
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
