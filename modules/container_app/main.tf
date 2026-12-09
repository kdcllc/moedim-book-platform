# azurerm_container_app (azurerm 5.x) covers the whole body: custom_scale_rule has `identity_id` (KEDA rule with a
# managed identity), secrets take key_vault_secret_id + identity, and registry takes identity. No azapi needed.
resource "azurerm_container_app" "this" {
  name                         = var.name
  container_app_environment_id = var.container_app_environment_id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  tags                         = var.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [var.identity_id]
  }

  registry {
    server   = var.registry_server
    identity = var.identity_id
  }

  dynamic "secret" {
    for_each = var.key_vault_secrets

    content {
      name                = secret.key
      key_vault_secret_id = secret.value
      identity            = var.identity_id
    }
  }

  dynamic "secret" {
    # Only the names are iterated (not secret); the values stay sensitive.
    for_each = nonsensitive(toset(keys(var.secret_values)))

    content {
      name  = secret.key
      value = var.secret_values[secret.key]
    }
  }

  ingress {
    external_enabled = true
    target_port      = var.target_port
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = var.min_replicas
    max_replicas = var.max_replicas

    container {
      name   = var.container_name
      image  = var.image
      cpu    = var.cpu
      memory = var.memory

      dynamic "env" {
        for_each = var.env

        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.secret_env

        content {
          name        = env.key
          secret_name = env.value
        }
      }
    }

    http_scale_rule {
      name                = "http"
      concurrent_requests = var.http_concurrent_requests
    }

    dynamic "custom_scale_rule" {
      for_each = var.custom_scale_rules

      content {
        name             = custom_scale_rule.key
        custom_rule_type = custom_scale_rule.value.type
        metadata         = custom_scale_rule.value.metadata
        identity_id      = var.identity_id
      }
    }
  }
}
