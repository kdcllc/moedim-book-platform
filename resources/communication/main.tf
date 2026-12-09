# Tier 3. Sign-in email: the sender username on the existing workload's verified email domain, and the role that
# lets the API identity send through that workload's Communication Service. The Email Service, the domain, the DNS
# records and the Communication Service belong to the existing workload and are only referenced here, by id
# strings built from names: no azurerm_communication_service* or azurerm_email_communication_service* data source is
# used, because those expose keys and connection strings in state.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

locals {
  acs_rg_id = "/subscriptions/${data.azurerm_client_config.current.subscription_id}/resourceGroups/${var.acs_resource_group}"

  email_service_domain_id = "${local.acs_rg_id}/providers/Microsoft.Communication/emailServices/${var.email_service_name}/domains/${var.email_domain}"
  acs_id                  = "${local.acs_rg_id}/providers/Microsoft.Communication/communicationServices/${var.acs_name}"
}

module "email_sender_username" {
  source = "../../modules/email_sender_username"

  organization_name       = var.organization_name
  name                    = var.sender_username
  email_service_domain_id = local.email_service_domain_id
  display_name            = var.sender_display_name
}

module "acs_email_sender_role" {
  source = "../../modules/role_assignment"

  organization_name    = var.organization_name
  scope                = local.acs_id
  role_definition_name = var.send_role_name
  principal_id         = data.azurerm_user_assigned_identity.api.principal_id
}
