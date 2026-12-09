# Tier 4. The Container Apps environment and the API Container App. Roles the app needs (registry pull, Key Vault,
# storage, Cosmos DB) are assigned by the stacks that own those resources (tiers 2-3) and exist before this runs.
module "naming" {
  source = "../../modules/naming"

  organization_name = var.organization_name
  resource          = var.resource
  environment       = var.environment
  subscription_id   = data.azurerm_client_config.current.subscription_id
}

locals {
  # Durable task hub queues: one work-item queue and four control queues (default partition count).
  task_hub       = "familybook"
  durable_queues = concat(["${local.task_hub}-workitems"], [for i in range(4) : format("%s-control-%02d", local.task_hub, i)])

  # The literal `placeholder` runs a public image (target port 80; the API image uses 8080) so the app can exist before the first push.
  image = var.image_tag == "placeholder" ? "mcr.microsoft.com/k8se/quickstart:latest" : "${data.azurerm_container_registry.this.login_server}/famb-api:${var.image_tag}"
}

module "container_app_environment" {
  source = "../../modules/container_app_environment"

  organization_name          = var.organization_name
  name                       = module.naming.container_app_environment
  location                   = var.location
  resource_group_name        = data.azurerm_resource_group.this.name
  log_analytics_workspace_id = data.azurerm_log_analytics_workspace.this.id
  tags                       = var.tags
}

module "container_app" {
  source = "../../modules/container_app"

  organization_name            = var.organization_name
  name                         = module.naming.container_app
  resource_group_name          = data.azurerm_resource_group.this.name
  container_app_environment_id = module.container_app_environment.id
  identity_id                  = data.azurerm_user_assigned_identity.api.id
  registry_server              = data.azurerm_container_registry.this.login_server
  image                        = local.image
  target_port                  = var.image_tag == "placeholder" ? 80 : 8080 # the API image listens on 8080 (api/Dockerfile)
  cpu                          = 2
  memory                       = "4Gi"
  min_replicas                 = var.min_replicas
  max_replicas                 = var.max_parallel_orders
  tags                         = var.tags

  # Read from Key Vault with the identity (the secrets must exist before this stack applies).
  key_vault_secrets = {
    "foundry-api-key" = "${data.azurerm_key_vault.this.vault_uri}secrets/${var.foundry_key_secret_name}"
    "image-api-key"   = "${data.azurerm_key_vault.this.vault_uri}secrets/${var.image_key_secret_name}"
  }

  secret_values = {
    "appinsights-connection-string" = data.azurerm_application_insights.this.connection_string
  }

  # Account endpoints are built from the names (not read from the accounts), so no account key or connection string
  # reaches this stack's state.
  env = {
    FUNCTIONS_WORKER_RUNTIME         = "node"
    STORE                            = "azure"
    STORAGE_BLOB_URL                 = "https://${module.naming.storage_data}.blob.core.windows.net/"
    COSMOS_ENDPOINT                  = "https://${module.naming.cosmos}.documents.azure.com:443/"
    COSMOS_DATABASE                  = module.naming.cosmos_database
    AZURE_CLIENT_ID                  = data.azurerm_user_assigned_identity.api.client_id
    FAMILY_ORDER_CAP                 = tostring(var.family_order_cap)
    AzureWebJobsStorage__accountName = module.naming.storage_durable
    AzureWebJobsStorage__credential  = "managedidentity"
    AzureWebJobsStorage__clientId    = data.azurerm_user_assigned_identity.api.client_id
    ANTHROPIC_FOUNDRY_RESOURCE       = var.foundry_resource
    AZURE_CHAT_DEPLOYMENT            = var.chat_deployment
    AZURE_IMAGE_ENDPOINT             = var.image_endpoint
    AZURE_IMAGE_DEPLOYMENT           = var.image_deployment
    AZURE_IMAGE_API_VERSION          = var.image_api_version
    EMAIL_MODE                       = "acs"
    ACS_ENDPOINT                     = var.acs_endpoint
    EMAIL_SENDER                     = var.email_sender
    OTP_TENANT_ID                    = var.otp_tenant_id
    OTP_EXTENSION_APP_ID             = var.otp_extension_app_id
    OWNER_EMAIL                      = var.admin_owner
    SITE_URL                         = var.site_url
    USER_CAP_USD                     = tostring(var.user_cap_usd)
  }

  secret_env = {
    APPLICATIONINSIGHTS_CONNECTION_STRING = "appinsights-connection-string"
    ANTHROPIC_FOUNDRY_API_KEY             = "foundry-api-key"
    AZURE_IMAGE_API_KEY                   = "image-api-key"
  }

  # One KEDA azure-queue rule per Durable task hub queue, authenticated with the managed identity, so a replica
  # wakes (and is kept) while work is queued. The module adds the HTTP rule for requests.
  custom_scale_rules = {
    for q in local.durable_queues : q => {
      type = "azure-queue"
      metadata = {
        accountName = module.naming.storage_durable
        queueName   = q
        queueLength = "1"
      }
    }
  }
}
