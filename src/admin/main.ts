// Admin portal for the hosted dev site: boots the account, the admin check and the router.
import "./admin.css";
import { loadAccount, signInPageHref, signOut } from "../create/account";
import { AdminApiError, adminApi } from "./api";
import { startRouter } from "./router";
import { buildShell } from "./shell";
import { button, h, type ViewContext } from "./ui";
import { view as books } from "./views/books";
import { view as orders } from "./views/orders";
import { view as overview } from "./views/overview";
import { view as people } from "./views/people";
import { view as settings } from "./views/settings";
import { view as support } from "./views/support";
import { view as waitlist } from "./views/waitlist";

/** The site's sign-in page; it returns to this page with its hash (a `#support/<tid>` deep link). */
const signInHref = (): string => signInPageHref(location.pathname + location.search + location.hash);

async function start(): Promise<void> {
  const shell = buildShell(document.getElementById("app") as HTMLElement);
  void loadAccount().then((email) => {
    if (!email) return;
    const out = button("Sign out", () => {
      out.disabled = true;
      void signOut().then(() => location.assign("/signed-out.html"));
    });
    out.className = "signout-link";
    shell.account.replaceChildren(h("span", {}, `Signed in as ${email}`), out);
    shell.account.hidden = false;
  });
  shell.say("Loading…");
  let me: ViewContext["me"];
  try {
    me = await adminApi.me();
  } catch (e) {
    shell.say("");
    if (e instanceof AdminApiError && e.status === 404) {
      shell.root.replaceChildren(
        h("div", { class: "adm-section" }, [
          h("p", {}, "This page is for the site's admins."),
          h("p", {}, h("a", { class: "adm-link", href: "/create.html" }, "Go to the book maker")),
        ]),
      );
      return;
    }
    if (e instanceof AdminApiError && e.status === 401) {
      shell.root.replaceChildren(
        h("div", { class: "error-box", role: "alert" }, [
          h("h2", { tabindex: "-1" }, "Please sign in"),
          h("p", {}, h("a", { class: "adm-link", href: signInHref() }, "Sign in")),
        ]),
      );
      return;
    }
    const text = e instanceof Error ? e.message : "Something went wrong.";
    shell.errHolder.replaceChildren(h("div", { class: "error-box", role: "alert" }, h("p", {}, text)));
    return;
  }
  shell.showNav();
  shell.say(`Signed in as an admin${me.owner ? " (owner)" : ""}.`);
  void adminApi
    .listSupport()
    .then((list) => shell.setBadge("support", list.filter((t) => t.unread).length))
    .catch(() => {});
  startRouter({
    root: shell.root,
    errHolder: shell.errHolder,
    views: { overview, people, orders, books, support, waitlist, settings },
    base: {
      me,
      say: shell.notice,
      navigate: (hash) => {
        location.hash = hash;
      },
      setBadge: shell.setBadge,
    },
    onRoute: (r) => shell.setActive(r.view === "notfound" ? "" : r.view),
  });
}

void start();
