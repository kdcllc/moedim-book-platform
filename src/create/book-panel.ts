// "Your book so far": the parts of the order made up to now, from the order the wizard already holds.
// Beside the step from 60rem (a plain heading, always shown), a collapsible block above it below that.

import { DEFAULT_BOOK_ID, type OrderView, type WizardStep } from "./api-types";
import { canOpen } from "./router";
import { h } from "./ui";

const NOT_YET = "Not yet";
const DEDICATION_SHOWN = 60;

function delivery(o: OrderView): string {
  if (o.share) return "Ready and shared";
  if (o.readerUrl || o.pdfUrl) return "Ready";
  return o.run.state === "running" && o.run.until === "book" ? "Being made" : NOT_YET;
}

function rows(o: OrderView, titles: ReadonlyMap<string, string>): [string, string, WizardStep][] {
  const book = o.baseBook || DEFAULT_BOOK_ID;
  const names = o.family.people.map((p) => p.name).join(", ");
  const dedication = Array.from(o.family.dedication ?? "");
  const short = dedication.slice(0, DEDICATION_SHOWN).join("");
  const photos = Object.values(o.photos).reduce((n, list) => n + list.length, 0);
  return [
    ["Book", titles.get(book) ?? book.replace(/-/g, " "), "start"],
    ["Family", names || NOT_YET, "family"],
    ["Photos", String(photos), "photos"],
    ["Characters", String(Object.keys(o.sheets ?? {}).length), "characters"],
    ["Dedication", dedication.length > DEDICATION_SHOWN ? `${short}…` : short || NOT_YET, "dedication"],
    ["Delivery", delivery(o), "delivery"],
  ];
}

export function createBookPanel(): {
  root: HTMLElement;
  update(
    o: OrderView | null,
    current: WizardStep,
    furthest: WizardStep | null,
    titles: ReadonlyMap<string, string>,
  ): void;
} {
  const list = h("dl", {});
  const title = h("h2", { id: "book-panel-title" }, "Your book so far");
  const summary = h("summary", {});
  const details = h("details", {});
  const root = h("section", { class: "book-panel", "aria-labelledby": "book-panel-title" }, []);
  root.hidden = true;

  const wide = window.matchMedia("(min-width: 60rem)");
  const fit = () => {
    if (wide.matches) {
      root.replaceChildren(title, list);
      return;
    }
    summary.replaceChildren(title);
    details.replaceChildren(summary, list);
    details.open = false;
    root.replaceChildren(details);
  };
  wide.addEventListener("change", fit);
  fit();

  let drawn = "";
  return {
    root,
    update(o, current, furthest, titles) {
      root.hidden = !o;
      if (!o) return;
      const data = rows(o, titles).map(
        ([label, value, step]) => [label, value, step, canOpen(step, current, furthest)] as const,
      );
      // Redraw only on a change, so polling a run does not take focus from a "Change" link.
      const next = JSON.stringify(data);
      if (next === drawn) return;
      drawn = next;
      list.replaceChildren(
        ...data.map(([label, value, step, open]) => {
          const change = open
            ? h("a", { class: "book-change", href: `#/${step}` }, [
                "Change",
                h("span", { class: "sr-only" }, ` ${label.toLowerCase()}`),
              ])
            : null;
          return h("div", {}, [h("dt", {}, label), h("dd", {}, [h("span", { class: "book-value" }, value), change])]);
        }),
      );
    },
  };
}
