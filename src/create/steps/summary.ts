import type { EstimateView, OrderView } from "../api-types";
import { HOSTED, wizardText } from "../hosted";
import { ROLE_LABELS } from "../labels";
import { backButton, button, errorBox, h, type StepContext, type StepModule } from "../ui";

const usd = (n: number) => `$${n.toFixed(2)}`;

export const step: StepModule = {
  title: "Ready to make your book",
  render(ctx: StepContext) {
    const signal = ctx.signal;
    const o: OrderView | null = ctx.order;
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Ready to make your book")]);
    if (!o) {
      root.append(errorBox(new Error("No order yet. Go back to the first step.")));
      return root;
    }

    const how = (p: OrderView["family"]["people"][number]): string => {
      const s = o.sheets?.[p.id];
      const mode = s?.mode ?? p.mode;
      return mode === "reference" ? "drawn from a photo" : "drawn from a description";
    };

    const estimate = h("p", { role: "status", "aria-live": "polite" }, "Working out the cost…");
    const errHolder = h("div", {});
    const make = button(
      "Make my book",
      async () => {
        errHolder.replaceChildren();
        make.disabled = true;
        try {
          await ctx.api.startRun(o.orderId, { until: "book" });
          await ctx.go("progress");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          make.disabled = false;
        }
      },
      { primary: true },
    );

    root.append(
      h("h2", {}, "Who is in the book"),
      h(
        "ul",
        {},
        o.family.people.map((p) => h("li", {}, `${p.name} (${ROLE_LABELS[p.role]}), ${how(p)}`)),
      ),
      h("h2", {}, "Title and dedication"),
      h("p", {}, `Title line: ${o.family.titleLine || "none (the usual title)"}`),
      h("p", {}, `Dedication: ${o.family.dedication || "none"}`),
      h("h2", {}, "What you will get"),
      h("ul", {}, [
        h("li", {}, "Your book, to read on screen"),
        h("li", {}, "A print PDF"),
        h("li", {}, "Coloring pages"),
      ]),
      h("h2", {}, "Cost"),
      estimate,
      h("p", {}, wizardText(HOSTED).freeNote),
      errHolder,
      h("div", { class: "actions" }, [backButton(() => void ctx.go("dedication")), make]),
    );

    ctx.api
      .getEstimate(o.orderId)
      .then((e: EstimateView) => {
        if (signal.aborted) return;
        estimate.textContent = `The pictures will cost about ${usd(e.expectedUsd)}, at most ${usd(e.worstUsd)} with redraws. This book stops before spending more than ${usd(e.capUsd)}.${typeof e.allowanceLeftUsd === "number" ? ` You have ${usd(e.allowanceLeftUsd)} left of your free allowance.` : ""}`;
      })
      .catch(() => {
        if (signal.aborted) return;
        estimate.textContent = `We could not work out the cost just now. This book stops before spending more than ${usd(o.cost.capUsd)}. You can still continue.`;
      });
    return root;
  },
};
