import { HOSTED, wizardText } from "../hosted";
import { button, errorBox, h, type StepModule } from "../ui";

export const step: StepModule = {
  title: "Start",
  render(ctx) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Make your family's book")]);
    root.append(
      h(
        "p",
        {},
        'This makes one illustrated Hanukkah book, "The Story of Hanukkah", with your family drawn into the pictures as the Maccabee family. You add the people and a few photos, check the pictures, and get the finished book.',
      ),
      h("h2", {}, "What happens to your photos"),
      h("p", {}, wizardText(HOSTED).startPhotos),
    );
    if (ctx.order) {
      root.append(
        h("p", {}, wizardText(HOSTED).startAlready),
        h("div", { class: "actions" }, [button("Continue", () => void ctx.go("family"), { primary: true })]),
      );
      return root;
    }
    const adult = h("input", { type: "checkbox", id: "c-adult" });
    const rights = h("input", { type: "checkbox", id: "c-rights" });
    const errHolder = h("div", {});
    const start = button(
      "Start",
      async () => {
        start.disabled = true;
        errHolder.replaceChildren();
        try {
          ctx.setOrder(await ctx.api.createOrder());
          await ctx.go("family");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          start.disabled = !(adult.checked && rights.checked);
        }
      },
      { primary: true, disabled: true },
    );
    start.setAttribute("aria-describedby", "start-hint");
    const sync = () => {
      start.disabled = !(adult.checked && rights.checked);
    };
    adult.addEventListener("change", sync);
    rights.addEventListener("change", sync);
    root.append(
      h("div", { class: "check" }, [adult, h("label", { for: "c-adult" }, "I am an adult")]),
      h("div", { class: "check" }, [
        rights,
        h(
          "label",
          { for: "c-rights" },
          "I have the right to use every photo I add, including permission from the other adults pictured",
        ),
      ]),
      h("p", { class: "hint", id: "start-hint" }, "Tick both boxes to start."),
      errHolder,
      h("div", { class: "actions" }, [start]),
    );
    return root;
  },
};
