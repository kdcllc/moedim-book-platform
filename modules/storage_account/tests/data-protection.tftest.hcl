# Offline test (no Azure call): the soft delete setting turns blob and container soft delete on, and a bad value fails the plan.
mock_provider "azurerm" {}

variables {
  organization_name   = "famb"
  name                = "stfambtest"
  resource_group_name = "rg-example"
  location            = "eastus2"
  containers          = ["photos"]
}

run "seven_days_sets_both_policies" {
  command = plan

  variables {
    soft_delete_days = 7
  }

  assert {
    condition     = length(azurerm_storage_account.this.blob_properties) == 1
    error_message = "soft_delete_days = 7 must add one blob_properties block."
  }

  assert {
    condition     = azurerm_storage_account.this.blob_properties[0].delete_retention_policy[0].days == 7
    error_message = "blob soft delete must keep deleted blobs 7 days."
  }

  assert {
    condition     = azurerm_storage_account.this.blob_properties[0].container_delete_retention_policy[0].days == 7
    error_message = "container soft delete must keep deleted containers 7 days."
  }
}

run "default_sets_no_retention" {
  command = plan

  assert {
    condition     = length(azurerm_storage_account.this.blob_properties) == 0 || length(azurerm_storage_account.this.blob_properties[0].delete_retention_policy) == 0
    error_message = "By default the module must set no blob soft delete."
  }

  assert {
    condition     = length(azurerm_storage_account.this.blob_properties) == 0 || length(azurerm_storage_account.this.blob_properties[0].container_delete_retention_policy) == 0
    error_message = "By default the module must set no container soft delete."
  }
}

run "minus_one_is_rejected" {
  command = plan

  variables {
    soft_delete_days = -1
  }

  expect_failures = [var.soft_delete_days]
}

run "above_365_is_rejected" {
  command = plan

  variables {
    soft_delete_days = 366
  }

  expect_failures = [var.soft_delete_days]
}

run "max_365_is_accepted" {
  command = plan

  variables {
    soft_delete_days = 365
  }

  assert {
    condition     = azurerm_storage_account.this.blob_properties[0].delete_retention_policy[0].days == 365
    error_message = "365 is the largest allowed value."
  }
}

run "fraction_is_rejected" {
  command = plan

  variables {
    soft_delete_days = 1.5
  }

  expect_failures = [var.soft_delete_days]
}
