// The branded sign-in email: English only, inline styles, no images, no tracking.
import type { EmailMessage } from "./ports.js";

const TITLE = "The Story of Hanukkah";
const EXPIRY = "This code expires soon. If it stops working, ask for a new one.";
const IGNORE = "If you didn't ask for this code, you can ignore this email.";
const PUBLISHER = "moedim.dev";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function buildSignInEmail(to: string, code: string): EmailMessage {
  const subject = `Your sign-in code for ${TITLE}`;
  const text = [
    TITLE,
    "",
    "Your sign-in code:",
    code,
    "",
    EXPIRY,
    IGNORE,
    "",
    PUBLISHER,
    "",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f6f1e7;font-family:Georgia,'Times New Roman',serif;color:#2b2118;">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e4d9c3;border-radius:8px;padding:28px;">
<h1 style="margin:0 0 16px;font-size:22px;color:#1d3a6b;">${TITLE}</h1>
<p style="margin:0 0 8px;font-size:16px;">Your sign-in code${to ? ` for ${esc(to)}` : ""}:</p>
<p style="margin:0 0 20px;font-family:'Courier New',Courier,monospace;font-size:36px;letter-spacing:8px;font-weight:bold;color:#1d3a6b;">${esc(code)}</p>
<p style="margin:0 0 8px;font-size:15px;">${EXPIRY}</p>
<p style="margin:0 0 20px;font-size:15px;">${IGNORE}</p>
<p style="margin:0;font-size:13px;color:#7a6a55;"><a href="https://moedim.dev" style="color:#7a6a55;">${PUBLISHER}</a></p>
</div>
</body>
</html>
`;
  return { to, subject, html, text };
}
