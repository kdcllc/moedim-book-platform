variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Static Web App name (from modules/naming; must contain organization_name)"
  type        = string

  validation {
    condition     = strcontains(var.name, var.organization_name)
    error_message = "name must be built from organization_name (use the naming module)."
  }
}

variable "resource_group_id" {
  description = "Id of the resource group that holds the site"
  type        = string
}

variable "location" {
  description = "The Azure region where the site will be created"
  type        = string
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}

variable "custom_domains" {
  description = "Custom host names for the site (each needs a CNAME to the default host name before apply)"
  type        = list(string)
  default     = []
}
