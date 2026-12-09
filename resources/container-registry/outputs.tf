output "acr_name" {
  description = "Name of the registry"
  value       = module.container_registry.name
}

output "acr_login_server" {
  description = "Login server of the registry"
  value       = module.container_registry.login_server
}
