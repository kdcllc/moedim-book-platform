// ACS Email sender (managed identity, no key). Entra waits two seconds for the OnOtpSend callout
// (Learn: "custom-extension-troubleshoot", the two-seconds timeout), so this returns as soon as ACS has
// accepted the send (the poller's initial response) and never polls the operation to completion.
import { EmailClient } from "@azure/communication-email";
import type { TokenCredential } from "@azure/identity";
import type { EmailMessage, EmailSender } from "./ports.js";

export function createAcsEmailSender(
  endpoint: string,
  sender: string,
  credential: TokenCredential,
  client: Pick<EmailClient, "beginSend"> = new EmailClient(endpoint, credential),
): EmailSender {
  return {
    async send(message: EmailMessage): Promise<void> {
      try {
        await client.beginSend({
          senderAddress: sender,
          recipients: { to: [{ address: message.to }] },
          content: { subject: message.subject, html: message.html, plainText: message.text },
          disableUserEngagementTracking: true,
        });
      } catch {
        // The original error can carry the address; keep the message free of it and of the code.
        throw new Error("the email service did not accept the message");
      }
    },
  };
}
