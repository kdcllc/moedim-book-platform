output "resource_group" {
  description = "Name of the workload's resource group"
  value       = module.resource_group.resource_group.name
}
