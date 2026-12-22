import { ApiRequestError } from "../api";
import type { OrderView } from "../api-types";
import { ALLOWANCE_USED_UP, ALLOWANCE_USED_UP_LINES, allowanceUsedUp, HOSTED, wizardText } from "../hosted";
import { PIPELINE, plainRunStatus, statusBlock, waitForRun } from "../run-wait";
import { backButton, button, errorBox, h, restoreFocus, type StepContext, type StepModule } from "../ui";

const usd = (n: number) => `$${n.toFixed(2)}`;

export const step: StepModule = {
  title: "Making your book",
  render(ctx: StepContext) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Making your book")]);
    const body = h("div", {});
    root.append(body);

    function checklist(o: OrderView): HTMLElement {
      const running = o.run.state === "running";
      let workingMarked = false;
      const items = PIPELINE.map(([key, label]) => {
        const value = o.run.steps[key];
        let mark = "waiting";
        if (value === "done") mark = "done";
        else if (value === "failed") mark = "failed";
        else if (running && !workingMarked) {
          mark = "working";
          workingMarked = true;
        }
        const text =
          mark === "done"
            ? "done"
            : mark === "working"
              ? "working on it"
              : mark === "failed"
                ? "did not finish"
                : "waiting";
        return h("li", {}, `${label}: ${text}`);
      });
      return h("ol", { "aria-label": "Steps to make the book" }, items);
    }

    async function restart(
      o: OrderView,
      req: { capUsd?: number },
      btn: HTMLButtonElement,
      holder: HTMLElement,
    ): Promise<void> {
      btn.disabled = true;
      holder.replaceChildren();
      try {
        await ctx.api.startRun(o.orderId, { until: "book", ...req });
        await load();
      } catch (e) {
        if (HOSTED && e instanceof ApiRequestError && e.status === 402) {
          // The box above says "Nothing is lost. You can let it continue..."; swap that line for the reassurance so it shows once.
          const above = body.querySelector(".error-box")?.lastElementChild;
          if (above) above.textContent = ALLOWANCE_USED_UP_LINES[0]!;
          holder.replaceChildren(h("div", { class: "error-box", role: "alert" }, [h("p", {}, ALLOWANCE_USED_UP)]));
          btn.hidden = true;
        } else {
          holder.replaceChildren(errorBox(e));
          btn.disabled = false;
        }
      }
    }

    function problem(o: OrderView, lines: string[], actions: (holder: HTMLElement) => HTMLElement[]): void {
      const holder = h("div", {});
      body.replaceChildren(
        h(
          "div",
          { class: "error-box", role: "alert" },
          lines.map((l) => h("p", {}, l)),
        ),
        checklist(o),
        holder,
        h("div", { class: "actions" }, [backButton(() => void ctx.go("summary")), ...actions(holder)]),
      );
      restoreFocus(root);
    }

    /** Hosted spend-cap stop: a higher limit is offered unless the free allowance is used up (then its own message). */
    function spendCapProblem(o: OrderView, usedUp: boolean): void {
      problem(
        o,
        [
          `The book stopped before the end. It reached its spending limit; so far ${usd(o.cost.spentUsd)} has been used.`,
          ...(usedUp ? ALLOWANCE_USED_UP_LINES : ["Nothing is lost. You can let it continue with a higher limit."]),
        ],
        (holder) => {
          if (usedUp) return [];
          const go = button(
            `Continue with a ${usd(o.cost.capUsd + 10)} limit`,
            () => void restart(o, { capUsd: o.cost.capUsd + 10 }, go, holder),
            { primary: true },
          );
          return [go];
        },
      );
    }

    function draw(o: OrderView): void {
      if (o.run.state === "running") return;
      const status = o.run.status;
      if (o.run.state === "done") {
        void ctx.go("review");
        return;
      }

      if (o.run.state === "stopped" && status === "stopped: spend cap") {
        if (HOSTED) {
          void (async () => {
            const left = await ctx.api.getEstimate(o.orderId).then(
              (e) => e.allowanceLeftUsd,
              () => undefined,
            );
            if (ctx.signal.aborted) return;
            spendCapProblem(o, allowanceUsedUp(left));
          })();
          return;
        }
        const next = o.cost.capUsd + 10;
        problem(
          o,
          [
            `The book stopped before the end. It reached the spending limit of ${usd(o.cost.capUsd)}; so far ${usd(o.cost.spentUsd)} has been used.`,
            "Nothing is lost. You can let it continue with a higher limit.",
          ],
          (holder) => {
            const go = button(
              `Continue with a ${usd(next)} limit`,
              () => void restart(o, { capUsd: next }, go, holder),
              { primary: true },
            );
            return [go];
          },
        );
        return;
      }
      if (o.run.state === "stopped" && status === "stopped: missing key") {
        problem(o, wizardText(HOSTED).stoppedMissingKey, (holder) => {
          const again = button("Try again", () => void restart(o, {}, again, holder), { primary: true });
          return [again];
        });
        return;
      }
      if (status === "pdf failed") {
        problem(
          o,
          [
            "Your book is ready, but the print PDF could not be made.",
            "You can read the book now, or try making the PDF again.",
          ],
          (holder) => {
            const again = button("Try again", () => void restart(o, {}, again, holder), { primary: true });
            return [again, button("Look at the book", () => void ctx.go("review"))];
          },
        );
        return;
      }
      if (o.run.state === "failed") {
        const failed = PIPELINE.find(([k]) => o.run.steps[k] === "failed");
        problem(
          o,
          [
            "The book could not be finished.",
            failed
              ? `Something went wrong at "${failed[1]}". Nothing is lost; you can try again.`
              : `${plainRunStatus(status)} Nothing is lost; you can try again.`,
          ],
          (holder) => {
            const again = button("Try again", () => void restart(o, {}, again, holder), { primary: true });
            return [again];
          },
        );
        return;
      }
      if (o.run.state === "idle" && o.readerUrl) {
        problem(
          o,
          [
            "The last run did not finish.",
            "Your book is still here. You can continue it, or look at the book as it is.",
          ],
          (holder) => {
            const go = button("Continue", () => void restart(o, {}, go, holder), { primary: true });
            return [go, button("Look at the book", () => void ctx.go("review"))];
          },
        );
        return;
      }
      // idle or another stop with no finished book, e.g. the dev server was restarted mid-run
      const interrupted = o.run.state === "idle";
      problem(
        o,
        [
          interrupted ? "The last run did not finish." : `The book stopped before the end. ${plainRunStatus(status)}`,
          "You can continue it from where it stopped.",
        ],
        (holder) => {
          const go = button("Continue", () => void restart(o, {}, go, holder), { primary: true });
          return [go];
        },
      );
    }

    async function load(): Promise<void> {
      const status = statusBlock("", "making", ctx.signal);
      const list = h("div", {});
      const errHolder = h("div", {});
      body.replaceChildren(
        h(
          "p",
          {},
          "We are making your book. This usually takes 10 to 20 minutes; you can close this page and come back.",
        ),
        status.root,
        list,
        errHolder,
      );
      restoreFocus(root);
      if (ctx.order?.run.state === "running") {
        status.update(ctx.order);
        list.replaceChildren(checklist(ctx.order));
      }
      const o = await waitForRun(ctx, {
        errorHolder: errHolder,
        onTick: (ord) => {
          if (ord.run.state !== "running") return;
          status.update(ord);
          list.replaceChildren(checklist(ord));
        },
      });
      if (ctx.signal.aborted || o.run.state === "running") return;
      draw(o);
    }

    void load();
    return root;
  },
};
