import { ApiRequestError } from "../api";
import type { OrderView, PersonInput } from "../api-types";
import { plainRunStatus, runStoppedEarly, statusBlock, waitForRun } from "../run-wait";
import { backButton, button, errorBox, field, h, nextId, restoreFocus, type StepContext, type StepModule } from "../ui";

const MAX_DESC = 600;

export const step: StepModule = {
  title: "Check the descriptions",
  render(ctx: StepContext) {
    const signal = ctx.signal;
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Check the descriptions")]);
    const body = h("div", {});
    root.append(body);

    const dirty = new Map<string, () => Promise<boolean>>();

    /** True while a run that is not this step's own (sheets or the book) is going: show what is there. */
    const otherRun = (o: OrderView | null) => o?.run.state === "running" && o.run.until !== "descriptions";

    async function load(): Promise<void> {
      dirty.clear();
      if (otherRun(ctx.order)) {
        draw(ctx.order!);
        return;
      }
      const status = statusBlock("Checking photos and describing each person…", "describe", ctx.signal);
      const errHolder = h("div", {});
      body.replaceChildren(
        status.root,
        errHolder,
        h("div", { class: "actions" }, [backButton(() => void ctx.go("photos"))]),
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
      draw(o);
    }

    function stopped(o: OrderView): HTMLElement {
      const again = button(
        "Try again",
        async () => {
          again.disabled = true;
          try {
            await ctx.api.startRun(o.orderId, { until: "descriptions" });
            await load();
          } catch (e) {
            holder.replaceChildren(errorBox(e));
            again.disabled = false;
          }
        },
        { primary: true },
      );
      const holder = h("div", {});
      return h("div", {}, [
        h("div", { class: "error-box", role: "alert" }, [
          h("p", {}, "We could not finish checking the photos."),
          h("p", {}, plainRunStatus(o.run.status)),
        ]),
        holder,
        h("div", { class: "actions" }, [backButton(() => void ctx.go("photos")), again]),
      ]);
    }

    function personCard(p: PersonInput, o: OrderView): HTMLElement {
      const checks = o.checks?.[p.id] ?? [];
      const allBad = checks.length > 0 && checks.every((c) => !c.usable);
      const descOnly = p.mode === "described" || allBad;
      const desc = o.descriptions?.[p.id];
      const ta = h("textarea", { rows: 5, maxlength: MAX_DESC });
      ta.value = desc?.description ?? "";
      const counter = h("p", { class: "hint", id: nextId("desc-count") }, "");
      const f = field(`How should we draw ${p.name}?`, ta, undefined, [counter.id]);
      const saved = h(
        "p",
        { class: "hint", role: "status", "aria-live": "polite" },
        desc?.edited ? "Your edit is saved." : "",
      );
      let last = ta.value;
      const upd = () => {
        counter.textContent = `${ta.value.length} of ${MAX_DESC} characters`;
      };
      upd();
      ta.addEventListener("input", () => {
        upd();
        f.setError(null);
        saved.textContent = "";
      });

      async function save(): Promise<boolean> {
        const v = ta.value.trim();
        if (!v) {
          f.setError("Write a short description (1 to 600 characters).");
          ta.focus();
          return false;
        }
        if (v.length > MAX_DESC) {
          f.setError(`Use at most ${MAX_DESC} characters.`);
          ta.focus();
          return false;
        }
        if (ta.value === last) return true;
        try {
          ctx.setOrder(await ctx.api.putDescription(o.orderId, p.id, v));
          last = ta.value;
          saved.textContent = "Saved.";
          return true;
        } catch (e) {
          f.setError(
            e instanceof ApiRequestError ? [e.error, ...e.problems].join(" ") : "The description could not be saved.",
          );
          return false;
        }
      }
      dirty.set(p.id, save);
      const saveBtn = button("Save", () => void save(), { ariaLabel: `Save the description for ${p.name}` });

      const photoNotes = checks.length
        ? h(
            "ul",
            {},
            checks.map((c) =>
              h(
                "li",
                {},
                c.usable
                  ? `Photo ${c.n}: looks good.`
                  : `Photo ${c.n}: cannot be used${c.problems.length ? ` — ${c.problems.join(" ")}` : "."}`,
              ),
            ),
          )
        : null;

      return h("fieldset", { class: "person" }, [
        h("legend", {}, p.name),
        photoNotes,
        descOnly ? h("p", {}, `We will draw ${p.name} from the description only.`) : null,
        f.root,
        counter,
        h("div", { class: "actions" }, [saveBtn]),
        saved,
      ]);
    }

    function draw(o: OrderView): void {
      drawInner(o);
      restoreFocus(root);
    }

    function drawInner(o: OrderView): void {
      if (o.run.state === "running" && !otherRun(o)) return;
      if (otherRun(o) && !o.descriptions) {
        body.replaceChildren(
          h("p", {}, "The descriptions are not written yet."),
          h("div", { class: "actions" }, [backButton(() => void ctx.go("photos"))]),
        );
        return;
      }
      if ((o.run.until === "descriptions" && runStoppedEarly(o)) || !o.descriptions) {
        body.replaceChildren(stopped(o));
        return;
      }
      const errHolder = h("div", {});
      const next = button(
        "Draw the characters",
        async () => {
          errHolder.replaceChildren();
          next.disabled = true;
          try {
            for (const save of dirty.values()) {
              if (!(await save())) {
                next.disabled = false;
                return;
              }
            }
            await ctx.api.startRun(o.orderId, { until: "sheets" });
            await ctx.go("characters");
          } catch (e) {
            errHolder.replaceChildren(errorBox(e));
            next.disabled = false;
          }
        },
        { primary: true },
      );
      body.replaceChildren(
        h(
          "p",
          {},
          "Here is what we saw in each photo, and how we will describe each person to the artist. Change anything that is not right.",
        ),
        ...o.family.people.map((p) => personCard(p, o)),
        errHolder,
        h("div", { class: "actions" }, [backButton(() => void ctx.go("photos")), next]),
      );
    }

    void load();
    return root;
  },
};
