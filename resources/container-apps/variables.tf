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

variable "image_tag" {
  description = "Tag of the famb-api image in the container registry. The literal placeholder runs a public quickstart image so the app can exist before the first image is pushed."
  type        = string
}

variable "max_parallel_orders" {
  description = "Maximum Container App replicas, which bounds concurrent pipeline runs (each replica runs one activity at a time)."
  type        = number
  default     = 2
}

variable "min_replicas" {
  description = "Minimum Container App replicas. 0 scales to zero (cheapest); 1 keeps one replica warm so a multi-minute activity is never scaled in. See resources/README.md."
  type        = number
  default     = 0
}

variable "family_order_cap" {
  description = "Spend cap in USD for one order (FAMILY_ORDER_CAP)."
  type        = number
  default     = 20
}

# Foundry and image deployment settings (non-secret). The keys live in Key Vault.
variable "foundry_resource" {
  description = "Foundry resource name for Claude (ANTHROPIC_FOUNDRY_RESOURCE). No default; CI passes it with -var from the GitHub variable FOUNDRY_RESOURCE."
  type        = string

  validation {
    condition     = trimspace(var.foundry_resource) != ""
    error_message = "foundry_resource is required: set the GitHub repository variable FOUNDRY_RESOURCE (an empty value would blank the hosted API's Claude settings)."
  }
}

variable "chat_deployment" {
  description = "Claude deployment name (AZURE_CHAT_DEPLOYMENT)."
  type        = string
  default     = "claude-opus-5-5-fast"
}

variable "image_endpoint" {
  description = "Image deployment endpoint (AZURE_IMAGE_ENDPOINT). No default; CI passes it with -var from the GitHub variable IMAGE_ENDPOINT."
  type        = string

  validation {
    condition     = trimspace(var.image_endpoint) != ""
    error_message = "image_endpoint is required: set the GitHub repository variable IMAGE_ENDPOINT (an empty value would blank the hosted API's image settings)."
  }
}

variable "image_deployment" {
  description = "Image deployment name (AZURE_IMAGE_DEPLOYMENT)."
  type        = string
  default     = "gpt-image-2.5-sunburst"
}

variable "image_api_version" {
  description = "Image API version (AZURE_IMAGE_API_VERSION)."
  type        = string
  default     = "2024-02-01"
}

variable "foundry_key_secret_name" {
  description = "Key Vault secret holding the Claude (Foundry) API key. The value is set by CI, never in Terraform."
  type        = string
  default     = "foundry-api-key"
}

variable "image_key_secret_name" {
  description = "Key Vault secret holding the image deployment API key. The value is set by CI, never in Terraform."
  type        = string
  default     = "image-api-key"
}

# Sign-in email (Entra email-OTP custom extension -> Azure Communication Services). Non-secret.
variable "acs_endpoint" {
  description = "Communication Service data-plane endpoint (ACS_ENDPOINT, https://<acs_host>); same value as the communication stack's acs_endpoint output. Set the GitHub variable TF_CONTAINER_APPS_ACS_ENDPOINT."
  type        = string

  validation {
    condition     = trimspace(var.acs_endpoint) != ""
    error_message = "acs_endpoint is required: set the GitHub repository variable TF_CONTAINER_APPS_ACS_ENDPOINT (https:// plus the same host as TF_COMMUNICATION_ACS_HOST)."
  }
}

variable "email_sender" {
  description = "Sender address of the sign-in code (EMAIL_SENDER); same value as the communication stack's sender_address output."
  type        = string
  default     = "noreply@moedim.dev"
}

variable "otp_tenant_id" {
  description = "Entra tenant id the sign-in callout token must come from (OTP_TENANT_ID). CI passes it with -var; empty makes the API answer 503."
  type        = string
  default     = ""
}

variable "otp_extension_app_id" {
  description = "Application id of the Entra custom extension app (OTP_EXTENSION_APP_ID). CI passes it with -var; empty makes the API answer 503."
  type        = string
  default     = ""
}

# Admin portal and per-user allowance.
variable "admin_owner" {
  description = "Sign-in email or userId of the first admin (OWNER_EMAIL). CI passes it with -var from the repository variable ADMIN_OWNER; empty means the admin portal has no owner. Not owner_email, which the budgets stack uses for alert mail."
  type        = string
  default     = ""
  sensitive   = true
}

variable "site_url" {
  description = "Public origin of the dev site, used for links in support emails (SITE_URL). CI passes it with -var from the repository variable SITE_URL; empty means emails carry no link."
  type        = string
  default     = ""
}

variable "user_cap_usd" {
  description = "Default spend allowance in USD for one user (USER_CAP_USD)."
  type        = number
  default     = 20

  validation {
    condition     = var.user_cap_usd > 0 && var.user_cap_usd <= 500
    error_message = "user_cap_usd must be greater than 0 and at most 500."
  }
}
