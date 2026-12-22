import { ApiRequestError } from "../api";
import { MAX_SHEET_REDOS, type OrderView } from "../api-types";
import { plainRunStatus, runStoppedEarly, statusBlock, waitForRun } from "../run-wait";
import { backButton, button, errorBox, h, picture, restoreFocus, type StepContext, type StepModule } from "../ui";

export const step: StepModule = {
  title: "Meet the characters",
  render(ctx: StepContext) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Meet the characters")]);
    const body = h("div", {});
    const signal = ctx.signal;
    root.append(body);

    /** True while a run that is not this step's own (descriptions or the book) is going: show what is there. */
    const otherRun = (o: OrderView | null) => o?.run.state === "running" && o.run.until !== "sheets";

    async function load(): Promise<void> {
      if (otherRun(ctx.order)) {
        draw(ctx.order!);
        return;
      }
      const status = statusBlock("Drawing the characters…", "characters", ctx.signal);
      const errHolder = h("div", {});
      body.replaceChildren(
        status.root,
        errHolder,
        h("div", { class: "actions" }, [backButton(() => void ctx.go("describe"))]),
      );
      restoreFocus(root);
      if (ctx.order?.run.state === "running") status.update(ctx.order);
      const o = await waitForRun(ctx, {
        errorHolder: errHolder,
        onTick: (ord) => {
          if (ord.run.state === "running") status.update(ord);
        },
      });
      if (signal.aborted) return;
      if (o.run.state === "running") {
        errHolder.replaceChildren(h("p", {}, "We lost touch with the book maker. Reload the page to check again."));
        return;
      }
      draw(o, o.run.until === "sheets" && runStoppedEarly(o) && o.sheets ? stopNote(o) : undefined);
    }

    function stopNote(o: OrderView): HTMLElement {
      const holder = h("div", {});
      const again = button("Try again", async () => {
        again.disabled = true;
        try {
          await ctx.api.startRun(o.orderId, { until: "sheets" });
          await load();
        } catch (e) {
          holder.replaceChildren(errorBox(e));
          again.disabled = false;
        }
      });
      return h("div", { class: "error-box", role: "alert" }, [h("p", {}, plainRunStatus(o.run.status)), holder, again]);
    }

    function draw(o: OrderView, note?: HTMLElement): void {
      drawInner(o, note);
      restoreFocus(root);
    }

    function drawInner(o: OrderView, note?: HTMLElement): void {
      if (o.run.state === "running" && !otherRun(o)) return;
      if (otherRun(o) && !o.sheets) {
        body.replaceChildren(
          h("p", {}, "The characters are not drawn yet."),
          h("div", { class: "actions" }, [backButton(() => void ctx.go("describe"))]),
        );
        return;
      }
      if (o.run.state === "failed" || !o.sheets) {
        const holder = h("div", {});
        const again = button(
          "Try again",
          async () => {
            again.disabled = true;
            try {
              await ctx.api.startRun(o.orderId, { until: "sheets" });
              await load();
            } catch (e) {
              holder.replaceChildren(errorBox(e));
              again.disabled = false;
            }
          },
          { primary: true },
        );
        body.replaceChildren(
          h("div", { class: "error-box", role: "alert" }, [
            h("p", {}, "We could not draw the characters."),
            h("p", {}, plainRunStatus(o.run.status)),
          ]),
          holder,
          h("div", { class: "actions" }, [backButton(() => void ctx.go("describe")), again]),
        );
        return;
      }
      const sheets = o.sheets;
      const cards = o.family.people.map((p) => {
        const s = sheets[p.id];
        const errHolder = h("div", {});
        if (!s) return h("fieldset", { class: "person" }, [h("legend", {}, p.name), h("p", {}, "No picture yet.")]);
        const used = s.redos;
        const redraw = button(
          "Redraw",
          async () => {
            redraw.disabled = true;
            try {
              await ctx.api.startRun(o.orderId, { until: "sheets", redo: { sheets: [p.id] } });
              await load();
            } catch (e) {
              if (e instanceof ApiRequestError && e.status === 422)
                errHolder.replaceChildren(errorBox(new Error(`No redraws left for ${p.name}.`)));
              else errHolder.replaceChildren(errorBox(e));
              redraw.disabled = used >= MAX_SHEET_REDOS;
            }
          },
          { disabled: used >= MAX_SHEET_REDOS, ariaLabel: `Redraw ${p.name}` },
        );
        const edit = h(
          "a",
          {
            href: "#/describe",
            class: "btn",
            onclick: (ev: Event) => {
              ev.preventDefault();
              void ctx.go("describe");
            },
          },
          "Change the description first",
        );
        edit.setAttribute("aria-label", `Change the description of ${p.name} first`);
        return h("fieldset", { class: "person" }, [
          h("legend", {}, p.name),
          picture(s.url, `${p.name}, as drawn for the book`),
          h(
            "p",
            { class: "hint" },
            s.mode === "reference" ? "Drawn from a photo reference" : "Drawn from the description only",
          ),
          h("p", { class: "hint" }, `${used} of ${MAX_SHEET_REDOS} redraws used`),
          h("div", { class: "actions" }, [redraw, edit]),
          errHolder,
        ]);
      });
      body.replaceChildren(
        ...(note ? [note] : []),
        h(
          "p",
          {},
          "Here is how each person will look in the book. If someone does not look right, redraw them, or change the description first.",
        ),
        ...cards,
        h("div", { class: "actions" }, [
          backButton(() => void ctx.go("describe")),
          button("These look right", () => void ctx.go("dedication"), { primary: true, nav: true }),
        ]),
      );
      if (!otherRun(o)) ctx.announce("Characters ready.");
    }

    void load();
    return root;
  },
};
