output "id" {
  description = "Resource id of the identity"
  value       = azurerm_user_assigned_identity.this.id
}

output "name" {
  description = "Name of the identity"
  value       = azurerm_user_assigned_identity.this.name
}

output "client_id" {
  description = "Client id of the identity"
  value       = azurerm_user_assigned_identity.this.client_id
}

output "principal_id" {
  description = "Object id of the identity's service principal"
  value       = azurerm_user_assigned_identity.this.principal_id
}
