output "id" {
  description = "Resource id of the site"
  value       = azapi_resource.this.id
}

output "name" {
  description = "Name of the site"
  value       = azapi_resource.this.name
}

output "default_host_name" {
  description = "Default host name of the site"
  value       = azapi_resource.this.output.properties.defaultHostname
}

output "custom_domains" {
  description = "Custom host names bound to the site"
  value       = [for d in azapi_resource.custom_domain : d.name]
}
