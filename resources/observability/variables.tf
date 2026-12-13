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

variable "daily_quota_gb" {
  description = "Most GB the Log Analytics workspace takes in per day; when it is reached, ingestion stops until the next day (-1 means no cap)"
  type        = number
}

variable "tags" {
  description = "A map of tags to assign to resources in this stack"
  type        = map(string)
  default     = {}
}
