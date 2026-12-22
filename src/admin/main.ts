// Admin portal for the hosted dev site: people and spend, their books and cost logs, settings, admins.
import "../create/create.css";
import "./admin.css";
import { loadAccount, signInPageHref, signOut } from "../create/account";
import type {
  AdminAdmins,
  AdminBook,
  AdminCost,
  AdminMe,
  AdminPerson,
  AdminSettings,
  AdminSupportEntry,
  AdminSupportThreadSummary,
  AdminSupportThreadView,
} from "../create/api-types";
import { button, type Child, field, h } from "../create/ui";
import { AdminApiError, adminApi } from "./api";
import { mountCatalog } from "./catalog";

const MAX_USD = 500;
const SUPPORT_POLL_MS = 30_000;
/** The site's sign-in page; it returns to this page with its hash (a `#support/<tid>` deep link). */
const signInHref = (): string => signInPageHref(location.pathname + location.search + location.hash);

const app = document.getElementById("app") as HTMLElement;
const account = h("div", { class: "wiz-account" });
account.hidden = true;
const status = h("div", { class: "adm-status", role: "status", "aria-live": "polite" });
const errHolder = h("div", {});
const content = h("div", {});
app.append(account, h("h1", {}, "Admin: family book preview"), status, errHolder, content);

const usd = (n: number, digits = 2): string => `$${(Number(n) || 0).toFixed(digits)}`;
const when = (iso: string | null): string => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

function say(msg: string): void {
  status.textContent = msg;
}

/** One live region per section, so a result shows next to the form or button that was used. */
function msgRegion(): HTMLElement {
  return h("p", { class: "adm-msg", "aria-live": "polite" });
}
const capMsg = msgRegion();
const adminMsg = msgRegion();
const costsMsg = msgRegion();
const settingsMsg = msgRegion();
const adminsMsg = msgRegion();
const supMsg = msgRegion();
const linkMsg = msgRegion();
const allMsgs = [capMsg, adminMsg, costsMsg, settingsMsg, adminsMsg, supMsg, linkMsg];
/** The result regions of the open support thread (replaced each time a thread is built). */
let threadMsgs: HTMLElement[] = [];

function setMsg(out: HTMLElement, text: string, bad = false): void {
  out.textContent = text;
  out.classList.toggle("bad", bad);
}

/** The API's field names become the page's own labels. */
function plain(text: string): string {
  return text
    .replace(
      /userCapUsd and orderCapUsd must be a number above 0 and at most (\d+)/,
      "Both amounts must be above 0 and at most $1.",
    )
    .replace(
      /capUsd must be a number above 0 and at most (\d+), or null to clear it/,
      "Enter an amount above 0 and at most $1, or leave it empty.",
    );
}

/** The Run column: the state once when the status says the same, else "state (status)". */
function runLabel(state: string, st: string | null): string {
  if (!st) return state;
  const rest = st.startsWith(`${state}: `) ? st.slice(state.length + 2) : st;
  return rest === state ? state : `${state} (${rest})`;
}

function showError(err: unknown | null): void {
  if (!err) {
    errHolder.replaceChildren();
    return;
  }
  const text = err instanceof Error ? err.message : "Something went wrong.";
  const box = h("div", { class: "error-box", role: "alert", tabindex: "-1" }, h("p", {}, text));
  errHolder.replaceChildren(box);
  box.focus();
  box.scrollIntoView?.({ block: "center" });
}

/** Runs an action with its buttons disabled; its progress, success or failure shows in `out`, next to the form. */
async function act(
  out: HTMLElement,
  buttons: HTMLButtonElement[],
  working: string,
  fn: () => Promise<string | void>,
): Promise<boolean> {
  showError(null);
  say("");
  for (const m of [...allMsgs, ...threadMsgs]) setMsg(m, "");
  setMsg(out, working);
  for (const b of buttons) b.disabled = true;
  try {
    const done = await fn();
    setMsg(out, done || "Done.");
    return true;
  } catch (e) {
    setMsg(out, `That did not work. ${plain(e instanceof Error ? e.message : "Something went wrong.")}`, true);
    return false;
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

function tableWrap(label: string, table: HTMLElement): HTMLElement {
  return h("div", { class: "table-wrap", role: "region", "aria-label": label, tabindex: "0" }, table);
}

function row(cells: Child[], cls: Record<number, string> = {}): HTMLElement {
  return h(
    "tr",
    {},
    cells.map((c, i) => h("td", { class: cls[i] ?? "" }, c)),
  );
}

function head(cols: string[], numeric: number[] = []): HTMLElement {
  return h(
    "thead",
    {},
    h(
      "tr",
      {},
      cols.map((c, i) => h("th", { scope: "col", class: numeric.includes(i) ? "num" : "" }, c)),
    ),
  );
}

function parseUsd(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= MAX_USD ? n : null;
}

function moneyInput(value: string): HTMLInputElement {
  return h("input", { type: "number", inputmode: "decimal", step: "0.01", min: "0.01", max: String(MAX_USD), value });
}

// --- state ---
let me: AdminMe | null = null;
let people: AdminPerson[] = [];
let settings: AdminSettings | null = null;
let adminList: AdminAdmins | null = null;
let selected: string | null = null;
let openCost: { orderId: string; costs: AdminCost[] } | null = null;
let saving = false;
/** The cost-log holder of the person detail on screen now (a re-render replaces it). */
let currentCosts: HTMLElement | null = null;
/** The cap help text of the person panel on screen now. */
let capHint: HTMLElement | null = null;

const peopleHolder = h("section", { class: "adm-section", "aria-labelledby": "h-people" });
const detailHolder = h("section", { class: "adm-section", "aria-labelledby": "h-detail" });
const settingsHolder = h("section", { class: "adm-section", "aria-labelledby": "h-settings" });
const adminsHolder = h("section", { class: "adm-section", "aria-labelledby": "h-admins" });
const catalogHolder = h("section", { class: "adm-section", "aria-labelledby": "h-catalog" });
detailHolder.hidden = true;

// --- People ---
function renderPeople(): void {
  const total = people.reduce((s, p) => s + p.spentUsd, 0);
  const rows = people.map((p) =>
    row(
      [
        h("span", {}, [
          button(
            p.email ?? "(no email)",
            () => {
              void openPerson(p.userId);
            },
            { ariaLabel: `Open ${p.email ?? "person with no email"}` },
          ),
          p.owner ? h("span", { class: "badge" }, "owner") : p.admin ? h("span", { class: "badge" }, "admin") : null,
        ]),
        String(p.books),
        `${usd(p.spentUsd)} of ${usd(p.capUsd)}${p.capOverrideUsd != null ? " (own cap)" : ""}`,
        when(p.lastSeen),
      ],
      { 1: "num", 2: "nowrap" },
    ),
  );
  for (const r of rows) r.querySelector("button")?.classList.add("adm-person");
  peopleHolder.replaceChildren(
    h("h2", { id: "h-people" }, "People"),
    h(
      "p",
      { class: "adm-totals" },
      `${people.length} ${people.length === 1 ? "person" : "people"} · ${usd(total)} spent in total`,
    ),
    tableWrap(
      "People and their spending",
      h("table", { class: "adm-table" }, [
        head(["Person", "Books", "Spent", "Last activity"], [1]),
        h("tbody", {}, rows),
      ]),
    ),
  );
  if (!people.length) peopleHolder.append(h("p", { class: "hint" }, "Nobody has signed in yet."));
}

// --- Person detail ---
async function openPerson(userId: string): Promise<void> {
  selected = userId;
  openCost = null;
  setMsg(linkMsg, "");
  detailHolder.hidden = false;
  detailHolder.replaceChildren(h("h2", { id: "h-detail", tabindex: "-1" }, "Person"), h("p", {}, "Loading…"));
  const heading = detailHolder.querySelector<HTMLElement>("#h-detail");
  heading?.focus();
  showError(null);
  try {
    const books = await adminApi.books(userId);
    if (selected !== userId) return;
    renderDetail(books);
    detailHolder.querySelector<HTMLElement>("#h-detail")?.focus();
    detailHolder.scrollIntoView?.({ block: "start" });
  } catch (e) {
    detailHolder.replaceChildren(h("h2", { id: "h-detail" }, "Person"));
    showError(e);
  }
}

function renderDetail(books: AdminBook[]): void {
  const p = people.find((x) => x.userId === selected);
  if (!p) {
    detailHolder.hidden = true;
    return;
  }
  const costsHolder = h("div", {}, []);
  costsHolder.setAttribute("aria-live", "polite");
  currentCosts = costsHolder;
  if (openCost && books.some((b) => b.orderId === openCost!.orderId))
    renderCosts(costsHolder, openCost.orderId, openCost.costs);

  const bookRows = books.map((b) => {
    const costsBtn = button(
      "Costs",
      () => {
        void act(costsMsg, [costsBtn], `Loading the costs of ${b.orderId}…`, async () => {
          const costs = await adminApi.costs(b.orderId);
          if (selected !== p.userId) return "";
          openCost = { orderId: b.orderId, costs };
          if (currentCosts) renderCosts(currentCosts, b.orderId, costs);
          return `Costs of ${b.orderId} loaded.`;
        });
      },
      { ariaLabel: `Costs of ${b.orderId}` },
    );
    return row(
      [
        h("span", {}, [b.orderId, b.deleted ? h("span", { class: "badge warn" }, "deleted") : null]),
        h("span", {}, [
          b.readerUrl ? h("a", { href: b.readerUrl, target: "_blank", rel: "noopener" }, "Read") : null,
          b.pdfUrl ? h("a", { href: b.pdfUrl, target: "_blank", rel: "noopener" }, "PDF") : null,
          costsBtn,
        ]),
        b.step,
        runLabel(b.runState, b.runStatus),
        usd(b.spentUsd),
        usd(b.capUsd),
        when(b.createdAt),
        when(b.updatedAt),
      ],
      { 4: "num", 5: "num" },
    );
  });

  // cap override
  const capInput = moneyInput(p.capOverrideUsd != null ? String(p.capOverrideUsd) : "");
  const capField = field(
    "Spending cap for this person ($)",
    capInput,
    `Leave empty to use the default (${usd(settings?.userCapUsd ?? p.capUsd)}). From 0.01 up to ${MAX_USD}.`,
  );
  const saveCap = button("Save cap", () => {}, { primary: true, type: "submit" });
  capHint = capField.root.querySelector<HTMLElement>(".hint");
  const defCap = button("Use the default", () => {
    capInput.value = "";
    submitCap(null, true);
  });
  async function submitCap(_ev: null, clear = false): Promise<void> {
    if (saving) return;
    capField.setError(null);
    let v: number | null = null;
    if (!clear && (capInput.validity.badInput || capInput.value.trim())) {
      v = parseUsd(capInput.value);
      if (v == null) {
        capField.setError(`Enter an amount above 0 and at most ${MAX_USD}, or leave it empty.`);
        return;
      }
    }
    saving = true;
    const ok = await act(capMsg, [saveCap, defCap], "Saving the cap…", async () => {
      const updated = await adminApi.setCap(p!.userId, v);
      people = people.map((x) => (x.userId === updated.userId ? updated : x));
      renderPeople();
      renderDetail(books);
      return v == null ? "Now using the default cap." : `Cap set to ${usd(v)}.`;
    });
    saving = false;
    void ok;
  }
  const capForm = h(
    "form",
    {
      class: "adm-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        void submitCap(null);
      },
    },
    [capField.root, saveCap, defCap],
  );

  // link a sign-in email: owner only, for an account whose stored email is not an address
  let linkForm: HTMLElement | null = null;
  if (me?.owner && !(p.email ?? "").includes("@")) {
    const linkIn = h("input", { type: "email", autocomplete: "off", inputmode: "email" });
    const linkF = field(
      "Link a sign-in email",
      linkIn,
      "This account has no sign-in email, so this person would get a new, empty account. Enter the address they sign in with; they keep their books after their next sign-in.",
    );
    const linkBtn = button("Link email", () => {}, { primary: true, type: "submit" });
    linkForm = h(
      "form",
      {
        class: "adm-form",
        novalidate: true,
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          linkF.setError(null);
          const v = linkIn.value.trim();
          if (!v.includes("@")) {
            linkF.setError("Enter an email address.");
            return;
          }
          void act(linkMsg, [linkBtn], "Linking the email…", async () => {
            const updated = await adminApi.linkEmail(p.userId, v);
            const withUpdated = (list: AdminPerson[]): AdminPerson[] =>
              list.map((x) => (x.userId === updated.userId ? updated : x));
            people = withUpdated(people);
            try {
              people = withUpdated(await adminApi.people());
            } catch {
              // The email is linked; the list keeps the returned person until the next load.
            }
            renderPeople();
            if (selected === p.userId) renderDetail(books);
            return "Email linked. They keep their books after their next sign-in.";
          });
        },
      },
      [linkF.root, linkBtn],
    );
  }

  // admin toggle
  let adminBtn: HTMLElement | null = null;
  if (!p.owner) {
    const makeAdmin = !p.admin;
    const b = button(makeAdmin ? "Make admin" : "Remove admin", () => {
      void act(adminMsg, [b], makeAdmin ? "Adding as admin…" : "Removing as admin…", async () => {
        const cur = adminList ?? (await adminApi.admins());
        const mine = new Set([p.userId, (p.email ?? "").toLowerCase()].filter(Boolean));
        const next = makeAdmin
          ? [...cur.admins, p.userId]
          : cur.admins.filter((a) => !mine.has(a.toLowerCase()) && !mine.has(a));
        adminList = await adminApi.saveAdmins([...new Set(next)]);
        people = await adminApi.people();
        renderPeople();
        renderAdmins();
        renderDetail(books);
        return makeAdmin
          ? `${p.email ?? "This person"} is now an admin.`
          : `${p.email ?? "This person"} is no longer an admin.`;
      });
    });
    adminBtn = b;
  }

  detailHolder.replaceChildren(
    h("h2", { id: "h-detail", tabindex: "-1" }, "Person"),
    h("div", { class: "adm-detail" }, [
      h("h3", {}, [
        p.email ?? "(no email)",
        p.owner ? h("span", { class: "badge" }, "owner") : p.admin ? h("span", { class: "badge" }, "admin") : null,
      ]),
      h("p", { class: "adm-totals" }, `${usd(p.spentUsd)} spent of ${usd(p.capUsd)} · first seen ${when(p.firstSeen)}`),
      capForm,
      capMsg,
      linkForm,
      linkForm || linkMsg.textContent ? linkMsg : null,
      adminBtn ? h("div", { class: "actions" }, adminBtn) : null,
      adminBtn ? adminMsg : null,
    ]),
    tableWrap(
      "Books of this person",
      h("table", { class: "adm-table" }, [
        head(["Book", "Links", "Step", "Run", "Spent", "Cap", "Created", "Updated"], [4, 5]),
        h("tbody", {}, bookRows),
      ]),
    ),
    ...(books.length ? [] : [h("p", { class: "hint" }, "No books yet.")]),
    costsMsg,
    costsHolder,
  );
}

function renderCosts(holder: HTMLElement, orderId: string, costs: AdminCost[]): void {
  const total = costs.reduce((s, c) => s + c.usd, 0);
  const rows = costs.map((c) =>
    row(
      [
        when(c.at),
        usd(c.usd, 4),
        c.kind,
        c.model ?? "",
        c.kind === "image"
          ? `${c.images ?? 0} image${(c.images ?? 0) === 1 ? "" : "s"}`
          : `${c.inputTokens ?? 0} in / ${c.outputTokens ?? 0} out`,
        c.outcome,
      ],
      { 1: "num" },
    ),
  );
  holder.replaceChildren(
    h("h3", {}, `Costs of ${orderId}`),
    tableWrap(
      `Cost log of ${orderId}`,
      h("table", { class: "adm-table" }, [
        head(["Time", "Cost", "Kind", "Model", "Tokens or images", "Outcome"], [1]),
        h("tbody", {}, rows),
        h(
          "tfoot",
          {},
          h("tr", {}, [h("td", {}, "Total"), h("td", { class: "num" }, usd(total, 4)), h("td", { colspan: "4" })]),
        ),
      ]),
    ),
    ...(costs.length ? [] : [h("p", { class: "hint" }, "No calls logged for this book.")]),
  );
}

// --- Settings ---
function renderSettings(): void {
  const s = settings!;
  const userIn = moneyInput(String(s.userCapUsd));
  const orderIn = moneyInput(String(s.orderCapUsd));
  const userF = field("Free allowance per person ($)", userIn, "What one person may spend across all their books.");
  const orderF = field("Most one book may spend ($)", orderIn, "The limit for a single book.");
  const save = button("Save settings", () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "adm-stack",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        userF.setError(null);
        orderF.setError(null);
        const u = parseUsd(userIn.value);
        const o = parseUsd(orderIn.value);
        const msg = `Enter an amount above 0 and at most ${MAX_USD}.`;
        if (u == null) userF.setError(msg);
        if (o == null) orderF.setError(msg);
        if (u == null || o == null) return;
        void act(settingsMsg, [save], "Saving the settings…", async () => {
          settings = await adminApi.saveSettings({ userCapUsd: u, orderCapUsd: o });
          renderSettings();
          const p = people.find((x) => x.userId === selected);
          if (capHint && p)
            capHint.textContent = `Leave empty to use the default (${usd(settings.userCapUsd)}). From 0.01 up to ${MAX_USD}.`;
          return "Settings saved.";
        });
      },
    },
    [userF.root, orderF.root, h("div", { class: "actions" }, save)],
  );
  settingsHolder.replaceChildren(
    h("h2", { id: "h-settings" }, "Settings"),
    h(
      "p",
      { class: "adm-totals" },
      `Source: ${s.source === "database" ? "saved" : "deployment defaults"} · last update ${s.updatedAt ? when(s.updatedAt) : "never"}`,
    ),
    form,
    settingsMsg,
  );
}

// --- Admins ---
function renderAdmins(): void {
  const a = adminList!;
  const items: HTMLElement[] = [];
  if (a.owner) items.push(h("li", {}, [h("span", {}, [a.owner, h("span", { class: "badge" }, "owner")])]));
  for (const entry of a.admins) {
    const rm = button(
      "Remove",
      () => {
        void act(adminsMsg, [rm], `Removing ${entry}…`, async () => {
          adminList = await adminApi.saveAdmins(a.admins.filter((x) => x !== entry));
          people = await adminApi.people();
          renderPeople();
          renderAdmins();
          if (selected) {
            const books = await adminApi.books(selected);
            renderDetail(books);
          }
          return `${entry} removed.`;
        });
      },
      { ariaLabel: `Remove ${entry}` },
    );
    const who = entry.includes("@") ? null : people.find((x) => x.userId === entry)?.email;
    items.push(h("li", {}, [h("span", {}, who ? `${who} (${entry})` : entry), rm]));
  }
  const input = h("input", { type: "email", autocomplete: "off", inputmode: "email" });
  const f = field("Add an admin by email", input);
  const add = button("Add admin", () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "adm-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        f.setError(null);
        const v = input.value.trim().toLowerCase();
        if (!v.includes("@") || v.length > 200) {
          f.setError("Enter an email address.");
          return;
        }
        if (a.admins.includes(v)) {
          f.setError("That address is already an admin.");
          return;
        }
        void act(adminsMsg, [add], `Adding ${v}…`, async () => {
          adminList = await adminApi.saveAdmins([...a.admins, v]);
          people = await adminApi.people();
          renderPeople();
          renderAdmins();
          return `${v} added.`;
        });
      },
    },
    [f.root, add],
  );
  adminsHolder.replaceChildren(
    h("h2", { id: "h-admins" }, "Admins"),
    h("ul", { class: "adm-list", "aria-label": "Admins" }, items),
    adminsMsg,
    form,
  );
}

// --- Support ---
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
let supReady = false;
let pollTimer: number | null = null;
/** Updates the open thread's head, entries and controls from a fresh view (set by buildThread). */
let applyView: ((v: AdminSupportThreadView, quiet: boolean) => void) | null = null;

const supportHolder = h("section", { class: "adm-section", "aria-labelledby": "h-support" });
const threadHolder = h("section", { class: "adm-section", "aria-labelledby": "h-thread" });
threadHolder.hidden = true;
const supHeading = h("h2", { id: "h-support", tabindex: "-1" }, "Support");
const supListHolder = h("div", {});
const supButtons = new Map<SupFilter, HTMLButtonElement>();

/** A visually hidden ", " so assistive tech reads a badge as a separate word. */
const sep = (): HTMLElement => h("span", { class: "sr-only" }, ", ");
const countWord = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function initSupport(): void {
  const group = h("div", { class: "adm-filter", role: "group", "aria-label": "Show threads" });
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
    b.classList.toggle("primary", id === supFilter);
  }
}

function renderSupport(): void {
  const list = supList ?? [];
  const unread = list.filter((t) => t.unread).length;
  supHeading.replaceChildren(
    ...(unread ? ["Support", sep(), h("span", { class: "badge unread" }, `${unread} unread`)] : ["Support"]),
  );
  if (!list.length) {
    supListHolder.replaceChildren(
      h(
        "p",
        { class: "hint" },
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
          t.unread ? h("span", { class: "badge unread" }, "Unread") : null,
          t.status === "closed" ? sep() : null,
          t.status === "closed" ? h("span", { class: "badge" }, "Closed") : null,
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
      h("table", { class: "adm-table adm-support" }, [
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
  return h("li", { class: `adm-entry ${e.kind}` }, [
    h("p", { class: "adm-entry-meta" }, [
      h("strong", {}, label),
      h("span", {}, ` · ${when(e.at)}${e.kind === "note" && e.author ? ` · ${e.author}` : ""}`),
    ]),
    h("p", { class: "adm-entry-body" }, e.body),
  ]);
}

/** The admin emails a thread can be assigned to: the owner and the admin list entries that are addresses. */
function assignees(current: string | null): string[] {
  const out: string[] = [];
  const add = (v: string | null | undefined): void => {
    if (v && v.includes("@") && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  add(adminList?.owner ?? me?.email);
  for (const a of adminList?.admins ?? []) add(a);
  add(current);
  return out;
}

function leaveThread(): void {
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  onSupportHash();
  supHeading.focus();
}

async function openThread(tid: string): Promise<void> {
  supTid = tid;
  supView = null;
  supViewSig = "";
  applyView = null;
  threadMsgs = [];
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
  threadMsgs = [replyMsg, noteMsg, assignMsg, statusMsg, liveMsg];

  const head_ = h("div", { class: "adm-detail" });
  const entries = h("ol", { class: "adm-thread", "aria-label": "Messages and notes in this thread" });

  // reply
  const replyIn = h("textarea", { name: "reply", rows: "5", autocomplete: "off" });
  const replyF = field("Reply to the customer", replyIn, "The customer sees this reply and is emailed about it.");
  const replyBtn = button("Send reply", () => {}, { primary: true, type: "submit" });
  const replyForm = h(
    "form",
    {
      class: "adm-stack adm-box",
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
    [replyF.root, h("div", { class: "actions" }, replyBtn), replyMsg],
  );

  // internal note
  const noteIn = h("textarea", { name: "note", rows: "3", autocomplete: "off" });
  const noteF = field("Internal note", noteIn, "Only admins see this. The customer is not told.");
  const noteBtn = button("Add note", () => {}, { type: "submit" });
  const noteForm = h(
    "form",
    {
      class: "adm-stack adm-box note",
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
    [noteF.root, h("div", { class: "actions" }, noteBtn), noteMsg],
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
      class: "adm-form",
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
      if (uid && people.some((p) => p.userId === uid)) void openPerson(uid);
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
        h("span", { class: v.status === "closed" ? "badge" : "badge open" }, v.status === "closed" ? "Closed" : "Open"),
      ]),
      h("p", { class: "adm-totals" }, [
        `Customer: ${v.customerEmail ?? "unknown"} · Book: ${v.orderId ?? "none"} · ${countWord(v.entries.filter((e) => e.kind !== "note").length, "message", "messages")}`,
        ` · Assigned to: ${v.assignee ?? "nobody"} · Updated ${when(v.updatedAt)}`,
      ]),
      h("div", { class: "adm-links" }, [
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
    head_,
    liveMsg,
    entries,
    replyForm,
    noteForm,
    h("div", { class: "adm-box" }, [assignForm, assignMsg, h("div", { class: "actions" }, statusBtn), statusMsg]),
  );
}

/** `#support/<tid>` opens that thread; any other hash closes the thread view. */
function onSupportHash(): void {
  const m = /^#support\/(.+)$/.exec(location.hash);
  let tid: string | null = null;
  if (m) {
    try {
      tid = decodeURIComponent(m[1]!);
    } catch {
      tid = null;
    }
  }
  if (tid) {
    if (tid !== supTid || threadHolder.hidden) void openThread(tid);
    return;
  }
  supTid = null;
  supView = null;
  applyView = null;
  threadMsgs = [];
  threadHolder.hidden = true;
  threadHolder.replaceChildren();
}

function pollTick(): void {
  if (document.hidden || !supReady) return;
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

async function startSupport(): Promise<void> {
  supReady = true;
  window.addEventListener("hashchange", onSupportHash);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPoll();
    else {
      startPoll();
      pollTick();
    }
  });
  onSupportHash();
  if (!document.hidden) startPoll();
  await loadSupport(false);
}

// --- start ---
function notAdmin(): void {
  content.replaceChildren(
    h("div", { class: "adm-section" }, [
      h("p", {}, "This page is for the site's admins."),
      h("p", {}, h("a", { class: "adm-link", href: "/create.html" }, "Go to the book maker")),
    ]),
  );
}

function signIn(): void {
  content.replaceChildren(
    h("div", { class: "error-box", role: "alert" }, [
      h("h2", { tabindex: "-1" }, "Please sign in"),
      h("p", {}, h("a", { class: "adm-link", href: signInHref() }, "Sign in")),
    ]),
  );
}

async function start(): Promise<void> {
  void loadAccount().then((email) => {
    if (!email) return;
    const out = button("Sign out", () => {
      out.disabled = true;
      void signOut().then(() => location.assign("/signed-out.html"));
    });
    out.className = "signout-link";
    account.replaceChildren(h("span", {}, `Signed in as ${email}`), out);
    account.hidden = false;
  });
  say("Loading…");
  try {
    me = await adminApi.me();
  } catch (e) {
    say("");
    if (e instanceof AdminApiError && e.status === 404) return notAdmin();
    if (e instanceof AdminApiError && e.status === 401) return signIn();
    return showError(e);
  }
  try {
    [people, settings, adminList] = await Promise.all([adminApi.people(), adminApi.settings(), adminApi.admins()]);
  } catch (e) {
    say("");
    return showError(e);
  }
  say(`Signed in as an admin${me.owner ? " (owner)" : ""}.`);
  content.replaceChildren(
    supportHolder,
    threadHolder,
    peopleHolder,
    detailHolder,
    settingsHolder,
    adminsHolder,
    catalogHolder,
  );
  initSupport();
  renderPeople();
  renderSettings();
  renderAdmins();
  void mountCatalog(catalogHolder);
  void startSupport();
}

void start();
