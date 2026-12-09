variable "organization_name" {
  description = "Naming identifier of the workload (required of every module; a sender username has its own name from the caller)"
  type        = string
}

variable "name" {
  description = "Sender username (the part before the @ of the sender address)"
  type        = string
}

variable "email_service_domain_id" {
  description = "Resource id of the existing Email Communication Service domain that owns the sender username"
  type        = string
}

variable "display_name" {
  description = "Display name shown to the recipient next to the sender address"
  type        = string
}
