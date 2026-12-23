// Support inbox and thread (`#support`, `#support/<tid>`); polls every 30 s only while mounted and the tab is visible.
import type { AdminSupportEntry, AdminSupportThreadSummary, AdminSupportThreadView } from "../../create/api-types";
import { adminApi } from "../api";
import {
  act,
  badge,
  button,
  field,
  h,
  head,
  loadStore,
  msgRegion,
  row,
  setMsg,
  store,
  tableWrap,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./support.css";

const SUPPORT_POLL_MS = 30_000;
type SupFilter = "open" | "closed" | "all";
const SUP_FILTERS: { id: SupFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];
let supFilter: SupFilter = "open";
let supList: AdminSupportThreadSummary[] | null = null;
let supSig = "";
let supTid: string | null = null;
let supView: AdminSupportThreadView | null = null;
let supViewSig = "";
let pollTimer: number | null = null;
/** Updates the open thread's head, entries and controls from a fresh view (set by buildThread). */
let applyView: ((v: AdminSupportThreadView, quiet: boolean) => void) | null = null;

let ctx: ViewContext | null = null;
let supMsg: HTMLElement;
let supportHolder: HTMLElement;
let threadHolder: HTMLElement;
let supHeading: HTMLElement;
let supListHolder: HTMLElement;
const supButtons = new Map<SupFilter, HTMLButtonElement>();
let onVisibility: (() => void) | null = null;

/** A visually hidden ", " so assistive tech reads a badge as a separate word. */
const sep = (): HTMLElement => h("span", { class: "sr-only" }, ", ");
const countWord = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function initSupport(): void {
  const group = h("div", { class: "sup-filter", role: "group", "aria-label": "Show threads" });
  for (const f of SUP_FILTERS) {
    const b = button(f.label, () => {
      if (supFilter === f.id) return;
      supFilter = f.id;
      supSig = "";
      paintFilter();
      void loadSupport(false);
    });
    supButtons.set(f.id, b);
    group.append(b);
  }
  paintFilter();
  supportHolder.replaceChildren(supHeading, group, supMsg, supListHolder);
  setMsg(supMsg, "Loading the support threads…");
}

function paintFilter(): void {
  for (const [id, b] of supButtons) {
    b.setAttribute("aria-pressed", String(id === supFilter));
    b.classList.toggle("selected", id === supFilter);
  }
}

function renderSupport(): void {
  const list = supList ?? [];
  const unread = list.filter((t) => t.unread).length;
  supHeading.replaceChildren(...(unread ? ["Support", sep(), badge(`${unread} unread`, "info")] : ["Support"]));
  if (!list.length) {
    supListHolder.replaceChildren(
      h(
        "p",
        { class: "sup-empty" },
        supFilter === "open" ? "No open threads." : supFilter === "closed" ? "No closed threads." : "No threads yet.",
      ),
    );
    return;
  }
  const rows = list.map((t) =>
    row(
      [
        h("span", {}, [
          h("a", { href: `#support/${encodeURIComponent(t.id)}` }, t.subject || "(no subject)"),
          t.unread ? sep() : null,
          t.unread ? badge("Unread", "info") : null,
          t.status === "closed" ? sep() : null,
          t.status === "closed" ? badge("Closed", "neutral") : null,
        ]),
        t.customerEmail ?? "unknown",
        t.orderId ?? "none",
        t.assignee ?? "nobody",
        when(t.updatedAt),
        countWord(t.messageCount, "message", "messages"),
      ],
      { 0: "subject", 4: "nowrap", 5: "nowrap" },
    ),
  );
  supListHolder.replaceChildren(
    tableWrap(
      "Support threads",
      h("table", { class: "adm-table sup-table" }, [
        head(["Subject", "Customer", "Book", "Assigned to", "Updated", "Messages"]),
        h("tbody", {}, rows),
      ]),
    ),
  );
}

/** Loads the inbox for the chosen filter. A quiet (polling) load keeps what is on screen when it fails. */
async function loadSupport(quiet: boolean): Promise<void> {
  const f = supFilter;
  try {
    const list = await adminApi.listSupport(f);
    if (f !== supFilter) return;
    const before = (supList ?? []).filter((t) => t.unread).length;
    const sig = JSON.stringify(list);
    const changed = sig !== supSig;
    supSig = sig;
    supList = list;
    if (changed || !quiet) renderSupport();
    const unread = list.filter((t) => t.unread).length;
    if (f !== "closed") ctx?.setBadge("support", unread);
    if (quiet) {
      if (changed && unread > before) setMsg(supMsg, `${countWord(unread, "unread thread", "unread threads")} now.`);
    } else {
      setMsg(supMsg, list.length ? `${countWord(list.length, "thread", "threads")}, ${unread} unread.` : "");
    }
  } catch (e) {
    if (quiet && supList) return;
    if (f !== supFilter) return;
    supList = null;
    supSig = "";
    supListHolder.replaceChildren();
    supHeading.replaceChildren("Support");
    setMsg(supMsg, `The support threads could not be loaded. ${e instanceof Error ? e.message : ""}`.trim(), true);
  }
}

function entryItem(e: AdminSupportEntry): HTMLElement {
  const label =
    e.kind === "customer"
      ? "Customer"
      : e.kind === "reply"
        ? `Reply by ${e.author ?? "an admin"}`
        : "Internal note — the customer does not see this";
  return h("li", { class: `sup-entry ${e.kind}` }, [
    h("p", { class: "sup-entry-meta" }, [
      h("strong", {}, label),
      h("span", {}, ` · ${when(e.at)}${e.kind === "note" && e.author ? ` · ${e.author}` : ""}`),
    ]),
    h("p", { class: "sup-entry-body" }, e.body),
  ]);
}

/** The admin emails a thread can be assigned to: the owner and the admin list entries that are addresses. */
function assignees(current: string | null): string[] {
  const out: string[] = [];
  const add = (v: string | null | undefined): void => {
    if (v?.includes("@") && v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  add(store.adminList?.owner ?? ctx?.me.email);
  for (const a of store.adminList?.admins ?? []) add(a);
  add(current);
  return out;
}

function leaveThread(): void {
  ctx?.navigate("support");
}

async function openThread(tid: string): Promise<void> {
  supTid = tid;
  supView = null;
  supViewSig = "";
  applyView = null;
  threadHolder.hidden = false;
  threadHolder.replaceChildren(h("h2", { id: "h-thread", tabindex: "-1" }, "Support thread"), h("p", {}, "Loading…"));
  threadHolder.querySelector<HTMLElement>("#h-thread")?.focus();
  try {
    const v = await adminApi.getSupport(tid);
    if (supTid !== tid) return;
    buildThread(v);
    threadHolder.querySelector<HTMLElement>("#h-thread")?.focus();
    threadHolder.scrollIntoView?.({ block: "start" });
    void loadSupport(true);
  } catch (e) {
    if (supTid !== tid) return;
    const text = e instanceof Error ? e.message : "Something went wrong.";
    threadHolder.replaceChildren(
      h("h2", { id: "h-thread", tabindex: "-1" }, "Support thread"),
      h("p", { class: "adm-msg bad", role: "alert" }, `This thread could not be opened. ${text}`),
      button("Back to the inbox", leaveThread),
    );
  }
}

function buildThread(first: AdminSupportThreadView): void {
  const tid = first.id;
  const replyMsg = msgRegion(),
    noteMsg = msgRegion(),
    assignMsg = msgRegion(),
    statusMsg = msgRegion(),
    liveMsg = msgRegion();

  const head_ = h("div", { class: "sup-head" });
  const entries = h("ol", { class: "sup-thread-list", "aria-label": "Messages and notes in this thread" });

  // reply
  const replyIn = h("textarea", { name: "reply", rows: "5", autocomplete: "off" });
  const replyF = field("Reply to the customer", replyIn, "The customer sees this reply and is emailed about it.");
  const replyBtn = button("Send reply", () => {}, { primary: true, type: "submit" });
  const replyForm = h(
    "form",
    {
      class: "sup-box sup-stack",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        replyF.setError(null);
        const body = replyIn.value.trim();
        if (!body) {
          replyF.setError("Write a reply first.");
          return;
        }
        void act(replyMsg, [replyBtn], "Sending the reply…", async () => {
          const v = await adminApi.replySupport(tid, body);
          replyIn.value = "";
          applyView?.(v, false);
          void loadSupport(true);
          return "Reply sent.";
        });
      },
    },
    [replyF.root, h("div", { class: "sup-actions" }, replyBtn), replyMsg],
  );

  // internal note
  const noteIn = h("textarea", { name: "note", rows: "3", autocomplete: "off" });
  const noteF = field("Internal note", noteIn, "Only admins see this. The customer is not told.");
  const noteBtn = button("Add note", () => {}, { type: "submit" });
  const noteForm = h(
    "form",
    {
      class: "sup-box sup-stack note",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        noteF.setError(null);
        const body = noteIn.value.trim();
        if (!body) {
          noteF.setError("Write a note first.");
          return;
        }
        void act(noteMsg, [noteBtn], "Adding the note…", async () => {
          const v = await adminApi.noteSupport(tid, body);
          noteIn.value = "";
          applyView?.(v, false);
          return "Note added.";
        });
      },
    },
    [noteF.root, h("div", { class: "sup-actions" }, noteBtn), noteMsg],
  );

  // assign
  const sel = h("select", { name: "assignee" });
  const fillSelect = (current: string | null): void => {
    sel.replaceChildren(
      h("option", { value: "" }, "Nobody"),
      ...assignees(current).map((a) => h("option", { value: a }, a)),
    );
    sel.value = current ? (assignees(current).find((a) => a.toLowerCase() === current.toLowerCase()) ?? "") : "";
  };
  const assignF = field("Assigned to", sel);
  const assignBtn = button("Assign", () => {}, { type: "submit" });
  const assignForm = h(
    "form",
    {
      class: "sup-assign",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        const who = sel.value || null;
        void act(assignMsg, [assignBtn], "Assigning…", async () => {
          const v = await adminApi.updateSupport(tid, { assignee: who });
          applyView?.(v, false);
          void loadSupport(true);
          return who ? `Assigned to ${who}.` : "Nobody is assigned now.";
        });
      },
    },
    [assignF.root, assignBtn],
  );

  // close / reopen
  const statusBtn = button("Close this thread", () => {
    const next = supView?.status === "closed" ? "open" : "closed";
    void act(statusMsg, [statusBtn], next === "closed" ? "Closing…" : "Reopening…", async () => {
      const v = await adminApi.updateSupport(tid, { status: next });
      applyView?.(v, false);
      void loadSupport(true);
      return next === "closed" ? "Thread closed." : "Thread reopened.";
    });
  });

  const personBtn = button(
    "Person",
    () => {
      const uid = supView?.userId;
      if (uid && store.people.some((p) => p.userId === uid)) ctx?.navigate(`people/${encodeURIComponent(uid)}`);
      else setMsg(statusMsg, "That person is not in the people list.", true);
    },
    { ariaLabel: "Open the customer's person page" },
  );
  const backBtn = button("Back to the inbox", leaveThread);

  applyView = (v, quiet) => {
    const sig = JSON.stringify(v);
    if (quiet && sig === supViewSig) return;
    const grew = supView ? v.entries.length - supView.entries.length : 0;
    supView = v;
    supViewSig = sig;
    head_.replaceChildren(
      h("h3", {}, [
        v.subject || "(no subject)",
        sep(),
        badge(v.status === "closed" ? "Closed" : "Open", v.status === "closed" ? "neutral" : "success"),
      ]),
      h("p", { class: "sup-meta" }, [
        `Customer: ${v.customerEmail ?? "unknown"} · Book: ${v.orderId ?? "none"} · ${countWord(v.entries.filter((e) => e.kind !== "note").length, "message", "messages")}`,
        ` · Assigned to: ${v.assignee ?? "nobody"} · Updated ${when(v.updatedAt)}`,
      ]),
      h("div", { class: "sup-links" }, [
        v.readerUrl ? h("a", { href: v.readerUrl, target: "_blank", rel: "noopener" }, "Read the book") : null,
        v.pdfUrl ? h("a", { href: v.pdfUrl, target: "_blank", rel: "noopener" }, "PDF") : null,
        personBtn,
        backBtn,
      ]),
    );
    entries.replaceChildren(...v.entries.map(entryItem));
    statusBtn.textContent = v.status === "closed" ? "Reopen this thread" : "Close this thread";
    if (!(quiet && document.activeElement === sel)) fillSelect(v.assignee);
    if (quiet && grew > 0) setMsg(liveMsg, `${countWord(grew, "new entry", "new entries")} in this thread.`);
  };
  applyView(first, false);

  threadHolder.replaceChildren(
    h("h2", { id: "h-thread", tabindex: "-1" }, "Support thread"),
    h("div", { class: "sup-layout" }, [
      h("div", { class: "sup-main" }, [head_, liveMsg, entries, replyForm]),
      h("div", { class: "sup-side" }, [
        h("div", { class: "sup-box" }, [
          h("h3", {}, "Status and owner"),
          assignForm,
          assignMsg,
          h("div", { class: "sup-actions" }, statusBtn),
          statusMsg,
        ]),
        noteForm,
      ]),
    ]),
  );
}

function pollTick(): void {
  if (document.hidden || !ctx) return;
  void loadSupport(true);
  const tid = supTid;
  if (tid) {
    void adminApi
      .getSupport(tid)
      .then((v) => {
        if (supTid === tid) applyView?.(v, true);
      })
      .catch(() => {});
  }
}

function startPoll(): void {
  if (pollTimer == null) pollTimer = window.setInterval(pollTick, SUPPORT_POLL_MS);
}

function stopPoll(): void {
  if (pollTimer != null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function mount(c: ViewContext, params: string[]): Promise<void> {
  ctx = c;
  supMsg = msgRegion();
  supportHolder = h("section", { class: "sup-section" });
  threadHolder = h("section", { class: "sup-section" });
  threadHolder.hidden = true;
  supHeading = h("h2", { id: "h-support", tabindex: "-1" }, "Support");
  supListHolder = h("div", {});
  supButtons.clear();
  supTid = null;
  supView = null;
  supViewSig = "";
  applyView = null;
  supSig = "";
  c.root.append(supportHolder, threadHolder);
  initSupport();
  try {
    await loadStore();
  } catch {
    // The inbox works without the people list; the assignee list falls back to the signed-in admin.
  }
  if (ctx !== c) return;
  if (params[0]) void openThread(params[0]);
  onVisibility = () => {
    if (document.hidden) stopPoll();
    else {
      startPoll();
      pollTick();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);
  if (!document.hidden) startPoll();
  await loadSupport(false);
}

function unmount(): void {
  stopPoll();
  if (onVisibility) document.removeEventListener("visibilitychange", onVisibility);
  onVisibility = null;
  supTid = null;
  applyView = null;
  ctx = null;
}

export const view: ViewModule = { mount, unmount };
