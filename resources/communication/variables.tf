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

# The existing Azure Communication Services the API sends through. Names only: no key is read or stored.
# The values are environment-specific and are not committed: CI passes them as TF_VAR_* from GitHub repository
# variables (docs/public-repo/tf-variables.md). For a local run, set the same TF_VAR_* environment variables.
variable "acs_resource_group" {
  description = "Resource group of the existing Communication Service and Email Service. Set the GitHub variable TF_COMMUNICATION_ACS_RESOURCE_GROUP."
  type        = string

  validation {
    condition     = trimspace(var.acs_resource_group) != ""
    error_message = "acs_resource_group is required: set the GitHub repository variable TF_COMMUNICATION_ACS_RESOURCE_GROUP."
  }
}

variable "acs_name" {
  description = "Name of the existing Communication Service the API sends through. Set the GitHub variable TF_COMMUNICATION_ACS_NAME."
  type        = string

  validation {
    condition     = trimspace(var.acs_name) != ""
    error_message = "acs_name is required: set the GitHub repository variable TF_COMMUNICATION_ACS_NAME."
  }
}

variable "acs_host" {
  description = "Data-plane host name of the Communication Service (the API endpoint is https://<acs_host>). Set the GitHub variable TF_COMMUNICATION_ACS_HOST."
  type        = string

  validation {
    condition     = trimspace(var.acs_host) != ""
    error_message = "acs_host is required: set the GitHub repository variable TF_COMMUNICATION_ACS_HOST."
  }
}

variable "email_service_name" {
  description = "Name of the existing Email Communication Service that owns the verified domain. Set the GitHub variable TF_COMMUNICATION_EMAIL_SERVICE_NAME."
  type        = string

  validation {
    condition     = trimspace(var.email_service_name) != ""
    error_message = "email_service_name is required: set the GitHub repository variable TF_COMMUNICATION_EMAIL_SERVICE_NAME."
  }
}

variable "email_domain" {
  description = "The verified custom email domain (a child of the Email Service)"
  type        = string
  default     = "moedim.dev"
}

variable "sender_username" {
  description = "Sender username created on the domain (the part before the @)"
  type        = string
  default     = "noreply"
}

variable "sender_display_name" {
  description = "Display name of the sender"
  type        = string
  default     = "The Story of Hanukkah"
}

variable "send_role_name" {
  description = "Custom role assigned to the API identity on the Communication Service. Created once by the owner (see stack-decision.md)."
  type        = string
  default     = "ACS Email Sender"
}
