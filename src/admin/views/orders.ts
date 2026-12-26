// Orders (`#orders`, `#orders/<orderId>`): read-only list of family-book orders and one order's timeline and costs.
import { type AdminCost, type AdminOrder, WIZARD_STEPS } from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import { hrefOf } from "../router";
import {
  type BadgeVariant,
  badge,
  button,
  confirmDelete,
  emptyState,
  errorBox,
  h,
  head,
  loadingState,
  pageHeader,
  row,
  tableWrap,
  usd,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./orders.css";

export type OrderBucket = "progress" | "failed" | "finished" | "deleted";
export type StepState = "done" | "current" | "todo";

const BUCKETS: OrderBucket[] = ["progress", "failed", "finished", "deleted"];
const FILTERS: { id: OrderBucket | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "progress", label: "In progress" },
  { id: "failed", label: "Failed" },
  { id: "finished", label: "Finished" },
  { id: "deleted", label: "Deleted" },
];

/** The frozen order buckets of admin-design.md (Status badges). */
export function orderBucket(o: Pick<AdminOrder, "deleted" | "runState">): OrderBucket {
  if (o.deleted) return "deleted";
  if (o.runState === "failed") return "failed";
  if (o.runState === "done") return "finished";
  return "progress";
}

/** Keeps the orders in `bucket` (null = all) whose owner email, owner id or order id contains `query`. */
export function filterOrders(orders: AdminOrder[], bucket: OrderBucket | null, query: string): AdminOrder[] {
  const q = query.trim().toLowerCase();
  return orders.filter((o) => {
    if (bucket && orderBucket(o) !== bucket) return false;
    if (!q) return true;
    return [o.ownerEmail ?? "", o.ownerId, o.orderId].some((s) => s.toLowerCase().includes(q));
  });
}

/** Per-step state of the wizard timeline; an unknown step leaves every step "todo". The view shows the run state on the current step. */
export function timeline(step: string, _runState?: string): { step: string; state: StepState }[] {
  const at = (WIZARD_STEPS as readonly string[]).indexOf(step);
  return WIZARD_STEPS.map((s, i) => ({
    step: s,
    state: at < 0 ? "todo" : i < at ? "done" : i === at ? "current" : "todo",
  }));
}

const RUN: Record<string, { label: string; variant: BadgeVariant }> = {
  idle: { label: "Not started", variant: "neutral" },
  running: { label: "Running", variant: "info" },
  stopped: { label: "Stopped", variant: "warning" },
  failed: { label: "Failed", variant: "danger" },
  done: { label: "Finished", variant: "success" },
};

function statusBadge(o: { deleted: boolean; runState: string }): HTMLElement {
  if (o.deleted) return badge("Deleted", "neutral");
  const r = RUN[o.runState] ?? { label: o.runState, variant: "neutral" as BadgeVariant };
  return badge(r.label, r.variant);
}

const parseBucket = (raw: string | null): OrderBucket | null =>
  raw && (BUCKETS as string[]).includes(raw) ? (raw as OrderBucket) : null;

function ownerLink(o: AdminOrder): HTMLElement {
  const who = o.ownerEmail || o.ownerId;
  return h("a", { href: hrefOf("people", o.ownerId), title: who }, who);
}

function retryBox(err: unknown, retry: () => void): HTMLElement {
  const box = errorBox(err);
  box.append(button("Retry", retry));
  return box;
}

function shortWhen(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return when(iso);
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** "Delete order" for an order that is not deleted; while its run goes it is disabled and says why. */
function deleteControl(ctx: ViewContext, o: AdminOrder, done: () => void): HTMLElement | null {
  if (o.deleted) return null;
  const btn = button("Delete order", () => askDelete(ctx, o, done), { ariaLabel: `Delete order ${o.orderId}` });
  btn.classList.add("danger");
  if (o.runState !== "running") return btn;
  btn.disabled = true;
  const why = h("span", { class: "step-note", id: `del-why-${o.orderId}` }, "Not while it is running.");
  btn.setAttribute("aria-describedby", why.id);
  return h("span", { class: "order-delete" }, [btn, why]);
}

function askDelete(ctx: ViewContext, o: AdminOrder, done: () => void): void {
  // A finished book (or one that has a PDF) asks for its id as well.
  const finished = o.runState === "done" || !!o.pdfUrl;
  confirmDelete(ctx.root, {
    title: `Delete order ${o.orderId}`,
    body: [
      h(
        "p",
        {},
        finished
          ? "Delete this finished book? Its photos, pictures, PDF and share link are removed. This cannot be undone."
          : "Delete this unfinished order? Its photos and pictures are removed. This cannot be undone.",
      ),
    ],
    typed: finished
      ? { label: `Type the order id (${o.orderId}) to confirm`, matches: (v) => v.trim() === o.orderId }
      : undefined,
    run: () => adminApi.deleteOrder(o.orderId),
    errorText: (e) =>
      e instanceof AdminApiError && e.status === 409 ? "This book is being made. Try again when it finishes." : null,
    done: () => {
      ctx.say("Order deleted.");
      done();
    },
  });
}

function listTable(rows: AdminOrder[], control: (o: AdminOrder) => HTMLElement | null): HTMLElement {
  const table = h("table", { class: "adm-table" }, [
    h("caption", { class: "visually-hidden" }, "Family-book orders"),
    head(["Order", "Owner", "Book", "Status", "Step", "Spend vs cap", "Updated", "Actions"], [5]),
    h(
      "tbody",
      {},
      rows.map((o) =>
        row(
          [
            h("a", { href: hrefOf("orders", o.orderId), title: o.orderId }, o.orderId),
            ownerLink(o),
            o.deleted ? "" : o.baseBook,
            statusBadge(o),
            o.step,
            `${usd(o.spentUsd)} of ${usd(o.capUsd)}`,
            shortWhen(o.updatedAt),
            control(o),
          ],
          { 5: "num nowrap", 6: "nowrap" },
        ),
      ),
    ),
  ]);
  return tableWrap("Orders table", table);
}

async function mountList(ctx: ViewContext): Promise<void> {
  const { root } = ctx;
  root.replaceChildren(pageHeader("Orders"), loadingState());
  let orders: AdminOrder[];
  try {
    orders = await adminApi.orders();
  } catch (e) {
    root.replaceChildren(
      pageHeader("Orders"),
      retryBox(e, () => void mountList(ctx)),
    );
    return;
  }
  let bucket = parseBucket(ctx.query.get("state"));
  let text = "";
  const result = h("div", { class: "orders-result" });
  const chips = h("div", { class: "chips", role: "radiogroup", "aria-label": "Show" });
  const search = h("input", { type: "search", id: "orders-search", class: "orders-search" });
  const count = h("p", { class: "lead" });

  function draw(): void {
    const rows = filterOrders(orders, bucket, text);
    count.textContent = `${orders.length} order${orders.length === 1 ? "" : "s"}`;
    if (!orders.length) result.replaceChildren(emptyState("No family books yet"));
    else if (!rows.length) result.replaceChildren(emptyState("No orders match this filter."));
    else result.replaceChildren(listTable(rows, (o) => deleteControl(ctx, o, () => void reload())));
    chips.replaceChildren(
      ...FILTERS.map((f) => {
        const on = (f.id === "all" ? null : f.id) === bucket;
        return h(
          "button",
          {
            type: "button",
            class: `chip${on ? " on" : ""}`,
            role: "radio",
            "aria-checked": on ? "true" : "false",
            onclick: () => {
              bucket = f.id === "all" ? null : f.id;
              history.replaceState(null, "", bucket ? `#orders?state=${bucket}` : "#orders");
              draw();
            },
          },
          f.label,
        );
      }),
    );
  }
  /** After a delete: fresh rows with the same filter and search. */
  async function reload(): Promise<void> {
    try {
      orders = await adminApi.orders();
    } catch (e) {
      result.replaceChildren(retryBox(e, () => void reload()));
      return;
    }
    draw();
    root.querySelector<HTMLElement>("h2")?.focus();
  }
  search.addEventListener("input", () => {
    text = search.value;
    draw();
  });
  draw();
  root.replaceChildren(
    pageHeader("Orders"),
    count,
    h("div", { class: "orders-controls" }, [
      chips,
      h("div", { class: "orders-search-field" }, [h("label", { for: "orders-search" }, "Search orders"), search]),
    ]),
    result,
  );
}

function timelineList(o: AdminOrder): HTMLElement {
  return h(
    "ol",
    { class: "order-timeline", "aria-label": "Steps of this order" },
    timeline(o.step, o.runState).map((t) =>
      h("li", { class: t.state, "aria-current": t.state === "current" ? "step" : null }, [
        h("span", { class: "step-name" }, t.step),
        t.state === "done" ? h("span", { class: "step-note" }, " done") : null,
        t.state === "current" ? h("span", { class: "step-note" }, " current") : null,
        t.state === "current" ? statusBadge(o) : null,
      ]),
    ),
  );
}

function costTable(orderId: string, costs: AdminCost[]): HTMLElement {
  if (!costs.length) return emptyState("No calls logged for this book.");
  const total = costs.reduce((sum, c) => sum + c.usd, 0);
  const table = h("table", { class: "adm-table" }, [
    h("caption", { class: "visually-hidden" }, `Cost log of ${orderId}`),
    head(["When", "Kind", "Model", "Result", "Cost"], [4]),
    h(
      "tbody",
      {},
      costs.map((c) =>
        row([when(c.at), c.kind, c.model ?? "", c.outcome, usd(c.usd, 4)], { 0: "nowrap", 4: "num nowrap" }),
      ),
    ),
    h("tfoot", {}, row(["Total", "", "", "", usd(total, 4)], { 4: "num nowrap" })),
  ]);
  return tableWrap(`Cost log of ${orderId}`, table);
}

async function mountDetail(ctx: ViewContext, orderId: string): Promise<void> {
  const { root } = ctx;
  root.replaceChildren(pageHeader(`Order ${orderId}`), loadingState());
  let order: AdminOrder | undefined;
  try {
    order = (await adminApi.orders()).find((o) => o.orderId === orderId);
  } catch (e) {
    root.replaceChildren(
      pageHeader(`Order ${orderId}`),
      retryBox(e, () => void mountDetail(ctx, orderId)),
    );
    return;
  }
  if (!order) {
    const box = errorBox(new Error("No order with this id."));
    box.append(h("a", { href: hrefOf("orders") }, "Back to Orders"));
    root.replaceChildren(pageHeader("Order"), box);
    return;
  }
  const costs = h("div", {}, loadingState());
  const links: HTMLElement[] = [];
  if (!order.deleted && order.readerUrl) links.push(h("a", { href: order.readerUrl }, "Open reader"));
  if (!order.deleted && order.pdfUrl) links.push(h("a", { href: order.pdfUrl }, "Download PDF"));
  root.replaceChildren(
    pageHeader(`Order ${order.orderId}`),
    h("p", { class: "order-meta" }, [statusBadge(order), " Owner: ", ownerLink(order)]),
    h(
      "p",
      {},
      `Book: ${order.deleted ? "deleted" : order.baseBook} · ${usd(order.spentUsd)} of ${usd(order.capUsd)} · updated ${when(order.updatedAt)}`,
    ),
    h("section", {}, [h("h3", {}, "Timeline"), timelineList(order)]),
    h("p", { class: "order-links" }, links),
    h(
      "p",
      { class: "order-links" },
      deleteControl(ctx, order, () => ctx.navigate("orders")),
    ),
    h("section", {}, [h("h3", {}, "Cost log"), costs]),
  );
  try {
    costs.replaceChildren(costTable(order.orderId, await adminApi.costs(order.orderId)));
  } catch (e) {
    costs.replaceChildren(retryBox(e, () => void mountDetail(ctx, orderId)));
  }
}

function mount(ctx: ViewContext, params: string[]): void | Promise<void> {
  return params[0] ? mountDetail(ctx, params[0]) : mountList(ctx);
}

export const view: ViewModule = { mount };
