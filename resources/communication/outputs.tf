output "sender_address" {
  description = "Address the API sends sign-in codes from"
  value       = "${var.sender_username}@${var.email_domain}"
}

output "acs_endpoint" {
  description = "Data-plane endpoint of the Communication Service"
  value       = "https://${var.acs_host}"
}
