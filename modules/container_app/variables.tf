variable "organization_name" {
  description = "The organization/project/company identifier used in resource naming"
  type        = string
}

variable "name" {
  description = "Container App name (from modules/naming; must contain organization_name)"
  type        = string

  validation {
    condition     = strcontains(var.name, var.organization_name)
    error_message = "name must be built from organization_name (use the naming module)."
  }
}

variable "resource_group_name" {
  description = "Resource group that holds the app"
  type        = string
}

variable "container_app_environment_id" {
  description = "Container Apps environment the app runs in"
  type        = string
}

variable "identity_id" {
  description = "User-assigned identity of the app (registry pull and Key Vault references)"
  type        = string
}

variable "registry_server" {
  description = "Login server of the container registry; the app pulls with its identity"
  type        = string
}

variable "container_name" {
  description = "Name of the container"
  type        = string
  default     = "api"
}

variable "image" {
  description = "Full image reference"
  type        = string
}

variable "target_port" {
  description = "Port the container listens on"
  type        = number
  default     = 80
}

variable "cpu" {
  description = "vCPU of one replica"
  type        = number
  default     = 2
}

variable "memory" {
  description = "Memory of one replica"
  type        = string
  default     = "4Gi"
}

variable "min_replicas" {
  description = "Minimum replicas (0 scales to zero)"
  type        = number
  default     = 0
}

variable "max_replicas" {
  description = "Maximum replicas"
  type        = number
  default     = 2
}

variable "http_concurrent_requests" {
  description = "Concurrent requests per replica that trigger the HTTP scale rule"
  type        = string
  default     = "20"
}

variable "key_vault_secrets" {
  description = "Secrets read from Key Vault with the identity: app secret name => versionless Key Vault secret id"
  type        = map(string)
  default     = {}
}

variable "secret_values" {
  description = "Secrets with a value: app secret name => value"
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "env" {
  description = "Plain environment variables: name => value"
  type        = map(string)
  default     = {}
}

variable "secret_env" {
  description = "Environment variables taken from an app secret: variable name => app secret name"
  type        = map(string)
  default     = {}
}

variable "custom_scale_rules" {
  description = "KEDA scale rules authenticated with the app identity: rule name => type and metadata"
  type = map(object({
    type     = string
    metadata = map(string)
  }))
  default = {}
}

variable "tags" {
  description = "A map of tags to assign to the resource"
  type        = map(string)
  default     = {}
}
