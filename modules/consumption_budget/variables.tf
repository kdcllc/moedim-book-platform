variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Budget name (from modules/naming; must contain organization_name)"
  type        = string

  validation {
    condition     = strcontains(var.name, var.organization_name)
    error_message = "name must be built from organization_name (use the naming module)."
  }
}

variable "resource_group_id" {
  description = "Id of the resource group the budget applies to"
  type        = string
}

variable "amount" {
  description = "Monthly budget in the billing currency"
  type        = number
}

variable "notification_threshold" {
  description = "Percentage of the budget (actual spend) at which the email alert goes out"
  type        = number
  default     = 80
}

variable "contact_emails" {
  description = "Email addresses that receive the alert"
  type        = list(string)
  sensitive   = true
}
