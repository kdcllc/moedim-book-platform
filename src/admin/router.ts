// Hash router of the admin page: pure route parsing plus the mounting of view modules.
import { errorBox, resetRegions, setActiveContext, type ViewContext, type ViewModule } from "./ui";

export type ViewId = "overview" | "people" | "orders" | "books" | "support" | "settings" | "notfound";
const KNOWN: ViewId[] = ["overview", "people", "orders", "books", "support", "settings"];

export interface Route {
  view: ViewId;
  params: string[];
  query: URLSearchParams;
}

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function parseRoute(hash: string): Route {
  let h = hash.startsWith("#") ? hash.slice(1) : hash;
  const q = h.indexOf("?");
  const query = new URLSearchParams(q >= 0 ? h.slice(q + 1) : "");
  if (q >= 0) h = h.slice(0, q);
  const parts = h.split("/").filter((p) => p !== "");
  if (!parts.length) return { view: "overview", params: [], query };
  const name = decode(parts[0] ?? "");
  const view = (KNOWN as string[]).includes(name) ? (name as ViewId) : "notfound";
  return { view, params: view === "notfound" ? [] : parts.slice(1).map(decode), query };
}

/** The hash of a route; params are percent-encoded. */
export function hrefOf(view: ViewId, ...params: string[]): string {
  return ["#" + view, ...params.map(encodeURIComponent)].join("/");
}

export interface RouterOptions {
  root: HTMLElement;
  errHolder: HTMLElement;
  views: Record<Exclude<ViewId, "notfound">, ViewModule>;
  base: Omit<ViewContext, "root" | "query" | "showError">;
  onRoute?: (route: Route) => void;
}

/** Starts listening to `hashchange` and mounts the current route. */
export function startRouter(opts: RouterOptions): void {
  const { root, errHolder } = opts;
  let current: ViewModule | null = null;
  let token = 0;
  let first = true;
  const showError = (err: unknown | null): void => {
    if (!err) {
      errHolder.replaceChildren();
      return;
    }
    const box = errorBox(err);
    errHolder.replaceChildren(box);
    box.focus();
    box.scrollIntoView?.({ block: "center" });
  };
  async function render(): Promise<void> {
    const mine = ++token;
    const route = parseRoute(location.hash);
    current?.unmount?.();
    current = null;
    resetRegions();
    showError(null);
    root.replaceChildren();
    opts.onRoute?.(route);
    const ctx: ViewContext = { ...opts.base, root, query: route.query, showError };
    setActiveContext(ctx);
    const mod = route.view === "notfound" ? notFound : opts.views[route.view];
    current = mod;
    try {
      await mod.mount(ctx, route.params);
    } catch (e) {
      if (mine === token) showError(e);
    }
    if (mine !== token) return;
    if (!first && !root.contains(document.activeElement) && !errHolder.contains(document.activeElement)) {
      const title = root.querySelector<HTMLElement>("h2");
      title?.setAttribute("tabindex", "-1");
      title?.focus({ preventScroll: true });
    }
    first = false;
  }
  const notFound: ViewModule = {
    mount(ctx) {
      const a = document.createElement("a");
      a.href = hrefOf("overview");
      a.textContent = "Go to Overview";
      const h2 = document.createElement("h2");
      h2.textContent = "Page not found";
      const p = document.createElement("p");
      p.append(a);
      ctx.root.append(h2, p);
    },
  };
  window.addEventListener("hashchange", () => void render());
  void render();
}
