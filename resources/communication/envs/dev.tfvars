organization_name = "famb"
resource          = "fbook"
environment       = "dev"
location          = "eastus2"

# acs_resource_group, acs_name, acs_host and email_service_name are not committed: CI passes them as TF_VAR_*
# from the GitHub variables TF_COMMUNICATION_* (docs/public-repo/tf-variables.md).
email_domain        = "moedim.dev"
sender_username     = "noreply"
sender_display_name = "The Story of Hanukkah"
send_role_name      = "ACS Email Sender"

tags = {
  app = "maccabees-book-family"
  env = "dev"
}
