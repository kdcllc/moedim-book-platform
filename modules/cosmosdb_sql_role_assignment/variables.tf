variable "organization_name" {
  description = "Naming identifier of the workload (required of every module; a role assignment has no name of its own)"
  type        = string
}

variable "resource_group_name" {
  description = "Resource group of the Cosmos DB account"
  type        = string
}

variable "account_name" {
  description = "Name of the Cosmos DB account"
  type        = string
}

variable "account_id" {
  description = "Resource id of the Cosmos DB account (scope of the assignment)"
  type        = string
}

variable "role_definition_id" {
  description = "Id of the Cosmos DB SQL role definition"
  type        = string
}

variable "principal_id" {
  description = "Object id of the principal that receives the role"
  type        = string
}
