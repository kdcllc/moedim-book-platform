# Serverless account, Entra ID only: local (key) authentication stays OFF.
resource "azurerm_cosmosdb_account" "this" {
  name                         = var.name
  location                     = var.location
  resource_group_name          = var.resource_group_name
  offer_type                   = "Standard"
  kind                         = "GlobalDocumentDB"
  local_authentication_enabled = false
  tags                         = var.tags

  # Continuous backup, 7-day tier: free. The change is one-way (an account cannot go back to periodic backup).
  backup {
    type = "Continuous"
    tier = "Continuous7Days"
  }

  # The account holds live data: Terraform refuses to destroy it until this is removed in a reviewed change.
  lifecycle {
    prevent_destroy = true
  }

  capabilities {
    name = "EnableServerless"
  }

  consistency_policy {
    consistency_level = "Session"
  }

  geo_location {
    location          = var.location
    failover_priority = 0
  }
}

resource "azurerm_cosmosdb_sql_database" "this" {
  name                = var.database_name
  resource_group_name = var.resource_group_name
  account_name        = azurerm_cosmosdb_account.this.name

  # Holds live data: Terraform refuses to destroy it until this is removed in a reviewed change.
  lifecycle {
    prevent_destroy = true
  }
}

resource "azurerm_cosmosdb_sql_container" "this" {
  for_each            = var.containers
  name                = each.key
  resource_group_name = var.resource_group_name
  account_name        = azurerm_cosmosdb_account.this.name
  database_name       = azurerm_cosmosdb_sql_database.this.name
  partition_key_paths = [each.value.partition_key_path]
  default_ttl         = each.value.default_ttl

  # Holds live data: Terraform refuses to destroy it until this is removed in a reviewed change.
  lifecycle {
    prevent_destroy = true
  }
}
