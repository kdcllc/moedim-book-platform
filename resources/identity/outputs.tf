output "identity_name" {
  description = "Name of the API's managed identity"
  value       = module.user_assigned_identity.name
}
