import type { OrderView, ShareView } from "../api-types";
import { HOSTED, wizardText } from "../hosted";
import { askHelpLink, backButton, button, errorBox, field, h, type StepContext, type StepModule } from "../ui";

/** The full link a person can send: the share path made absolute against this site. */
export function absoluteShareUrl(share: ShareView, origin: string = location.origin): string {
  return new URL(share.url, origin).href;
}

/** "Share with family": create, copy, replace and stop a read-only link; state comes from order.share. */
function sharePanel(ctx: StepContext, o: OrderView): HTMLElement {
  const signal = ctx.signal; // this step's signal, captured now (ctx.signal is a getter for the current step)
  let share: ShareView | null = o.share ?? null;
  const body = h("div", {});
  const errHolder = h("div", {});
  const status = h("p", { class: "share-status", role: "status", "aria-live": "polite" });
  let copiedTimer = 0;
  signal.addEventListener("abort", () => window.clearTimeout(copiedTimer), { once: true });

  const say = (msg: string) => {
    status.textContent = msg;
    window.clearTimeout(copiedTimer);
    if (msg)
      copiedTimer = window.setTimeout(() => {
        status.textContent = "";
      }, 4000);
  };
  const remember = (next: ShareView | null) => {
    share = next;
    if (ctx.order) ctx.setOrder({ ...ctx.order, share: next });
  };

  async function run(btns: HTMLButtonElement[], work: () => Promise<void>): Promise<void> {
    errHolder.replaceChildren();
    btns.forEach((b) => {
      b.disabled = true;
    });
    try {
      await work();
    } catch (e) {
      if (signal.aborted) return;
      errHolder.replaceChildren(errorBox(e));
      btns.forEach((b) => {
        b.disabled = false;
      });
    }
  }

  function draw(): void {
    if (!share) {
      const create = button(
        "Create a link",
        () =>
          void run([create], async () => {
            const made = await ctx.api.createShare(o.orderId);
            if (signal.aborted) return;
            remember(made);
            say("Link created.");
            draw();
            body.querySelector<HTMLInputElement>("input")?.focus();
          }),
        { primary: true },
      );
      body.replaceChildren(h("div", { class: "actions" }, [create]));
      return;
    }
    const link = absoluteShareUrl(share);
    const input = h("input", {
      type: "text",
      name: "share-link",
      autocomplete: "off",
      spellcheck: "false",
      readonly: true,
    });
    input.value = link;
    const f = field("Link to the book", input, "Anyone with this link can read the book.");
    const copy = button(
      "Copy link",
      async () => {
        try {
          await navigator.clipboard.writeText(link);
          if (!signal.aborted) say("Copied");
        } catch {
          if (signal.aborted) return;
          input.focus();
          input.select();
          say("Select the link and copy it (Ctrl+C, or Cmd+C on a Mac).");
        }
      },
      { primary: true },
    );
    const fresh = button(
      "Make a new link",
      () =>
        void run([fresh, stop, copy], async () => {
          const made = await ctx.api.createShare(o.orderId);
          if (signal.aborted) return;
          remember(made);
          say("New link made. The old link no longer works.");
          draw();
          body.querySelector<HTMLInputElement>("input")?.focus(); // draw() replaced the focused button
        }),
    );
    const stop = button("Stop sharing", () => {
      confirmBox.hidden = false;
      stop.disabled = true;
      no.focus();
    });
    const yes = button(
      "Yes, stop sharing",
      () =>
        void run([yes, no], async () => {
          await ctx.api.revokeShare(o.orderId);
          if (signal.aborted) return;
          remember(null);
          say("Sharing stopped. The link no longer works.");
          draw();
          body.querySelector<HTMLButtonElement>("button")?.focus(); // draw() replaced the focused button
        }),
      { primary: true },
    );
    const no = button("No, keep sharing", () => {
      confirmBox.hidden = true;
      stop.disabled = false;
      stop.focus();
    });
    const confirmBox = h("div", { class: "confirm-box", role: "alertdialog", "aria-labelledby": "share-stop-title" }, [
      h("p", { id: "share-stop-title", class: "strong" }, "Stop sharing?"),
      h("p", {}, "The link will stop working for everyone who has it. You can make a new one any time."),
      h("div", { class: "actions" }, [yes, no]),
    ]);
    confirmBox.hidden = true;
    body.replaceChildren(
      f.root,
      h("div", { class: "actions" }, [copy, fresh, stop]),
      h("p", { class: "hint" }, "“Make a new link” gives you a new address; the old link stops working."),
      confirmBox,
    );
  }

  draw();
  return h("div", { class: "share-panel" }, [
    h("h2", {}, "Share with family"),
    h(
      "p",
      {},
      "Anyone with the link can read the book, without signing in. They cannot change it or make a book of their own.",
    ),
    body,
    status,
    errHolder,
  ]);
}

export const step: StepModule = {
  title: "Your book is ready",
  render(ctx: StepContext) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Your book is ready")]);
    const o = ctx.order;
    if (!o) {
      root.append(errorBox(new Error("No order yet. Go back to the first step.")));
      return root;
    }

    const links: HTMLElement[] = [];
    if (o.readerUrl) {
      links.push(
        h("a", { class: "btn primary", href: o.readerUrl, target: "_blank", rel: "noopener" }, "Read your book"),
      );
    }
    if (o.pdfUrl) {
      links.push(h("a", { class: "btn", href: o.pdfUrl, download: `${o.orderId}.pdf` }, "Download the print PDF"));
    }
    root.append(
      h("p", {}, "Your family's book is finished."),
      h("div", { class: "actions" }, links),
      h("p", {}, wizardText(HOSTED).deliveryKept),
      h("p", {}, wizardText(HOSTED).freeNote),
      sharePanel(ctx, o),
      h("h2", {}, "Delete everything"),
      h("p", {}, "When you are done, you can remove everything that was made for this book."),
    );

    const errHolder = h("div", {});
    const confirmBox = h("div", { class: "confirm-box danger", role: "alertdialog", "aria-labelledby": "del-title" });
    confirmBox.hidden = true;
    const del = button("Delete everything", () => {
      confirmBox.hidden = false;
      del.disabled = true;
      no.focus();
    });
    const yes = button(
      "Yes, delete everything",
      async () => {
        yes.disabled = true;
        no.disabled = true;
        errHolder.replaceChildren();
        try {
          await ctx.api.deleteOrder(o.orderId);
          ctx.resetOrder();
          ctx.flash(wizardText(HOSTED).deleted);
          await ctx.go("start");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          yes.disabled = false;
          no.disabled = false;
        }
      },
      { primary: true },
    );
    const no = button("No, keep my book", () => {
      confirmBox.hidden = true;
      del.disabled = false;
      del.focus();
    });
    confirmBox.append(
      h("p", { id: "del-title", class: "strong" }, "Delete everything?"),
      h("p", {}, wizardText(HOSTED).deleteConfirm),
      h("div", { class: "actions" }, [yes, no]),
    );
    root.append(
      h("div", { class: "actions" }, [del]),
      confirmBox,
      errHolder,
      h("div", { class: "actions" }, [backButton(() => void ctx.go("review"), "Back to the pages")]),
      h("p", { class: "help-ask-row" }, [askHelpLink(o.orderId)]),
    );
    return root;
  },
};
