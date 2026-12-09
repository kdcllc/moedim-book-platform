output "id" {
  description = "Resource id of the vault"
  value       = azurerm_key_vault.this.id
}

output "name" {
  description = "Name of the vault"
  value       = azurerm_key_vault.this.name
}

output "vault_uri" {
  description = "URI of the vault"
  value       = azurerm_key_vault.this.vault_uri
}
