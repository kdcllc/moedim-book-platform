import { el } from "./dom";

/** Wording shared by the public sign-in page, the wizard's sign-in panel and the reader's sign-in notice. */
export const ACCOUNT_HEADING = "Sign in or create a free account to make your book";

export const ACCOUNT_POINTS: readonly string[] = [
  "Use any email address you already have — Gmail, Outlook, Proton, iCloud, work or school all work.",
  "There is no password. We email you a 6-digit code each time you sign in.",
  "New here? Just enter your email. Your free account is made the first time you sign in.",
  "Can't find the code? Look in your Spam or Junk folder.",
];

/** The "About you" form of the sign-in page, and the wizard's link back to it. */
export const ABOUT_HEADING = "About you";
export const DETAILS_HEADING = "Your details";
export const DETAILS_HREF = "/sign-in.html?about=1&next=/create.html";
export const ABOUT_RETRY = "We could not save that just now. Please try again in a moment.";

export const READER_SIGNIN_POINTS: readonly string[] = [
  "Sign in with the email you used to make this book.",
  "Can't find the code? Look in your Spam or Junk folder.",
];

function pointList(className: string, points: readonly string[]): HTMLUListElement {
  const list = el("ul", className);
  for (const text of points) list.append(el("li", null, text));
  return list;
}

/** The points and one sign-in button: the same page signs people in and, the first time, makes their account. */
export function accountHelp(signInHref: string): HTMLElement {
  const box = el("div", "account-help");
  const signIn = el("a", "signin-btn signin-create", "Sign in or create a free account");
  signIn.href = signInHref;
  const actions = el("p", "account-actions");
  actions.append(signIn);
  box.append(pointList("account-points", ACCOUNT_POINTS), actions);
  return box;
}

/** The returning-reader version for a private book link: no "create one", a new account cannot open another family's book. */
export function readerSignInHelp(signInHref: string): HTMLElement {
  const box = el("div", "reader-signin-help");
  const link = el("a", "notice-btn", "Sign in");
  link.href = signInHref;
  const actions = el("p", "notice-links");
  actions.append(link);
  box.append(pointList("reader-signin-points", READER_SIGNIN_POINTS), actions);
  return box;
}
