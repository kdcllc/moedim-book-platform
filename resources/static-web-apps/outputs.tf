output "static_web_app_name" {
  description = "Name of the dev Static Web App"
  value       = module.static_web_app.name
}

output "static_web_app_host" {
  description = "Default host name of the dev Static Web App"
  value       = module.static_web_app.default_host_name
}

output "custom_domains" {
  description = "Custom host names bound to the dev site"
  value       = module.static_web_app.custom_domains
}
