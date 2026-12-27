// The site header: logo, main links, the Theme control and the account menu (or "Sign in").

import { loadMe } from "../create/account";
import type { AuthMeView } from "../create/api-types";
import { el } from "../dom";
import { accountMenu, signInLink } from "./account-menu";
import { mountThemeToggle } from "./theme";
import "./site-header.css";

type SitePage = "home" | "library" | "create" | "admin";

export interface SiteHeaderOptions {
  current?: SitePage; // matching nav link gets aria-current="page"
  loadMe?: () => Promise<AuthMeView | null>; // default: loadMe() from src/create/account
  signIn?: boolean; // show "Sign in" when nobody is signed in (default true)
  lead?: HTMLElement; // optional control placed before the logo (admin's Menu button)
  fetchFn?: typeof fetch; // passed to accountMenu for the admin check
}

interface SiteHeader {
  root: HTMLElement;
  ready: Promise<AuthMeView | null>;
}

export function siteHeader(options: SiteHeaderOptions = {}): SiteHeader {
  const { current, signIn = true, lead, fetchFn } = options;
  const load = options.loadMe ?? (() => loadMe());

  const navLink = (page: SitePage, text: string, href: string): HTMLAnchorElement => {
    const a = el("a", "site-link", text);
    a.href = href;
    if (current === page) a.setAttribute("aria-current", "page");
    return a;
  };

  const logoLink = el("a", "site-logo-link");
  logoLink.href = "/";
  logoLink.setAttribute("aria-label", "moedim.dev books, home");
  logoLink.setAttribute("translate", "no");
  const logo = el("img", "site-logo");
  logo.src = "/brand/logo.svg";
  logo.alt = "";
  logo.width = 228;
  logo.height = 64;
  logoLink.append(logo);

  const nav = el("nav", "site-nav");
  nav.setAttribute("aria-label", "Site");
  nav.append(navLink("library", "Library", "/library.html"));

  const account = el("div", "site-account-slot");
  const tools = el("div", "site-tools");
  tools.append(mountThemeToggle(), account);

  const inner = el("div", "site-head-inner");
  if (lead) inner.append(lead);
  inner.append(logoLink, nav, tools);
  const root = el("header", "site-head");
  root.append(inner);

  // A sign-in check that fails counts as nobody signed in.
  const ready = Promise.resolve()
    .then(load)
    .catch(() => null)
    .then((me) => {
      if (me) {
        nav.append(navLink("create", "Make a book", "/create.html"));
        try {
          account.append(accountMenu(me, fetchFn));
        } catch (error) {
          console.error("The account menu could not be drawn", error); // the slot stays empty
        }
      } else if (signIn) {
        account.append(signInLink());
      }
      return me;
    });

  return { root, ready };
}
