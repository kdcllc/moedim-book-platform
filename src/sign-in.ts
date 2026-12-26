import "./create/create.css";
import { ABOUT_HEADING, ACCOUNT_POINTS, DETAILS_HEADING } from "./account-help";
import { loadMe, safeNext } from "./create/account";
import type { AuthMeView } from "./create/api-types";
import { profileForm } from "./create/profile-form";
import { el } from "./dom";
import { mountThemeToggle } from "./shared/theme";

// The site's own sign-in page: step 1 asks for an email and has the API email a code (/api/auth/start), step 2 takes
// that code (/api/auth/verify) and goes back to the page the person came from (?next=, same-origin paths only).
// A person with no name first fills "About you"; ?about=1 opens that form again later.
// The email and the code stay in this page's memory; nothing is stored.

type Step = "start" | "verify";

const NETWORK_ERROR = "We could not reach the site. Check your internet connection and try again.";
const OTHER_ERROR = "Something went wrong on our side. Please try again in a moment.";

/** One plain sentence for each answer the sign-in API can give; null status = the request never got an answer. */
function errorText(step: Step, status: number | null): string {
  if (status === null) return NETWORK_ERROR;
  switch (status) {
    case 400:
      return step === "start"
        ? "That does not look like an email address. Please check it and try again."
        : "That code is wrong or has expired. Check the 6 digits in the email, or send a new code.";
    case 429:
      return "Too many tries for now. Please wait a few minutes, then try again.";
    case 502:
      return "We could not send the email just now. Please try again in a moment.";
    case 503:
      return "Signing in is not available right now. Please try again later.";
    default:
      return OTHER_ERROR;
  }
}

function need<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} in sign-in.html`);
  return node as T;
}

const points = document.getElementById("account-points");
points?.replaceChildren(...ACCOUNT_POINTS.map((text) => el("li", null, text)));

const errorBox = need<HTMLDivElement>("signin-error");
const emailForm = need<HTMLFormElement>("email-form");
const emailInput = need<HTMLInputElement>("signin-email");
const websiteInput = need<HTMLInputElement>("signin-website");
const emailSubmit = need<HTMLButtonElement>("email-submit");
const codeForm = need<HTMLFormElement>("code-form");
const codeSent = need<HTMLParagraphElement>("code-sent");
const codeInput = need<HTMLInputElement>("signin-code");
const codeSubmit = need<HTMLButtonElement>("code-submit");
const resend = need<HTMLButtonElement>("code-resend");
const otherEmail = need<HTMLButtonElement>("code-other");

const heading = need<HTMLHeadingElement>("signin-heading");
document.getElementById("page-head")?.append(mountThemeToggle());

const params = new URLSearchParams(location.search);
const next = safeNext(params.get("next"));
const about = params.get("about") === "1";
let email = "";
let busy = false;

function showError(message: string | null): void {
  errorBox.textContent = message ?? "";
  errorBox.hidden = !message;
  if (message) errorBox.focus();
}

function setBusy(on: boolean): void {
  busy = on;
  for (const b of [emailSubmit, codeSubmit, resend, otherEmail]) b.disabled = on;
}

/** POSTs JSON to a sign-in route; gives the status, or null when no answer came (offline, blocked). */
async function post(path: string, body: Record<string, unknown>): Promise<number | null> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(body),
    });
    return res.status;
  } catch {
    return null;
  }
}

function showCodeStep(message: string): void {
  codeSent.textContent = message;
  emailForm.hidden = true;
  codeForm.hidden = false;
  codeInput.focus();
}

function showEmailStep(): void {
  email = "";
  codeInput.value = "";
  codeSent.textContent = "";
  codeForm.hidden = true;
  emailForm.hidden = false;
  showError(null);
  emailInput.focus();
}

/** Asks the API to email a code; true when it was sent (202). Shows the error otherwise. */
async function sendCode(address: string): Promise<boolean> {
  setBusy(true);
  const status = await post("/api/auth/start", { email: address, website: websiteInput.value });
  setBusy(false);
  if (status === 202) return true;
  showError(errorText("start", status));
  return false;
}

emailForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (busy) return;
  const address = emailInput.value.trim();
  if (!address || !emailInput.checkValidity()) {
    showError(errorText("start", 400));
    return;
  }
  showError(null);
  void sendCode(address).then((sent) => {
    if (!sent) return;
    email = address;
    showCodeStep(`We sent a 6-digit code to ${email}.`);
  });
});

codeForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (busy || !email) return;
  const code = codeInput.value.trim();
  if (!/^\d{6}$/.test(code)) {
    showError("Enter the 6 digits from the email.");
    return;
  }
  showError(null);
  setBusy(true);
  void post("/api/auth/verify", { email, code }).then(async (status) => {
    if (status === 200) {
      const me = await loadMe();
      if (me && (me.needsProfile || about)) showProfile(me);
      else location.replace(next);
      return;
    }
    setBusy(false);
    showError(errorText("verify", status));
  });
});

/** Replaces the sign-in steps with the "About you" form. */
function showProfile(me: AuthMeView): void {
  const first = me.needsProfile;
  heading.textContent = first ? ABOUT_HEADING : DETAILS_HEADING;
  document.title = heading.textContent;
  points?.remove();
  emailForm.hidden = true;
  codeForm.hidden = true;
  showError(null);
  codeForm.after(
    profileForm({
      profile: me.profile,
      submitLabel: first ? "Save and continue" : "Save",
      showError,
      onSaved: () => location.replace(next),
    }),
  );
  heading.focus();
}

// "Your details": signed in goes straight to the form, signed out signs in first.
if (about) {
  emailForm.hidden = true;
  void loadMe().then((me) => {
    if (me) showProfile(me);
    else emailForm.hidden = false;
  });
}

resend.addEventListener("click", () => {
  if (busy || !email) return;
  showError(null);
  void sendCode(email).then((sent) => {
    if (!sent) return;
    codeInput.value = "";
    showCodeStep(`We sent a new 6-digit code to ${email}. Use the newest one.`);
  });
});

otherEmail.addEventListener("click", () => {
  if (busy) return;
  showEmailStep();
});
