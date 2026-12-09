variable "organization_name" {
  description = "Naming identifier of the workload (required of every module; a role assignment has no name of its own)"
  type        = string
}

variable "scope" {
  description = "Resource id the role is assigned on (the resource owned by the calling stack)"
  type        = string
}

variable "role_definition_name" {
  description = "Built-in role name"
  type        = string
}

variable "principal_id" {
  description = "Object id of the principal that receives the role"
  type        = string
}
