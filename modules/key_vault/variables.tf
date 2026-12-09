variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Key Vault name (24 characters or fewer) (from modules/naming; must contain organization_name)"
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

variable "tenant_id" {
  description = "Entra tenant of the vault"
  type        = string
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}
