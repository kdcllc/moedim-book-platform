---
domain: communication
resource: fbook
environments:
  - dev
region: ""
location: eastus2
subscription_id: "00000000-0000-0000-0000-000000000000"
region_in_path: false
region_in_name: false
region_in_key: false
resource_group_layout: single
resource_group_name: rg-famb-fbook-dev
working_directory: resources/communication
tfvars:
  dev: envs/dev.tfvars
state_keys:
  dev: tfstate.fbook.communication.dev
module_sources:
  - ../../modules/naming
  - ../../modules/email_sender_username
  - ../../modules/role_assignment
upstream_domains:
  - resource-group
  - identity
---
# Stack decision record: communication (tier 3)

One domain per stack. Workload values: `organization_name = famb`, `resource = fbook`, `environment = dev`,
`location = eastus2`; resource-group layout `single` (the tier-1 `resource-group` stack owns `rg-famb-fbook-dev`).
The subscription id above is the pack's all-zero placeholder; the real one comes from the CI login. No key, secret,
tenant, object id or email is stored here.

- Catalog row: `communication` (added row, tier 3). Sign-in email for the family book (Entra email-OTP custom extension, the API sends through Azure Communication Services). The same sender also sends the link-only support notices.
- **Cross-workload dependency:** the stack uses the existing workload's Communication Service `acs_name`, Email Service `email_service_name` and verified domain `moedim.dev` in `acs_resource_group`. The domain is already verified there; a second Email Service for the same domain would clash with the DKIM selectors. These resources are referenced by id strings built from names and the CI subscription id (no `azurerm_communication_service*` or `azurerm_email_communication_service*` data source, which would expose keys in state). They are never imported, owned or changed.
- **Owned by this stack:** only the `noreply` sender username (display name "The Story of Hanukkah") and one role assignment for the API identity on the Communication Service. A destroy removes only those two; the other senders, the service, the domain and the DNS are untouched. The CI identity's Contributor right covers the sender username in `acs_resource_group`.
- **Custom role "ACS Email Sender", not a built-in:** actions `Microsoft.Communication/CommunicationServices/read`, `Microsoft.Communication/CommunicationServices/write` and `Microsoft.Communication/EmailServices/write`. Rejected: the built-in "Communication and Email Service Owner", which can list keys and delete.
- **Owner prerequisites (once, by hand):** create the custom role with an assignable scope that includes the existing Communication Service (otherwise the `role_definition_name` lookup fails at plan), and add it to the CI identity's RBAC Administrator condition so CI may assign it.
- **Accepted cross-workload risk:** `CommunicationServices/write` also lets the API identity change that workload's Communication Service (for example its linked domains). `EmailServices/write` may be a no-op at Communication Service scope. Learn re-check (2026-12-02): "Set up SMTP authentication for sending emails" (learn.microsoft.com/azure/communication-services/quickstarts/email/send-email-smtp/smtp-authentication) prescribes exactly these three actions (CommunicationServices/Read, CommunicationServices/Write, EmailServices/write) on the Communication Service for a custom send role; "Authenticate to Azure Communication Services" lists Email as supporting Entra ID auth without naming actions. Learn names no smaller set for an Entra-authenticated send, so the role is left unchanged; the Phase 6 live sign-in is the proof that it suffices for the SDK.
- Outputs `sender_address` and `acs_endpoint` equal the container-apps defaults `email_sender` and `acs_endpoint`.
- Names come from `modules/naming` (one formula for every stack); globally unique names add a `-<sfx>` suffix and storage/registry names drop hyphens, a departure from the pack's single pattern forced by Azure rules.
- **Deviation:** every module keeps the pack's own `provider "azurerm" { features {} }` block, so module resources do not inherit this stack's provider settings and module calls cannot use `count`, `for_each` or `depends_on`; modules are ordered through references only (see resources/README.md, Deviations).
