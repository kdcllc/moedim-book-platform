variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "resource" {
  description = "The workload segment used in naming (identical in every stack of the workload)"
  type        = string
}

variable "environment" {
  description = "The environment for which the stack is deployed (for example dev)"
  type        = string
}

variable "location" {
  description = "The Azure region where resources in this stack will be created"
  type        = string
}

variable "tags" {
  description = "A map of tags to assign to resources in this stack"
  type        = map(string)
  default     = {}
}

variable "budget_amount" {
  description = "Monthly budget for the resource group in USD; an email alert goes out at 80 percent."
  type        = number
  default     = 50
}

variable "owner_email" {
  description = "Email address that receives budget alerts. No default; CI passes it with -var."
  type        = string
  sensitive   = true
}
