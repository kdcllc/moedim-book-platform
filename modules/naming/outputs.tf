output "suffix" {
  description = "Stable 6-hex suffix of the globally unique names"
  value       = local.sfx
}

output "resource_group" {
  description = "Resource group name"
  value       = local.names.resource_group

  precondition {
    condition     = length(local.names.resource_group) <= 90
    error_message = "Resource group names are limited to 90 characters."
  }
}

output "budget" {
  description = "Consumption budget name"
  value       = local.names.budget
}

output "identity" {
  description = "User-assigned managed identity name"
  value       = local.names.identity

  precondition {
    condition     = length(local.names.identity) <= 128
    error_message = "Managed identity names are limited to 128 characters."
  }
}

output "log_analytics_workspace" {
  description = "Log Analytics workspace name"
  value       = local.names.log_analytics_workspace

  precondition {
    condition     = length(local.names.log_analytics_workspace) >= 4 && length(local.names.log_analytics_workspace) <= 63
    error_message = "Log Analytics workspace names are 4 to 63 characters."
  }
}

output "application_insights" {
  description = "Application Insights name"
  value       = local.names.application_insights
}

output "key_vault" {
  description = "Key Vault name"
  value       = local.names.key_vault

  precondition {
    condition     = length(local.names.key_vault) <= 24 && can(regex("^[a-z][a-z0-9-]*[a-z0-9]$", local.names.key_vault))
    error_message = "Key Vault names are 3 to 24 characters: letters, digits and hyphens, starting with a letter."
  }
}

output "container_registry" {
  description = "Container registry name (alphanumeric)"
  value       = local.names.container_registry

  precondition {
    condition     = length(local.names.container_registry) >= 5 && length(local.names.container_registry) <= 50 && can(regex("^[a-z0-9]+$", local.names.container_registry))
    error_message = "Registry names are 5 to 50 lowercase letters or digits."
  }
}

output "storage_data" {
  description = "Data storage account name"
  value       = local.names.storage_data

  precondition {
    condition     = length(local.names.storage_data) >= 3 && length(local.names.storage_data) <= 24 && can(regex("^[a-z0-9]+$", local.names.storage_data))
    error_message = "Storage account names are 3 to 24 lowercase letters or digits."
  }
}

output "storage_durable" {
  description = "Durable (Functions host and task hub) storage account name"
  value       = local.names.storage_durable

  precondition {
    condition     = length(local.names.storage_durable) >= 3 && length(local.names.storage_durable) <= 24 && can(regex("^[a-z0-9]+$", local.names.storage_durable))
    error_message = "Storage account names are 3 to 24 lowercase letters or digits."
  }

  precondition {
    condition     = local.names.storage_durable != local.names.storage_data
    error_message = "The data and Durable storage accounts need different names."
  }
}

output "cosmos" {
  description = "Cosmos DB account name"
  value       = local.names.cosmos

  precondition {
    condition     = length(local.names.cosmos) >= 3 && length(local.names.cosmos) <= 44
    error_message = "Cosmos DB account names are 3 to 44 characters."
  }
}

output "container_app_environment" {
  description = "Container Apps environment name"
  value       = local.names.container_app_environment
}

output "container_app" {
  description = "Container App name"
  value       = local.names.container_app

  precondition {
    condition     = length(local.names.container_app) <= 32
    error_message = "Container App names are limited to 32 characters."
  }
}

output "static_web_app" {
  description = "Static Web App name"
  value       = local.names.static_web_app
}

output "cosmos_database" {
  description = "Name of the Cosmos DB SQL database (shared by the databases and container-apps stacks)"
  value       = local.names.cosmos_database
}
