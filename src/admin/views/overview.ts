// Overview (`#overview`): counts and shortcuts from the admin data (docs/family-book/admin-design.md).
import type { AdminOrder, AdminPerson, AdminSupportThreadSummary, CatalogEntryView } from "../../create/api-types";
import { adminApi } from "../api";
import { button, h, loadingState, pageHeader, usd, type ViewContext, type ViewModule } from "../ui";
import { orderBucket } from "./orders";
import "./overview.css";

export interface OverviewInput {
  people: AdminPerson[] | null;
  orders: AdminOrder[] | null;
  support: AdminSupportThreadSummary[] | null;
  catalog: CatalogEntryView[] | null;
}

export interface OverviewSummary {
  support: { open: number; unread: number } | null;
  orders: { progress: number; failed: number; total: number } | null;
  spend: { spentUsd: number; allowanceUsd: number } | null;
  books: { published: number; draft: number; hidden: number } | null;
}

export function summarize(input: OverviewInput): OverviewSummary {
  const { people, orders, support, catalog } = input;
  const openThreads = support?.filter((t) => t.status === "open");
  return {
    support: openThreads ? { open: openThreads.length, unread: openThreads.filter((t) => t.unread).length } : null,
    orders: orders
      ? {
          progress: orders.filter((o) => orderBucket(o) === "progress").length,
          failed: orders.filter((o) => orderBucket(o) === "failed").length,
          total: orders.length,
        }
      : null,
    spend: people
      ? {
          spentUsd: people.reduce((s, p) => s + (Number(p.spentUsd) || 0), 0),
          allowanceUsd: people.reduce((s, p) => s + (Number(p.capUsd) || 0), 0),
        }
      : null,
    books: catalog
      ? {
          published: catalog.filter((b) => b.status === "published").length,
          draft: catalog.filter((b) => b.status === "draft").length,
          hidden: catalog.filter((b) => b.status === "hidden").length,
        }
      : null,
  };
}

type Key = keyof OverviewInput;

const LOADERS: { [K in Key]: () => Promise<NonNullable<OverviewInput[K]>> } = {
  people: () => adminApi.people(),
  orders: () => adminApi.orders(),
  support: () => adminApi.listSupport(),
  catalog: async () => (await adminApi.listCatalog()).books,
};

let alive = false;

function mount(ctx: ViewContext): void {
  alive = true;
  const data: OverviewInput = { people: null, orders: null, support: null, catalog: null };
  const holders: Record<Key, HTMLElement> = {
    support: h("section", { class: "ov-card" }),
    orders: h("section", { class: "ov-card" }),
    people: h("section", { class: "ov-card" }),
    catalog: h("section", { class: "ov-card" }),
  };
  const grid = h("div", { class: "ov-grid" }, [holders.support, holders.orders, holders.people, holders.catalog]);

  const render = (key: Key, state: "loading" | "ready" | "failed"): void => {
    const holder = holders[key];
    holder.setAttribute("aria-busy", state === "loading" ? "true" : "false");
    if (state === "loading") {
      holder.replaceChildren(loadingState());
      return;
    }
    holder.replaceChildren(
      ...(state === "failed" ? failedBody(key, () => void load(key)) : cardBody(key, summarize(data))),
    );
  };

  async function load(key: Key): Promise<void> {
    render(key, "loading");
    try {
      (data as Record<Key, unknown>)[key] = await LOADERS[key]();
      if (alive) render(key, "ready");
    } catch {
      (data as Record<Key, unknown>)[key] = null;
      if (alive) render(key, "failed");
    }
  }

  ctx.root.replaceChildren(
    pageHeader("Overview", "Counts and shortcuts.", [
      button("New catalog book", () => ctx.navigate("#books/new"), { primary: true }),
    ]),
    grid,
  );
  for (const key of Object.keys(LOADERS) as Key[]) void load(key);
}

function unmount(): void {
  alive = false;
}

const TITLES: Record<Key, { title: string; href: string }> = {
  support: { title: "Support", href: "#support" },
  orders: { title: "Orders", href: "#orders" },
  people: { title: "Spend", href: "#people" },
  catalog: { title: "Books", href: "#books" },
};

function title(key: Key): HTMLElement {
  const { title: text, href } = TITLES[key];
  return h("h3", { class: "ov-title" }, h("a", { href }, text));
}

function stat(label: string, value: string | number, href?: string): HTMLElement {
  const num = h("span", { class: "ov-num" }, String(value));
  return h("div", { class: "ov-stat" }, [h("dt", {}, label), h("dd", {}, href ? h("a", { href }, num) : num)]);
}

function failedBody(key: Key, retry: () => void): HTMLElement[] {
  return [
    title(key),
    h("p", { class: "ov-failed" }, "Could not load"),
    button("Retry", retry, { ariaLabel: `Retry ${TITLES[key].title}` }),
  ];
}

function cardBody(key: Key, sum: OverviewSummary): HTMLElement[] {
  const dash = "—";
  if (key === "support") {
    const s = sum.support;
    return [
      title(key),
      h("dl", { class: "ov-stats" }, [stat("Open", s?.open ?? dash), stat("Unread", s?.unread ?? dash)]),
    ];
  }
  if (key === "orders") {
    const o = sum.orders;
    return [
      title(key),
      h("dl", { class: "ov-stats" }, [
        stat("In progress", o?.progress ?? dash, "#orders?state=progress"),
        stat("Failed", o?.failed ?? dash, "#orders?state=failed"),
        stat("Total", o?.total ?? dash),
      ]),
    ];
  }
  if (key === "people") {
    const s = sum.spend;
    const pct = s && s.allowanceUsd > 0 ? Math.min(100, Math.round((s.spentUsd / s.allowanceUsd) * 100)) : 0;
    const out = [
      title(key),
      h("dl", { class: "ov-stats" }, [
        stat("Spent", s ? usd(s.spentUsd) : dash),
        stat("Allowance", s ? usd(s.allowanceUsd) : dash),
      ]),
    ];
    if (s) {
      out.push(
        h("div", { class: "ov-meter-wrap" }, [
          h(
            "div",
            { class: "ov-meter", "aria-hidden": "true" },
            h("span", { class: "ov-meter-fill", style: `width: ${pct}%` }),
          ),
          h("p", { class: "ov-meter-text" }, `${pct}% of the allowance used`),
        ]),
      );
    }
    return out;
  }
  const b = sum.books;
  return [
    title(key),
    h("dl", { class: "ov-stats" }, [
      stat("Published", b?.published ?? dash),
      stat("Draft", b?.draft ?? dash),
      stat("Hidden", b?.hidden ?? dash),
    ]),
  ];
}

export const view: ViewModule = { mount, unmount };
