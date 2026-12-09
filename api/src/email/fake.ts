// In-memory sender for local runs and tests. Never touches the network.
import type { EmailMessage, EmailSender } from "./ports.js";

export function createFakeEmailSender(): EmailSender & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    async send(message: EmailMessage): Promise<void> {
      sent.push(message);
    },
  };
}
