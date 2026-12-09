variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Resource group name (from modules/naming; must contain organization_name)"
  type        = string

  validation {
    condition     = strcontains(var.name, var.organization_name)
    error_message = "name must be built from organization_name (use the naming module)."
  }
}

variable "location" {
  description = "The Azure region where the resource group will be created"
  type        = string
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}
