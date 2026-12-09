terraform {
  required_version = ">= 1.9.0, < 2.0.0"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = ">= 5.0.0, < 6.0.0"
    }
  }
}

provider "azurerm" {
  features {
    key_vault {
      purge_soft_delete_on_destroy = false
    }
  }

  # Shared keys are off on every storage account: data-plane calls use Entra ID.
  storage_use_azuread = true

  # azurerm 5.x registers no resource provider by default; "legacy" restores the 4.x behaviour.
  resource_provider_registrations = "legacy"

  # Log Analytics and Application Insights.
  resource_providers_to_register = ["Microsoft.OperationalInsights", "Microsoft.Insights"]
}
