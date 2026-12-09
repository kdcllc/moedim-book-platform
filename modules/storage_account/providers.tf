terraform {
  required_version = ">= 1.9.0, < 2.0.0"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = ">= 5.0.0, < 6.0.0"
    }
  }
}

# Shared keys are off on the account: data-plane calls (containers, policies) use Entra ID. The module keeps its
# own provider block, so the stack provider's setting is repeated here.
provider "azurerm" {
  features {}

  storage_use_azuread = true
}
