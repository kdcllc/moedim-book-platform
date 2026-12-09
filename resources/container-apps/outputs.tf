output "container_app_url" {
  description = "Public https URL of the API Container App"
  value       = "https://${module.container_app.fqdn}"
}

output "durable_queues" {
  description = "Durable task hub queues, each watched by a KEDA azure-queue scale rule on the Container App"
  value       = local.durable_queues
}
