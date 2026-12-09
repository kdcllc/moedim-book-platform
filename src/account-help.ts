import { el } from "./dom";

/** Wording shared by the public sign-in page, the wizard's sign-in panel and the reader's sign-in notice. */
export const ACCOUNT_HEADING = "Sign in or create a free account to make your book";

export const ACCOUNT_POINTS: readonly string[] = [
  "Use any email address you already have — Gmail, Outlook, Proton, iCloud, work or school all work.",
  "There is no password. We email you a short code each time you sign in.",
  "New here? On the next page choose “No account? Create one”, then enter your email.",
  "Can't find the code? Look in your Spam or Junk folder.",
];

export const READER_SIGNIN_POINTS: readonly string[] = [
  "Sign in with the email you used to make this book.",
  "Can't find the code? Look in your Spam or Junk folder.",
];

function pointList(className: string, points: readonly string[]): HTMLUListElement {
  const list = el("ul", className);
  for (const text of points) list.append(el("li", null, text));
  return list;
}

/** The points and the two sign-in buttons. Both go to the same sign-in route; new people choose "Create one" there. */
export function accountHelp(signInHref: string): HTMLElement {
  const box = el("div", "account-help");
  const create = el("a", "signin-btn signin-create", "Create a free account");
  create.href = signInHref;
  const signIn = el("a", "signin-btn signin-link", "I already have an account — Sign in");
  signIn.href = signInHref;
  const actions = el("p", "account-actions");
  actions.append(create, signIn);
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
