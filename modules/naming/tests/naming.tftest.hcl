# Offline test (no Azure call): every name of the workload, every length limit, and the two storage names.
variables {
  organization_name = "famb"
  resource          = "fbook"
  environment       = "dev"
  subscription_id   = "00000000-0000-0000-0000-000000000000"
}

run "names" {
  command = plan

  assert {
    condition     = output.suffix == "662461"
    error_message = "suffix must be the first 6 hex of sha1 of the subscription id and the workload."
  }

  assert {
    condition     = output.resource_group == "rg-famb-fbook-dev"
    error_message = "resource group name"
  }

  assert {
    condition     = output.budget == "budget-famb-fbook-dev"
    error_message = "budget name"
  }

  assert {
    condition     = output.identity == "id-famb-fbook-dev"
    error_message = "identity name"
  }

  assert {
    condition     = output.log_analytics_workspace == "log-famb-fbook-dev" && output.application_insights == "appi-famb-fbook-dev"
    error_message = "monitoring names"
  }

  assert {
    condition     = output.key_vault == "kv-famb-fbook-dev-662461"
    error_message = "key vault name"
  }

  assert {
    condition     = output.container_registry == "acrfambfbookdev662461"
    error_message = "registry name"
  }

  assert {
    condition     = output.storage_data == "stfambfbookdev662461"
    error_message = "data storage name"
  }

  assert {
    condition     = output.storage_durable == "stdfambfbookdev662461"
    error_message = "Durable storage name"
  }

  assert {
    condition     = output.cosmos == "cosmos-famb-fbook-dev-662461"
    error_message = "cosmos name"
  }

  assert {
    condition     = output.container_app_environment == "cae-famb-fbook-dev" && output.container_app == "ca-famb-fbook-dev"
    error_message = "container apps names"
  }

  assert {
    condition     = output.static_web_app == "swa-famb-fbook-dev"
    error_message = "static web app name"
  }

  assert {
    condition     = output.cosmos_database == "familybook"
    error_message = "cosmos database name"
  }
}

run "limits" {
  command = plan

  assert {
    condition     = length(output.key_vault) <= 24 && length(output.storage_data) <= 24 && length(output.storage_durable) <= 24
    error_message = "Key Vault and storage names must be 24 characters or fewer."
  }

  assert {
    condition     = length(output.cosmos) <= 44 && length(output.container_app) <= 32 && length(output.container_registry) <= 50
    error_message = "Cosmos, Container App and registry length limits"
  }

  assert {
    condition     = output.storage_data != output.storage_durable
    error_message = "The two storage account names must differ."
  }

  assert {
    condition     = can(regex("^[a-z0-9]+$", output.storage_data)) && can(regex("^[a-z0-9]+$", output.storage_durable)) && can(regex("^[a-z0-9]+$", output.container_registry))
    error_message = "Storage and registry names are lowercase alphanumeric."
  }
}

run "too_long_for_key_vault" {
  command = plan

  variables {
    organization_name = "fambx"
  }

  expect_failures = [output.key_vault]
}

run "hyphen_in_organization" {
  command = plan

  variables {
    organization_name = "fa-mb"
  }

  expect_failures = [var.organization_name]
}
