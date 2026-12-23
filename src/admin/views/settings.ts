// Settings and Admins (`#settings`).
import { adminApi } from "../api";
import {
  act,
  badge,
  button,
  field,
  h,
  loadStore,
  MAX_USD,
  moneyInput,
  msgRegion,
  pageHeader,
  parseUsd,
  store,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./settings.css";

let settingsMsg: HTMLElement;
let adminsMsg: HTMLElement;

async function mount(ctx: ViewContext): Promise<void> {
  settingsMsg = msgRegion();
  adminsMsg = msgRegion();
  await loadStore();
  const settingsHolder = h("section", { class: "set-card" });
  const adminsHolder = h("section", { class: "set-card" });
  ctx.root.replaceChildren(pageHeader("Settings"), h("div", { class: "set-cards" }, [settingsHolder, adminsHolder]));
  renderSettings(settingsHolder);
  renderAdmins(adminsHolder);
}

function renderSettings(holder: HTMLElement): void {
  const s = store.settings;
  if (!s) return;
  const userIn = moneyInput(String(s.userCapUsd));
  const orderIn = moneyInput(String(s.orderCapUsd));
  const userF = field("Free allowance per person ($)", userIn, "What one person may spend across all their books.");
  const orderF = field("Most one book may spend ($)", orderIn, "The limit for a single book.");
  const save = button("Save settings", () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "set-form",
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
          store.settings = await adminApi.saveSettings({ userCapUsd: u, orderCapUsd: o });
          renderSettings(holder);
          return "Settings saved.";
        });
      },
    },
    [userF.root, orderF.root, save],
  );
  holder.replaceChildren(
    h("h3", {}, "Allowances"),
    h(
      "p",
      { class: "set-source" },
      `Source: ${s.source === "database" ? "saved" : "deployment defaults"} · last update ${s.updatedAt ? when(s.updatedAt) : "never"}`,
    ),
    form,
    settingsMsg,
  );
}

function renderAdmins(holder: HTMLElement): void {
  const a = store.adminList;
  if (!a) return;
  const items: HTMLElement[] = [];
  if (a.owner) items.push(h("li", {}, [h("span", {}, [a.owner, badge("owner", "neutral")])]));
  for (const entry of a.admins) {
    const rm = button(
      "Remove",
      () => {
        void act(adminsMsg, [rm], `Removing ${entry}…`, async () => {
          store.adminList = await adminApi.saveAdmins(a.admins.filter((x) => x !== entry));
          store.people = await adminApi.people();
          renderAdmins(holder);
          return `${entry} removed.`;
        });
      },
      { ariaLabel: `Remove ${entry}` },
    );
    const who = entry.includes("@") ? null : store.people.find((x) => x.userId === entry)?.email;
    items.push(h("li", {}, [h("span", {}, who ? `${who} (${entry})` : entry), rm]));
  }
  const input = h("input", { type: "email", autocomplete: "off", inputmode: "email" });
  const f = field("Add an admin by email", input);
  const add = button("Add admin", () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "set-add",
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
          store.adminList = await adminApi.saveAdmins([...a.admins, v]);
          store.people = await adminApi.people();
          renderAdmins(holder);
          return `${v} added.`;
        });
      },
    },
    [f.root, add],
  );
  holder.replaceChildren(
    h("h2", { tabindex: "-1" }, "Admins"),
    h("ul", { class: "set-list", "aria-label": "Admins" }, items),
    adminsMsg,
    form,
  );
}

export const view: ViewModule = { mount };
