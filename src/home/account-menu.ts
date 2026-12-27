// The home page's account control: "Sign in" when nobody is signed in, else a menu with the person's name, their
// books, "About you", the admin page (admins only) and "Sign out".

import { signInPageHref, signOut } from "../create/account";
import type { AuthMeView } from "../create/api-types";
import { make } from "../library/list";

function item(text: string, href: string): HTMLLIElement {
  const li = make("li", "home-menu-item");
  const a = make("a", "home-menu-link", text);
  a.href = href;
  li.append(a);
  return li;
}

/** The first letter of the name (or the email), for the round badge. */
function initialOf(me: AuthMeView): string {
  const source = me.profile?.name?.trim() || me.email;
  return (source.match(/\p{L}|\p{N}/u)?.[0] ?? "?").toUpperCase();
}

/** True when GET /api/admin/me answers: the API gives non-admins 404. */
async function isAdmin(fetchFn: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchFn("/api/admin/me", {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function signInLink(): HTMLAnchorElement {
  const a = make("a", "home-signin", "Sign in");
  a.href = signInPageHref("/");
  return a;
}

/** The menu for a signed-in person. A <details> disclosure: keyboard and screen readers work without script. */
export function accountMenu(me: AuthMeView, fetchFn: typeof fetch = (...args) => fetch(...args)): HTMLElement {
  const name = me.profile?.name?.trim() ?? "";
  const box = make("details", "home-account");
  const summary = make("summary", "home-account-button");
  summary.setAttribute("aria-label", `Account: ${name || me.email}`);
  const badge = make("span", "home-avatar", initialOf(me));
  badge.setAttribute("aria-hidden", "true");
  const label = make("span", "home-account-name", name || "Account");
  label.setAttribute("aria-hidden", "true");
  summary.append(badge, label);

  const panel = make("div", "home-menu");
  const who = make("p", "home-menu-who");
  if (name) who.append(make("strong", "", name), make("span", "", me.email));
  else who.append(make("span", "", `Signed in as ${me.email}`));

  const list = make("ul", "home-menu-list");
  list.append(item("My family books", "/create.html"), item("About you", "/sign-in.html?about=1"));
  void isAdmin(fetchFn).then((admin) => {
    if (admin) list.append(item("Admin", "/admin.html"));
  });

  const out = make("button", "home-menu-signout", "Sign out");
  out.type = "button";
  out.addEventListener("click", () => {
    out.disabled = true;
    out.textContent = "Signing out…";
    void signOut().then(() => location.assign("/signed-out.html"));
  });
  panel.append(who, list, out);
  box.append(summary, panel);

  // Close on Escape (focus back to the button) and on a click outside.
  box.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && box.open) {
      box.open = false;
      summary.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (box.open && !box.contains(event.target as Node)) box.open = false;
  });
  return box;
}
