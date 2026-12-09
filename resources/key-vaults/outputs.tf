output "key_vault_name" {
  description = "Name of the Key Vault (CI sets the two key secrets here)"
  value       = module.key_vault.name
}
