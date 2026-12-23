import { HOSTED, wizardText } from "../hosted";
import { button, errorBox, h, type StepModule } from "../ui";

const AFTER_INTRO = "You add the people and a few photos, check the pictures, and get the finished book.";
const HANUKKAH_INTRO = `This makes one illustrated Hanukkah book, "The Story of Hanukkah", with your family drawn into the pictures as the Maccabee family. ${AFTER_INTRO}`;
const introFor = (id: string, title: string): string =>
  id === "hanukkah"
    ? HANUKKAH_INTRO
    : `This makes one illustrated book, "${title}", with your family drawn into the pictures. ${AFTER_INTRO}`;

export const step: StepModule = {
  title: "Start",
  async render(ctx) {
    const root = h("section", {}, [h("h1", { tabindex: "-1" }, "Make your family's book")]);
    const intro = h("p", { id: "start-intro" }, HANUKKAH_INTRO);
    root.append(intro, h("h2", {}, "What happens to your photos"), h("p", {}, wizardText(HOSTED).startPhotos));
    if (ctx.order) {
      root.append(
        h("p", {}, wizardText(HOSTED).startAlready),
        h("div", { class: "actions" }, [button("Continue", () => void ctx.go("family"), { primary: true })]),
      );
      return root;
    }
    // Which book? Asked only when two or more published books can be personalized; a failed fetch hides it.
    let books: { id: string; title: string }[] = [];
    try {
      books = (await ctx.api.getCatalog()).books
        .filter((b) => b.status === "published" && b.personalizable)
        .map((b) => ({ id: b.id, title: b.title }));
    } catch {
      books = [];
    }
    const choose = books.length >= 2;
    let chosen = books.some((b) => b.id === "hanukkah") ? "hanukkah" : (books[0]?.id ?? "hanukkah");
    const titleOf = (id: string) => books.find((b) => b.id === id)?.title ?? "";
    // One personalizable book that is not Hanukkah: the order is for it, so the text names it.
    if (choose || chosen !== "hanukkah") intro.textContent = introFor(chosen, titleOf(chosen));
    const choice = choose
      ? h("fieldset", { class: "book-choice" }, [
          h("legend", {}, "Which book?"),
          ...books.map((b) => {
            const input = h("input", { type: "radio", name: "base-book", id: `book-${b.id}`, value: b.id });
            input.checked = b.id === chosen;
            input.addEventListener("change", () => {
              if (!input.checked) return;
              chosen = b.id;
              intro.textContent = introFor(b.id, b.title);
            });
            return h("div", { class: "check" }, [input, h("label", { for: `book-${b.id}` }, b.title)]);
          }),
        ])
      : null;
    const adult = h("input", { type: "checkbox", id: "c-adult" });
    const rights = h("input", { type: "checkbox", id: "c-rights" });
    const errHolder = h("div", {});
    const start = button(
      "Start",
      async () => {
        start.disabled = true;
        errHolder.replaceChildren();
        try {
          ctx.setOrder(await ctx.api.createOrder(choose || chosen !== "hanukkah" ? chosen : undefined));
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
    if (choice) root.append(choice);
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
