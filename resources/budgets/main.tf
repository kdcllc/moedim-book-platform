# Tier 2, domain "budgets" (rg_segment cost). Not a row of the pack catalog; added for the workload's cost guard.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

module "consumption_budget" {
  source = "../../modules/consumption_budget"

  organization_name = var.organization_name
  name              = module.naming.budget
  resource_group_id = data.azurerm_resource_group.this.id
  amount            = var.budget_amount
  contact_emails    = [var.owner_email]
}
