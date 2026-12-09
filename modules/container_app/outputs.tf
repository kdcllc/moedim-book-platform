output "id" {
  description = "Resource id of the app"
  value       = azurerm_container_app.this.id
}

output "name" {
  description = "Name of the app"
  value       = azurerm_container_app.this.name
}

output "fqdn" {
  description = "Public host name of the app ingress"
  value       = azurerm_container_app.this.ingress[0].fqdn
}
