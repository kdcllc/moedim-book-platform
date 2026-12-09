output "id" {
  description = "Resource id of the storage account"
  value       = azurerm_storage_account.this.id
}

output "name" {
  description = "Name of the storage account"
  value       = azurerm_storage_account.this.name
}

output "primary_blob_endpoint" {
  description = "Blob endpoint of the account"
  value       = azurerm_storage_account.this.primary_blob_endpoint
}
