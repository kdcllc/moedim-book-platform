// Waiting list (`#waitlist`, `#waitlist?list=<id>`): visits and sign-ups, answers per question, CSV export and rows.
import {
  WAITLIST_CHOICES,
  WAITLIST_DEFAULT_LIST,
  WAITLIST_LISTS,
  WAITLIST_QUESTIONS,
  type WaitlistRowView,
  type WaitlistStage,
  type WaitlistSummaryView,
} from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import {
  badge,
  button,
  confirmDelete,
  emptyState,
  errorBox,
  field,
  h,
  head,
  loadingState,
  pageHeader,
  row,
  tableWrap,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./waitlist.css";

const STAGES: Record<WaitlistStage, string> = { email: "Email only", complete: "Completed" };
const COLUMNS = ["Email", "Stage", "Submitted", "Variant", "Actions"];

const listOf = (raw: string | null): string =>
  raw && (WAITLIST_LISTS as readonly string[]).includes(raw) ? raw : WAITLIST_DEFAULT_LIST;

function retryBox(err: unknown, retry: () => void): HTMLElement {
  const box = errorBox(err);
  box.append(button("Try again", retry));
  return box;
}

function cards(s: WaitlistSummaryView): HTMLElement {
  const items: [string, string][] = [
    ["Visits", String(s.visits.total)],
    ["Joined (email only)", String(s.signups.email)],
    ["Completed", String(s.signups.complete)],
    ["Total", String(s.signups.total)],
    ["Conversion", s.visits.total && s.conversion !== null ? `${Math.round(s.conversion * 1000) / 10}%` : "—"],
  ];
  return h(
    "dl",
    { class: "wl-adm-cards" },
    items.map(([label, value]) => h("div", { class: "wl-adm-card" }, [h("dt", {}, label), h("dd", {}, value)])),
  );
}

function countTable(caption: string, cols: string[], rows: [string, number][]): HTMLElement {
  return tableWrap(
    caption,
    h("table", { class: "adm-table" }, [
      h("caption", {}, caption),
      head(cols, [1]),
      h(
        "tbody",
        {},
        rows.map(([label, count]) => row([label, String(count)], { 1: "num" })),
      ),
    ]),
  );
}

function summaryParts(s: WaitlistSummaryView): HTMLElement[] {
  const days = [...s.visits.byDay].sort((a, b) => b.day.localeCompare(a.day));
  const questions = (Object.keys(WAITLIST_QUESTIONS) as (keyof typeof WAITLIST_QUESTIONS)[]).flatMap((f) => {
    if (f === "anything_else") return [];
    const counts: Record<string, number> = s.counts[f];
    return [
      countTable(
        WAITLIST_QUESTIONS[f],
        ["Choice", "Sign-ups"],
        WAITLIST_CHOICES[f].map((c): [string, number] => [c, counts[c] ?? 0]),
      ),
    ];
  });
  return [
    cards(s),
    h("section", {}, [
      days.length
        ? countTable(
            "Visits by day",
            ["Day", "Visits"],
            days.map((d): [string, number] => [d.day, d.count]),
          )
        : emptyState("No visits yet."),
    ]),
    h("section", {}, [h("h3", {}, "Answers"), h("div", { class: "wl-adm-grid" }, questions)]),
  ];
}

function answers(r: WaitlistRowView): HTMLElement {
  const values = r as unknown as Record<string, string | string[] | undefined>;
  const items = Object.entries(WAITLIST_QUESTIONS).flatMap(([f, question]) => {
    const value = values[f];
    if (!value?.length) return [];
    const other = values[`${f}_other`];
    const text = Array.isArray(value) ? value.join("; ") : value;
    return [h("dt", {}, question), h("dd", {}, other ? `${text} (Other: ${String(other)})` : text)];
  });
  return items.length ? h("dl", { class: "wl-adm-answers" }, items) : h("p", {}, "No answers.");
}

/** The two table rows of one sign-up: the summary line and its hidden answers. */
function signupRows(r: WaitlistRowView, n: number, remove: (trs: HTMLElement[]) => void): HTMLElement[] {
  const id = `wl-adm-answers-${n}`;
  const detail = h("tr", { id }, h("td", { colspan: String(COLUMNS.length) }, answers(r)));
  detail.hidden = true;
  const toggle = button("Details", () => {
    detail.hidden = !detail.hidden;
    toggle.setAttribute("aria-expanded", String(!detail.hidden));
  });
  toggle.setAttribute("aria-label", `Details of ${r.email}`);
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", id);
  const del = button("Delete", () => remove([line, detail]), { ariaLabel: `Delete ${r.email}` });
  del.classList.add("danger");
  const line: HTMLElement = row(
    [
      r.email,
      badge(STAGES[r.stage], r.stage === "complete" ? "success" : "neutral"),
      when(r.submitted_at),
      r.variant,
      h("span", { class: "wl-adm-actions" }, [toggle, del]),
    ],
    { 0: "wl-adm-email", 2: "nowrap" },
  );
  // Names the field when the narrow layout stacks the row into a card (waitlist.css).
  for (const [i, label] of COLUMNS.slice(0, -1).entries()) line.children[i]?.setAttribute("data-label", label);
  return [line, detail];
}

function mountRows(ctx: ViewContext, holder: HTMLElement, list: string, changed: () => void): void {
  const body = h("tbody", {});
  const table = tableWrap(
    "Sign-ups",
    h("table", { class: "adm-table wl-adm-signups" }, [
      h("caption", { class: "visually-hidden" }, "Sign-ups"),
      head(COLUMNS),
      body,
    ]),
  );
  const state = h("div", {});
  let next: string | null = null;
  let shown = 0;
  let made = 0;
  const more = button("Show more", () => void load(next ?? undefined));

  function draw(): void {
    table.hidden = shown === 0;
    more.hidden = next === null;
    state.replaceChildren(...(shown === 0 && next === null ? [emptyState("No sign-ups yet.")] : []));
  }

  function remove(r: WaitlistRowView, trs: HTMLElement[]): void {
    let gone = false;
    confirmDelete(holder, {
      title: "Delete sign-up",
      body: [h("p", {}, `Remove ${r.email} from the waiting list? This cannot be undone.`)],
      run: async () => {
        try {
          await adminApi.deleteWaitlistRow(r.id);
        } catch (e) {
          if (!(e instanceof AdminApiError && e.status === 404)) throw e;
          gone = true;
        }
      },
      done: () => {
        for (const tr of trs) tr.remove();
        shown -= 1;
        draw();
        ctx.say(
          gone ? `${r.email} was already removed from the waiting list.` : `Removed ${r.email} from the waiting list.`,
        );
        ctx.root.querySelector<HTMLElement>("h2")?.focus();
        changed();
      },
    });
  }

  async function load(cursor?: string): Promise<void> {
    more.disabled = true;
    state.replaceChildren(loadingState());
    try {
      const page = await adminApi.getWaitlistRows(list, cursor);
      for (const r of page.rows) {
        made += 1;
        body.append(...signupRows(r, made, (trs) => remove(r, trs)));
      }
      shown += page.rows.length;
      next = page.next;
      draw();
    } catch (e) {
      state.replaceChildren(retryBox(e, () => void load(cursor)));
    } finally {
      more.disabled = false;
    }
  }

  table.hidden = true;
  more.hidden = true;
  holder.append(h("h3", {}, "Sign-ups"), table, state, more);
  void load();
}

function picker(ctx: ViewContext, list: string): HTMLElement | null {
  const lists: readonly string[] = WAITLIST_LISTS;
  if (lists.length < 2) return null;
  const select = h(
    "select",
    { name: "list" },
    lists.map((l) => h("option", { value: l }, l)),
  );
  select.value = list;
  select.addEventListener("change", () => ctx.navigate(`waitlist?list=${encodeURIComponent(select.value)}`));
  return field("List", select).root;
}

async function mount(ctx: ViewContext): Promise<void> {
  const list = listOf(ctx.query.get("list"));
  const summary = h("div", { class: "wl-adm-summary" });
  const rows = h("section", {});
  const csv = h(
    "a",
    { class: "adm-link", href: adminApi.waitlistExportUrl(list), download: `waitlist-${list}.csv` },
    "Download CSV",
  );
  // Everything is drawn into nodes of this mount, so a late answer never writes into another view.
  ctx.root.append(
    h("div", { class: "wl-adm" }, [pageHeader("Waiting list"), picker(ctx, list), h("p", {}, csv), summary, rows]),
  );
  let latest = 0;
  async function loadSummary(): Promise<void> {
    const mine = ++latest;
    if (!summary.childElementCount) summary.replaceChildren(loadingState());
    try {
      const s = await adminApi.getWaitlistSummary(list);
      if (mine === latest) summary.replaceChildren(...summaryParts(s));
    } catch (e) {
      if (mine !== latest) return;
      summary.replaceChildren(
        retryBox(e, () => {
          summary.replaceChildren();
          void loadSummary();
        }),
      );
    }
  }
  mountRows(ctx, rows, list, () => void loadSummary());
  await loadSummary();
}

export const view: ViewModule = { mount };
