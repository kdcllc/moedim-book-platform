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

variable "custom_domains" {
  description = "Custom host names for the dev site; each needs a CNAME to static_web_app_host before apply"
  type        = list(string)
  default     = []
}
