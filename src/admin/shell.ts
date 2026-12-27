// The admin page frame: skip link, site header (with the phone menu button), sidebar nav, main region.
import { siteHeader } from "../shared/site-header";
import { h } from "./ui";

export interface Shell {
  root: HTMLElement;
  errHolder: HTMLElement;
  say(msg: string): void;
  /** A success notice above the view title; "" clears it. */
  notice(msg: string): void;
  showNav(): void;
  setBadge(view: string, n: number): void;
  setActive(view: string): void;
}

const NAV_ITEMS: { id: string; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "people", label: "People" },
  { id: "orders", label: "Orders" },
  { id: "books", label: "Books" },
  { id: "support", label: "Support" },
  { id: "waitlist", label: "Waiting list" },
  { id: "settings", label: "Settings" },
];

/**
 * Draws the frame; the nav and menu button stay hidden until `showNav` (only admins get them). `isAdmin` answers the
 * header's account menu from the page's own admin check, so the API is asked once.
 */
export function buildShell(app: HTMLElement, isAdmin: Promise<boolean>): Shell {
  const status = h("div", { class: "adm-status", role: "status", "aria-live": "polite" });
  // Always in the page so it is announced; it is a status only while it has words.
  const done = h("p", { class: "adm-notice", "aria-live": "polite" });
  const notice = (m: string): void => {
    if (m) done.setAttribute("role", "status");
    else done.removeAttribute("role");
    done.textContent = m;
  };
  let activeView = "";
  const errHolder = h("div", {});
  const root = h("div", { class: "view" });
  const main = h("main", { id: "main", tabindex: "-1", class: "shell-main" }, [status, errHolder, done, root]);
  const links = new Map<string, HTMLAnchorElement>();
  const badges = new Map<string, HTMLElement>();
  const nav = h("nav", { id: "admin-nav", class: "shell-nav", "aria-label": "Admin" });
  nav.hidden = true;
  const list = h("ul", {});
  for (const it of NAV_ITEMS) {
    const a = h("a", { href: `#${it.id}` }, it.label);
    const b = h("span", { class: "nav-badge" });
    b.hidden = true;
    links.set(it.id, a);
    badges.set(it.id, b);
    list.append(h("li", {}, [a, b]));
  }
  nav.append(list);
  const menu = h(
    "button",
    { type: "button", class: "btn menu-btn", "aria-expanded": "false", "aria-controls": "admin-nav" },
    "Menu",
  );
  menu.hidden = true;
  const closeMenu = (): void => {
    nav.classList.remove("open");
    menu.setAttribute("aria-expanded", "false");
  };
  menu.addEventListener("click", () => {
    const open = !nav.classList.contains("open");
    nav.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && nav.classList.contains("open")) {
      closeMenu();
      menu.focus();
    }
  });
  const side = h("div", { class: "shell-side" }, [h("h1", {}, "Admin: family book preview"), nav]);
  const skip = h("a", { class: "skip-link", href: "#main" }, "Skip to main content");
  skip.addEventListener("click", (ev) => {
    ev.preventDefault();
    main.focus();
  });
  const header = siteHeader({
    current: "admin",
    signIn: false,
    lead: menu,
    fetchFn: async () => new Response(null, { status: (await isAdmin) ? 204 : 404 }),
  });
  app.replaceChildren(skip, header.root, side, main);
  return {
    root,
    errHolder,
    say: (m) => {
      status.textContent = m;
    },
    notice,
    showNav() {
      nav.hidden = false;
      menu.hidden = false;
    },
    setBadge(view, n) {
      const b = badges.get(view);
      if (!b) return;
      b.hidden = n <= 0;
      b.textContent = String(n);
      b.setAttribute("aria-label", `${n} unread`);
    },
    setActive(view) {
      if (view !== activeView) notice("");
      activeView = view;
      for (const [id, a] of links) {
        if (id === view) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      }
      closeMenu();
    },
  };
}
