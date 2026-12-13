# Offline test (no Azure call): the daily cap defaults to none, passes a value through, and rejects a value below the minimum.
mock_provider "azurerm" {}

variables {
  organization_name   = "famb"
  name                = "log-famb-test"
  resource_group_name = "rg-example"
  location            = "eastus2"
}

run "default_is_no_cap" {
  command = plan

  assert {
    condition     = azurerm_log_analytics_workspace.this.daily_quota_gb == -1
    error_message = "daily_quota_gb must default to -1 (no cap)."
  }
}

run "value_is_passed_through" {
  command = plan

  variables {
    daily_quota_gb = 0.15
  }

  assert {
    condition     = azurerm_log_analytics_workspace.this.daily_quota_gb == 0.15
    error_message = "0.15 must reach the workspace."
  }
}

run "minimum_is_accepted" {
  command = plan

  variables {
    daily_quota_gb = 0.023
  }

  assert {
    condition     = azurerm_log_analytics_workspace.this.daily_quota_gb == 0.023
    error_message = "0.023 is the smallest allowed cap."
  }
}

run "below_minimum_is_rejected" {
  command = plan

  variables {
    daily_quota_gb = 0.01
  }

  expect_failures = [var.daily_quota_gb]
}
