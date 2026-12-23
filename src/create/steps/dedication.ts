import { MAX_DEDICATION, MAX_TITLE } from "../api-types";
import {
  backButton,
  button,
  errorBox,
  field,
  focusFirstInvalid,
  h,
  nextId,
  type StepContext,
  type StepModule,
} from "../ui";

const titlePlaceholder = (bookTitle: string): string => `${bookTitle}, for the … Family`;

export const step: StepModule = {
  title: "Title and dedication",
  render(ctx: StepContext) {
    const o = ctx.order;
    const title = h("input", {
      type: "text",
      maxlength: MAX_TITLE,
      autocomplete: "off",
      placeholder: titlePlaceholder("The Story of Hanukkah"),
    });
    // A book other than Hanukkah shows its own title in the example (the catalog knows it; a failed fetch keeps the default).
    if (o && o.baseBook !== "hanukkah") {
      void Promise.resolve()
        .then(() => ctx.api.getCatalog())
        .then((c) => {
          const t = c.books.find((b) => b.id === o.baseBook)?.title;
          if (t) title.placeholder = titlePlaceholder(t);
        })
        .catch(() => {});
    }
    title.value = o?.family.titleLine ?? "";
    const ded = h("textarea", { rows: 4, maxlength: MAX_DEDICATION });
    ded.value = o?.family.dedication ?? "";
    const tc = h("p", { class: "hint", id: nextId("title-count") }, "");
    const dc = h("p", { class: "hint", id: nextId("ded-count") }, "");
    const tf = field("Title line (optional)", title, "Shown on the cover under the book's name.", [tc.id]);
    const df = field("Dedication (optional)", ded, "A few words for the first page, such as who the book is for.", [
      dc.id,
    ]);
    const upd = () => {
      tc.textContent = `${title.value.length} of ${MAX_TITLE} characters`;
      dc.textContent = `${ded.value.length} of ${MAX_DEDICATION} characters`;
    };
    upd();
    title.addEventListener("input", () => {
      upd();
      tf.setError(null);
    });
    ded.addEventListener("input", () => {
      upd();
      df.setError(null);
    });
    const errHolder = h("div", {});

    const next = button(
      "Next",
      async () => {
        errHolder.replaceChildren();
        const cur = ctx.order;
        if (!cur) {
          errHolder.replaceChildren(errorBox(new Error("No order yet. Go back to the first step.")));
          return;
        }
        const t = title.value.trim();
        const d = ded.value.trim();
        let bad = false;
        if (t.length > MAX_TITLE) {
          tf.setError(`Use at most ${MAX_TITLE} characters.`);
          bad = true;
        }
        if (d.length > MAX_DEDICATION) {
          df.setError(`Use at most ${MAX_DEDICATION} characters.`);
          bad = true;
        }
        if (bad) {
          focusFirstInvalid(root);
          return;
        }
        next.disabled = true;
        try {
          ctx.setOrder(
            await ctx.api.putFamily(cur.orderId, {
              people: cur.family.people,
              titleLine: t || null,
              dedication: d || null,
            }),
          );
          await ctx.go("summary");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          next.disabled = false;
        }
      },
      { primary: true },
    );

    const root = h("section", {}, [
      h("h1", { tabindex: "-1" }, "Title and dedication"),
      h("p", {}, "Both are optional. You can leave them empty."),
      tf.root,
      tc,
      df.root,
      dc,
      errHolder,
      h("div", { class: "actions" }, [backButton(() => void ctx.go("characters")), next]),
    ]);
    return root;
  },
};
