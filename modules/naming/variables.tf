variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]{2,8}$", var.organization_name))
    error_message = "organization_name must be 2 to 8 lowercase letters or digits (storage and registry names allow no hyphens)."
  }
}

variable "resource" {
  description = "The workload segment used in naming (identical in every stack of the workload)"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]{2,8}$", var.resource))
    error_message = "resource must be 2 to 8 lowercase letters or digits."
  }
}

variable "environment" {
  description = "The environment (for example dev, test, prod)"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]{2,5}$", var.environment))
    error_message = "environment must be 2 to 5 lowercase letters or digits."
  }
}

variable "subscription_id" {
  description = "Subscription id; only its hash is used, for the suffix of globally unique names"
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", lower(var.subscription_id)))
    error_message = "subscription_id must be a GUID."
  }
}
