// Picks the sender by EMAIL_MODE: fake (in memory) or acs (managed identity).
import { DefaultAzureCredential } from "@azure/identity";
import { createAcsEmailSender } from "./acs.js";
import { createFakeEmailSender } from "./fake.js";
import type { EmailSender, EmailSettings } from "./ports.js";

export function createEmailSender(settings: EmailSettings, env: Record<string, string | undefined>): EmailSender {
  if (settings.mode === "fake") return createFakeEmailSender();
  if (!settings.acsEndpoint) throw new Error("ACS_ENDPOINT is required in acs mode");
  return createAcsEmailSender(
    settings.acsEndpoint,
    settings.sender,
    new DefaultAzureCredential({ managedIdentityClientId: env.AZURE_CLIENT_ID }),
  );
}
