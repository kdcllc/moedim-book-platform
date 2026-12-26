// People list and Person detail (`#people`, `#people/<userId>`).
import { type AdminBook, type AdminCost, type AdminPerson, HEARD_FROM_LABELS } from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import {
  act,
  badge,
  button,
  confirmDelete,
  errorBox,
  field,
  h,
  head,
  loadingState,
  loadStore,
  MAX_USD,
  moneyInput,
  msgRegion,
  pageHeader,
  parseUsd,
  row,
  runLabel,
  store,
  tableWrap,
  usd,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./people.css";

export type SortKey = "lastSeen" | "spent" | "books";
export type SortDir = "asc" | "desc";

/** People whose email or userId contains the query (case-insensitive); an empty query keeps everyone. */
export function filterPeople(people: AdminPerson[], query: string): AdminPerson[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...people];
  return people.filter((p) => (p.email ?? "").toLowerCase().includes(q) || p.userId.toLowerCase().includes(q));
}

function sortValue(p: AdminPerson, key: SortKey): number {
  if (key === "spent") return p.spentUsd;
  if (key === "books") return p.books;
  const t = Date.parse(p.lastSeen);
  return Number.isNaN(t) ? 0 : t;
}

/** A sorted copy; ties keep their original order in both directions. */
export function sortPeople(people: AdminPerson[], key: SortKey, dir: SortDir): AdminPerson[] {
  const sign = dir === "asc" ? 1 : -1;
  return people
    .map((p, i) => ({ p, i }))
    .sort((a, b) => sign * (sortValue(a.p, key) - sortValue(b.p, key)) || a.i - b.i)
    .map((x) => x.p);
}

let query = "";
let sortKey: SortKey = "lastSeen";
let sortDir: SortDir = "desc";

let ctx: ViewContext | null = null;
let selected: string | null = null;
let saving = false;
let capMsg: HTMLElement;
let linkMsg: HTMLElement;
let adminMsg: HTMLElement;
let costsMsg: HTMLElement;

async function mount(c: ViewContext, params: string[]): Promise<void> {
  ctx = c;
  selected = null;
  query = "";
  sortKey = "lastSeen";
  sortDir = "desc";
  capMsg = msgRegion();
  linkMsg = msgRegion();
  adminMsg = msgRegion();
  costsMsg = msgRegion();
  await loadStore();
  if (params[0]) return openPerson(c, params[0]);
  renderPeople(c.root);
}

function unmount(): void {
  ctx = null;
  selected = null;
}

/** Explicit table roles and a label on each cell, so a table shown as stacked cards on a phone stays a table. */
function stackable(table: HTMLElement, labels: string[]): HTMLElement {
  table.classList.add("pp-stack");
  table.setAttribute("role", "table");
  for (const [selector, role] of [
    ["thead, tbody", "rowgroup"],
    ["tr", "row"],
    ["th", "columnheader"],
    ["td", "cell"],
  ] as const) {
    for (const el of table.querySelectorAll(selector)) el.setAttribute("role", role);
  }
  for (const tr of table.querySelectorAll("tbody tr")) {
    [...tr.children].forEach((td, i) => {
      if (!td.hasAttribute("colspan")) td.setAttribute("data-label", labels[i] ?? "");
    });
  }
  return table;
}

function personBadges(p: AdminPerson): Array<HTMLElement | null> {
  return [p.owner ? badge("owner", "neutral") : p.admin ? badge("admin", "info") : null];
}

const SORT_COLS: Array<{ key: SortKey; label: string }> = [
  { key: "books", label: "Books" },
  { key: "spent", label: "Spent" },
  { key: "lastSeen", label: "Last activity" },
];

/** Search box, sort buttons and the table; only the table body is redrawn while typing. */
function peopleSection(): HTMLElement[] {
  const all = store.people;
  const tbody = h("tbody", {});
  const count = h("p", { class: "pp-count", "aria-live": "polite" });
  const sortBtns = new Map<SortKey, { th: HTMLElement }>();

  const search = h("input", { type: "search", autocomplete: "off", value: query });
  search.addEventListener("input", () => {
    query = search.value;
    draw();
  });
  const searchField = field("Search people", search);

  function draw(): void {
    const shown = sortPeople(filterPeople(all, query), sortKey, sortDir);
    tbody.replaceChildren(
      ...shown.map((p) => {
        const r = row(
          [
            h("span", { class: "pp-who" }, [
              button(p.email ?? "(no email)", () => ctx?.navigate(`people/${encodeURIComponent(p.userId)}`), {
                ariaLabel: `Open ${p.email ?? "person with no email"}`,
              }),
              ...personBadges(p),
            ]),
            p.name || "—",
            String(p.books),
            `${usd(p.spentUsd)} of ${usd(p.capUsd)}${p.capOverrideUsd != null ? " (own cap)" : ""}`,
            when(p.lastSeen),
          ],
          { 2: "num", 3: "num", 4: "nowrap" },
        );
        r.querySelector("button")?.classList.add("adm-person");
        return r;
      }),
    );
    if (all.length && !shown.length) {
      tbody.append(h("tr", {}, h("td", { colspan: "5" }, "No one matches that search.")));
    }
    stackable(table, ["Person", "Name", ...SORT_COLS.map((c) => c.label)]);
    count.textContent = query.trim() ? `${shown.length} of ${all.length} shown.` : "";
    for (const [key, { th }] of sortBtns) {
      th.setAttribute("aria-sort", key === sortKey ? (sortDir === "asc" ? "ascending" : "descending") : "none");
    }
  }

  function sortBy(key: SortKey): void {
    if (key === sortKey) sortDir = sortDir === "asc" ? "desc" : "asc";
    else {
      sortKey = key;
      sortDir = "desc";
    }
    draw();
  }

  const cols = h("tr", {}, [
    h("th", { scope: "col" }, "Person"),
    h("th", { scope: "col" }, "Name"),
    ...SORT_COLS.map(({ key, label }) => {
      const th = h("th", { scope: "col", class: key === "lastSeen" ? "pp-sort" : "num pp-sort" }, [
        button(label, () => sortBy(key)),
      ]);
      th.querySelector("button")?.setAttribute("aria-describedby", "pp-sort-label");
      sortBtns.set(key, { th });
      return th;
    }),
  ]);
  const table = h("table", { class: "adm-table pp-table" }, [h("thead", {}, cols), tbody]);
  draw();
  // The label of the sort buttons, seen on a phone where they stand alone above the cards.
  cols.setAttribute("aria-labelledby", "pp-sort-label");

  return [
    h("div", { class: "pp-tools" }, [searchField.root, count]),
    h("p", { class: "pp-sort-label", id: "pp-sort-label" }, "Sort by"),
    tableWrap("People and their spending", table),
    ...(all.length ? [] : [h("p", { class: "hint" }, "Nobody has signed in yet.")]),
  ];
}

function renderPeople(root: HTMLElement): void {
  const all = store.people;
  const total = all.reduce((s, p) => s + p.spentUsd, 0);
  const lead = `${all.length} ${all.length === 1 ? "person" : "people"} · ${usd(total)} spent in total`;
  root.replaceChildren(pageHeader("People", lead), ...peopleSection());
}

async function openPerson(c: ViewContext, userId: string): Promise<void> {
  selected = userId;
  if (!store.people.some((x) => x.userId === userId)) {
    c.root.replaceChildren(
      pageHeader("Person"),
      errorBox(new Error("Unknown person: that person is not in the people list.")),
      h("a", { class: "adm-link", href: "#people" }, "Back to People"),
    );
    return;
  }
  c.root.replaceChildren(pageHeader("Person"), loadingState());
  c.root.querySelector<HTMLElement>("h2")?.focus();
  const books = await adminApi.books(userId);
  if (selected !== userId) return;
  renderDetail(c.root, books, new Map());
  c.root.querySelector<HTMLElement>("h2")?.focus();
}

function profileList(p: AdminPerson): HTMLElement {
  const items: [string, string][] = [
    ["Name", p.name || "—"],
    ["How they heard", p.heardFrom ? HEARD_FROM_LABELS[p.heardFrom] : "—"],
    ["Congregation or city", p.place || "—"],
    ["Email updates", p.updatesOptIn ? "Yes" : "No"],
  ];
  return h(
    "dl",
    { class: "pp-profile" },
    items.map(([term, value]) => h("div", {}, [h("dt", {}, term), h("dd", {}, value)])),
  );
}

/** The full erase of a person; null for the owner, admins and oneself (the API refuses them). */
function eraseCard(p: AdminPerson): HTMLElement | null {
  const c = ctx;
  if (!c || p.owner || p.admin || p.userId === c.me.userId) return null;
  const email = p.email?.trim() ?? "";
  if (!email) {
    return h("section", { class: "pp-card" }, [
      h("h3", {}, "Erase account"),
      h("p", { class: "hint" }, "This account has no email to confirm with, so it cannot be deleted here."),
    ]);
  }
  const btn = button("Delete person", () => {
    confirmDelete(c.root, {
      title: `Delete ${email}`,
      body: [
        h("p", {}, "This erases everything kept for this person:"),
        h(
          "ul",
          {},
          ["Books", "Photos", "Pictures", "Spend records", "Support messages", "Sign-ins"].map((t) => h("li", {}, t)),
        ),
        h("p", {}, "This cannot be undone."),
      ],
      typed: {
        label: `Type ${email} to confirm`,
        matches: (v) => v.trim().toLowerCase() === email.toLowerCase(),
      },
      run: (typed) => adminApi.deletePerson(p.userId, typed),
      errorText: (e) =>
        e instanceof AdminApiError && e.status === 409
          ? "This person has a book being made. Try again when it finishes."
          : null,
      done: () => {
        c.say("Person deleted.");
        c.navigate("people");
      },
    });
  });
  btn.classList.add("danger");
  return h("section", { class: "pp-card" }, [h("h3", {}, "Erase account"), h("div", { class: "actions" }, btn)]);
}

function renderDetail(root: HTMLElement, books: AdminBook[], openCost: Map<string, AdminCost[]>): void {
  const p = store.people.find((x) => x.userId === selected);
  if (!p) {
    root.replaceChildren(pageHeader("Person"), h("p", { class: "hint" }, "That person is not in the people list."));
    return;
  }
  const me = ctx?.me;
  const costsHolder = h("div", {}, []);
  costsHolder.setAttribute("aria-live", "polite");
  for (const [oid, costs] of openCost) renderCosts(costsHolder, oid, costs);

  const bookRows = books.map((b) => {
    const costsBtn = button(
      "Costs",
      () => {
        void act(costsMsg, [costsBtn], `Loading the costs of ${b.orderId}…`, async () => {
          const costs = await adminApi.costs(b.orderId);
          if (selected !== p.userId) return "";
          openCost.clear();
          openCost.set(b.orderId, costs);
          renderCosts(costsHolder, b.orderId, costs);
          return `Costs of ${b.orderId} loaded.`;
        });
      },
      { ariaLabel: `Costs of ${b.orderId}` },
    );
    return row(
      [
        h("span", {}, [b.orderId, b.deleted ? badge("deleted", "warning") : null]),
        h("span", { class: "pp-links" }, [
          b.deleted
            ? null
            : button("Open in Orders", () => ctx?.navigate(`#orders/${encodeURIComponent(b.orderId)}`), {
                ariaLabel: `Open ${b.orderId} in Orders`,
              }),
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

  const bookCols = ["Book", "Links", "Step", "Run", "Spent", "Cap", "Created", "Updated"];
  const bookTable = h("table", { class: "adm-table" }, [head(bookCols, [4, 5]), h("tbody", {}, bookRows)]);

  // cap override
  const capInput = moneyInput(p.capOverrideUsd != null ? String(p.capOverrideUsd) : "");
  const capField = field(
    "Spending cap for this person ($)",
    capInput,
    `Leave empty to use the default (${usd(store.settings?.userCapUsd ?? p.capUsd)}). From 0.01 up to ${MAX_USD}.`,
  );
  const saveCap = button("Save cap", () => {}, { primary: true, type: "submit" });
  const defCap = button("Use the default", () => {
    capInput.value = "";
    void submitCap(true);
  });
  const uid = p.userId;
  async function submitCap(clear = false): Promise<void> {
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
    await act(capMsg, [saveCap, defCap], "Saving the cap…", async () => {
      const updated = await adminApi.setCap(uid, v);
      store.people = store.people.map((x) => (x.userId === updated.userId ? updated : x));
      renderDetail(root, books, openCost);
      return v == null ? "Now using the default cap." : `Cap set to ${usd(v)}.`;
    });
    saving = false;
  }
  const capForm = h(
    "form",
    {
      class: "adm-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        void submitCap();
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
            store.people = withUpdated(store.people);
            try {
              store.people = withUpdated(await adminApi.people());
            } catch {
              // The email is linked; the list keeps the returned person until the next load.
            }
            if (selected === p.userId) renderDetail(root, books, openCost);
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
        const cur = store.adminList ?? (await adminApi.admins());
        const mine = new Set([p.userId, (p.email ?? "").toLowerCase()].filter(Boolean));
        const next = makeAdmin
          ? [...cur.admins, p.userId]
          : cur.admins.filter((a) => !mine.has(a.toLowerCase()) && !mine.has(a));
        store.adminList = await adminApi.saveAdmins([...new Set(next)]);
        store.people = await adminApi.people();
        renderDetail(root, books, openCost);
        return makeAdmin
          ? `${p.email ?? "This person"} is now an admin.`
          : `${p.email ?? "This person"} is no longer an admin.`;
      });
    });
    adminBtn = b;
  }

  const showLink = !!linkForm || !!linkMsg.textContent;
  root.replaceChildren(
    pageHeader("Person"),
    h("a", { class: "adm-link pp-back", href: "#people" }, "Back to People"),
    h("section", { class: "pp-card pp-head" }, [
      h("h3", {}, [p.email ?? "(no email)", ...personBadges(p)]),
      h(
        "p",
        { class: "hint" },
        `${usd(p.spentUsd)} spent of ${usd(p.capUsd)} · first seen ${when(p.firstSeen)} · last seen ${when(p.lastSeen)}`,
      ),
    ]),
    h("h3", {}, "Books"),
    books.length
      ? tableWrap("Books of this person", stackable(bookTable, bookCols))
      : h("p", { class: "hint" }, "No books yet."),
    costsMsg,
    costsHolder,
    h("div", { class: "pp-cards" }, [
      h("section", { class: "pp-card" }, [h("h3", {}, "Profile"), profileList(p)]),
      h("section", { class: "pp-card" }, [h("h3", {}, "Allowance"), capForm, capMsg]),
      showLink ? h("section", { class: "pp-card" }, [h("h3", {}, "Sign-in email"), linkForm, linkMsg]) : null,
      adminBtn
        ? h("section", { class: "pp-card" }, [h("h3", {}, "Admin"), h("div", { class: "actions" }, adminBtn), adminMsg])
        : null,
      eraseCard(p),
    ]),
    h("h3", {}, "All people"),
    ...peopleSection(),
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

export const view: ViewModule = { mount, unmount };
