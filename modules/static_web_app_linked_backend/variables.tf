variable "organization_name" {
  description = "Naming identifier of the workload (required of every module; a linked backend has no name of its own)"
  type        = string
}

variable "static_web_app_id" {
  description = "Resource id of the Static Web App"
  type        = string
}

variable "backend_resource_id" {
  description = "Resource id of the Container App that serves /api"
  type        = string
}

variable "region" {
  description = "Azure region of the backend"
  type        = string
}
