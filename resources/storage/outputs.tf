output "data_account_name" {
  description = "Name of the data storage account"
  value       = module.storage_data.name
}

output "durable_account_name" {
  description = "Name of the Durable storage account"
  value       = module.storage_durable.name
}
