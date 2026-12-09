output "id" {
  description = "Resource id of the environment"
  value       = azurerm_container_app_environment.this.id
}

output "name" {
  description = "Name of the environment"
  value       = azurerm_container_app_environment.this.name
}
