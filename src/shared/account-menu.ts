// The site's account control: "Sign in" when nobody is signed in, else a menu with the person's name, their books,
// "About you", the admin page (admins only) and "Sign out".

import { signInPageHref, signOut } from "../create/account";
import type { AuthMeView } from "../create/api-types";
import { el } from "../dom";

function item(text: string, href: string): HTMLLIElement {
  const li = el("li", "site-menu-item");
  const a = el("a", "site-menu-link", text);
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

export function signInLink(next = "/"): HTMLAnchorElement {
  const a = el("a", "site-signin", "Sign in");
  a.href = signInPageHref(next);
  return a;
}

/** The menu for a signed-in person. A <details> disclosure: keyboard and screen readers work without script. */
export function accountMenu(me: AuthMeView, fetchFn: typeof fetch = (...args) => fetch(...args)): HTMLElement {
  const name = me.profile?.name?.trim() ?? "";
  const box = el("details", "site-account");
  const summary = el("summary", "site-account-button");
  summary.setAttribute("aria-label", name ? `${name}, account menu` : `Account menu, ${me.email}`);
  const badge = el("span", "site-avatar");
  badge.dataset.initial = initialOf(me); // drawn by CSS, so it stays out of the button's visible text
  badge.setAttribute("aria-hidden", "true");
  const label = el("span", "site-account-name", name || "Account");
  summary.append(badge, label);

  const panel = el("div", "site-menu");
  const who = el("p", "site-menu-who");
  if (name) who.append(el("strong", null, name), el("span", null, me.email));
  else who.append(el("span", null, `Signed in as ${me.email}`));

  const list = el("ul", "site-menu-list");
  list.append(item("My family books", "/create.html"), item("About you", "/sign-in.html?about=1"));
  void isAdmin(fetchFn).then((admin) => {
    if (admin) list.append(item("Admin", "/admin.html"));
  });

  const out = el("button", "site-menu-signout", "Sign out");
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
