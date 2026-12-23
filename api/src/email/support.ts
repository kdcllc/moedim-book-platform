// Support-message notices: settings, sender and the two fixed emails. A notice holds a fixed sentence and, when
// SITE_URL is set, a link; it never holds message text, subject, names or addresses other than the recipient.
import { createEmailSender } from "./index.js";
import type { EmailMessage, EmailSender, EmailSettings } from "./ports.js";

type Env = Record<string, string | undefined>;

/** The shared sender's settings (the same reader serves sign-in codes and support notices). */
export type SupportEmailSettings = EmailSettings;

/** Null when EMAIL_MODE is unset or unknown, EMAIL_SENDER is missing, or acs mode has no ACS_ENDPOINT. */
export function readSupportEmailSettings(env: Env): SupportEmailSettings | null {
  const mode = env.EMAIL_MODE;
  if (mode !== "acs" && mode !== "fake") return null;
  const sender = env.EMAIL_SENDER;
  if (!sender) return null;
  if (mode === "acs") {
    if (!env.ACS_ENDPOINT) return null;
    return { mode, acsEndpoint: env.ACS_ENDPOINT, sender };
  }
  return { mode, acsEndpoint: null, sender };
}

/** The sender for support notices, or undefined when the email settings are off or incomplete. */
export function supportEmailSender(env: Env): EmailSender | undefined {
  const s = readSupportEmailSettings(env);
  if (!s) return undefined;
  return createEmailSender(s, env);
}

/** SITE_URL without trailing slashes; "" and whitespace count as unset (null). */
export function siteUrlOf(env: Env): string | null {
  const v = (env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  return v ? v : null;
}

/** The title of the Hanukkah book. */
export const HANUKKAH_TITLE = "The Story of Hanukkah";
/** The heading when the order's book is not known: never a wrong title. */
const NEUTRAL_TITLE = "Your family book";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function build(
  to: string,
  subject: string,
  sentence: string,
  linkText: string,
  link: string | null,
  bookTitle: string | null,
): EmailMessage {
  const heading = bookTitle?.trim() || NEUTRAL_TITLE;
  const text = [heading, "", sentence, ...(link ? ["", `${linkText}: ${link}`] : []), ""].join("\n");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f6f1e7;font-family:Georgia,'Times New Roman',serif;color:#2b2118;">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e4d9c3;border-radius:8px;padding:28px;">
<h1 style="margin:0 0 16px;font-size:22px;color:#1d3a6b;">${esc(heading)}</h1>
<p style="margin:0 0 16px;font-size:16px;">${esc(sentence)}</p>
${link ? `<p style="margin:0;font-size:16px;"><a href="${esc(link)}" style="color:#1d3a6b;">${esc(linkText)}</a></p>\n` : ""}</div>
</body>
</html>
`;
  return { to, subject, html, text };
}

/** To an admin: a customer wrote. `site` is the cleaned SITE_URL or null; `bookTitle` is the title of the order's book (Hanukkah's when not given, neutral wording when null). */
export function buildAdminNotice(
  to: string,
  tid: string,
  site: string | null,
  bookTitle: string | null = HANUKKAH_TITLE,
): EmailMessage {
  return build(
    to,
    "New support message",
    "A customer wrote a new support message.",
    "Open the support inbox",
    site ? `${site}/admin.html#support/${tid}` : null,
    bookTitle,
  );
}

/** To the customer: support replied. */
export function buildCustomerNotice(
  to: string,
  tid: string,
  site: string | null,
  bookTitle: string | null = HANUKKAH_TITLE,
): EmailMessage {
  return build(
    to,
    "You have a reply from support",
    "Support has replied to your message.",
    "Read the reply",
    site ? `${site}/create.html#support/${tid}` : null,
    bookTitle,
  );
}
