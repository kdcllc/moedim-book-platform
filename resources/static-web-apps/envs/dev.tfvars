organization_name = "famb"
resource          = "fbook"
environment       = "dev"
location          = "eastus2"

# custom_domains is not committed: CI passes it as TF_VAR_custom_domains from the GitHub variable
# TF_STATIC_WEB_APPS_CUSTOM_DOMAINS (a JSON list, e.g. ["site.example.org"]); empty means no custom domain.

tags = {
  app = "maccabees-book-family"
  env = "dev"
}
