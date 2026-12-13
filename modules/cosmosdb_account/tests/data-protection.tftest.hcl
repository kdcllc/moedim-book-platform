# Offline test (no Azure call): the account uses continuous backup with the 7-day tier.
mock_provider "azurerm" {}

variables {
  organization_name   = "famb"
  name                = "cosmos-famb-test"
  resource_group_name = "rg-example"
  location            = "eastus2"
  database_name       = "db"
  containers = {
    items = { partition_key_path = "/id" }
  }
}

run "continuous_backup_7_days" {
  command = plan

  assert {
    condition     = azurerm_cosmosdb_account.this.backup[0].type == "Continuous"
    error_message = "backup type must be Continuous."
  }

  assert {
    condition     = azurerm_cosmosdb_account.this.backup[0].tier == "Continuous7Days"
    error_message = "backup tier must be Continuous7Days."
  }
}
