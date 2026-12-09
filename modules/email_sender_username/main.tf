resource "azurerm_email_communication_service_domain_sender_username" "this" {
  name                    = var.name
  email_service_domain_id = var.email_service_domain_id
  display_name            = var.display_name
}
