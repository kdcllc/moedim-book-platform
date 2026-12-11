variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Cosmos DB account name (from modules/naming; must contain organization_name)"
  type        = string

  validation {
    condition     = strcontains(var.name, var.organization_name)
    error_message = "name must be built from organization_name (use the naming module)."
  }
}

variable "resource_group_name" {
  description = "Resource group that holds the resource"
  type        = string
}

variable "location" {
  description = "The Azure region where the resource will be created"
  type        = string
}

variable "database_name" {
  description = "Name of the SQL database"
  type        = string
}

variable "containers" {
  description = "SQL containers of the database: name => partition key path and optional default TTL (null = TTL off, -1 = on with per-item ttl)"
  type = map(object({
    partition_key_path = string
    default_ttl        = optional(number)
  }))
  default = {}
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}
