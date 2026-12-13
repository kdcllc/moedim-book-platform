variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Storage account name (24 characters or fewer, lowercase alphanumeric) (from modules/naming; must contain organization_name)"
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

variable "containers" {
  description = "Private blob containers to create"
  type        = list(string)
  default     = []
}

variable "delete_rules" {
  description = "Management policy rules that delete block blobs under a prefix after the given days since the last change"
  type = list(object({
    name              = string
    prefix_match      = list(string)
    delete_after_days = number
  }))
  default = []
}

variable "soft_delete_days" {
  description = "Days that deleted blobs and deleted containers can be undeleted. 0 means the module sets no soft delete. Going back to 0 later may not turn soft delete off in Azure"
  type        = number
  default     = 0

  validation {
    condition     = var.soft_delete_days == 0 || (var.soft_delete_days >= 1 && var.soft_delete_days <= 365 && var.soft_delete_days == floor(var.soft_delete_days))
    error_message = "soft_delete_days must be 0 or a whole number from 1 to 365."
  }
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}
