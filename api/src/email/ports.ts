// Contract of the shared email sender (ACS Email or the in-memory fake): sign-in codes and support notices.
// The settings are read by readSupportEmailSettings (./support.ts). Fields may gain optional members only.

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Throws on failure. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export interface EmailSettings {
  mode: "acs" | "fake";
  /** null in fake mode. */
  acsEndpoint: string | null;
  sender: string;
}
