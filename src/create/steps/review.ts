import { MAX_PAGE_REDOS, type PageView } from "../api-types";
import { askHelpLink, backButton, button, errorBox, h, picture, type StepContext, type StepModule } from "../ui";

export const step: StepModule = {
  title: "Look at your book",
  render(ctx: StepContext) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Look at your book")]);
    const o = ctx.order;
    if (!o) {
      root.append(errorBox(new Error("No order yet. Go back to the first step.")));
      return root;
    }
    const pages: PageView[] = o.pages ?? [];
    const errHolder = h("div", {});

    root.append(
      h(
        "p",
        {},
        "Here are the pages of your book. If a picture is not right, you can ask for it to be drawn again, up to 2 times for each page.",
      ),
    );
    if (o.readerUrl) {
      root.append(
        h("p", {}, [
          h("a", { href: o.readerUrl, target: "_blank", rel: "noopener" }, "Read the whole book"),
          " (opens in a new tab)",
        ]),
      );
    }
    if (!pages.length) root.append(h("p", {}, "There are no pages to show yet."));

    const cards = pages.map((p) => {
      const label = p.number === 0 ? "Cover" : `Page ${p.number}`;
      const used = p.redos;
      const redo = button(
        "Redraw",
        async () => {
          redo.disabled = true;
          errHolder.replaceChildren();
          try {
            await ctx.api.startRun(o.orderId, { until: "book", redo: { pages: [p.number] } });
            await ctx.go("progress");
          } catch (e) {
            errHolder.replaceChildren(errorBox(e));
            redo.disabled = used >= MAX_PAGE_REDOS;
          }
        },
        { disabled: used >= MAX_PAGE_REDOS, ariaLabel: `Redraw ${label.toLowerCase()}` },
      );
      return h("li", { class: "page-card" }, [
        h("p", { class: "page-label" }, label),
        p.imageUrl ? picture(p.imageUrl, label, { loading: "lazy" }) : h("p", { class: "hint" }, "No picture yet."),
        p.needsHuman
          ? h("div", { class: "error-box tight" }, [
              h("p", { class: "strong" }, "Please look at this page"),
              p.problems.length
                ? h(
                    "ul",
                    {},
                    p.problems.map((x) => h("li", {}, x)),
                  )
                : null,
            ])
          : null,
        h("p", { class: "hint" }, `${used} of ${MAX_PAGE_REDOS} redraws used`),
        redo,
      ]);
    });
    root.append(h("ul", { class: "page-grid" }, cards));

    root.append(
      errHolder,
      h("div", { class: "actions" }, [
        backButton(() => void ctx.go("summary")),
        button("Looks good", () => void ctx.go("delivery"), { primary: true, nav: true }),
      ]),
      h("p", { class: "help-ask-row" }, [askHelpLink(o.orderId)]),
    );
    return root;
  },
};
