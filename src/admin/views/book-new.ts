// New book (`#books/new`): a short, friendly start. The title makes the web name (the book id), and the answer to
// "Do you already have the story written?" opens the matching first part of the Manuscript step.
import { BOOK_ID, type BookProjectSummary, type CatalogEntryView } from "../../create/api-types";
import { adminApi } from "../api";
import { idFromTitle, sentence } from "../book-checklist";
import { rememberStart } from "../book-start";
import { hrefOf } from "../router";
import { button, field, h, msgRegion, pageHeader, setMsg, type ViewContext } from "../ui";

const NO_ID =
  "The title has no letters or digits we can use for a web name. Type a web name with lowercase letters, digits and hyphens.";

export function renderNew(ctx: ViewContext, books: CatalogEntryView[], projects: BookProjectSummary[]): void {
  const taken = new Set([...books.map((b) => b.id), ...projects.map((p) => p.id)]);
  const title = h("input", { type: "text", maxlength: "120", required: true, autocomplete: "off" });
  const id = h("input", { type: "text", maxlength: "40", autocomplete: "off" });
  const subtitle = h("input", { type: "text", maxlength: "200" });
  const ages = h("input", { type: "text", maxlength: "40" });
  const f = {
    title: field("What is the book called?", title, "You can change it later."),
    id: field("Web name", id, "Lowercase letters, digits and hyphens, up to 40. It cannot change after saving."),
    subtitle: field("Subtitle (optional)", subtitle),
    ages: field("Ages (optional)", ages, "For example 4 to 8."),
  };
  f.title.root.classList.add("books-titlefield");
  const msg = msgRegion();
  const dup = h("p", { class: "books-dup" });
  dup.hidden = true;

  // The web name follows the title until the person types their own.
  let own = false;
  const webLine = h("p", { class: "hint books-webname" });
  const change = button("Change", () => showId(), { ariaLabel: "Change the web name" });
  const idBox = h("div", { class: "books-idbox" }, [f.id.root, dup]);
  idBox.hidden = true;
  const syncId = (): void => {
    if (own) return;
    const made = idFromTitle(title.value);
    id.value = made;
    const said = made
      ? `Web name: ${made} `
      : title.value.trim()
        ? "We could not make a web name from this title. "
        : "Web name: made from the title ";
    webLine.replaceChildren(said, change);
  };
  function showId(): void {
    own = true;
    idBox.hidden = false;
    webLine.hidden = true;
    id.focus();
  }
  const webNameProblem = (book: string): string | null => {
    dup.hidden = true;
    if (!book) return NO_ID;
    if (book === "new")
      return own
        ? '"new" cannot be a web name here. Type another one.'
        : 'A web name "new" is not allowed. Add a word to the title, or change the web name.';
    if (!BOOK_ID.test(book)) return "Use lowercase letters, digits and hyphens, up to 40 characters.";
    if (taken.has(book)) {
      dup.replaceChildren(h("a", { href: hrefOf("books", book) }, `Open ${book}`));
      dup.hidden = false;
      return "A book with this web name already exists. Change the web name, or open that book.";
    }
    return null;
  };
  // A web name that is taken shows when the person leaves the title field.
  title.addEventListener("blur", () => {
    const book = id.value.trim();
    if (!title.value.trim() || !book || !taken.has(book)) return;
    idBox.hidden = false;
    webLine.hidden = true;
    f.id.setError(webNameProblem(book));
  });
  title.addEventListener("input", syncId);
  syncId();

  const choice = (value: "write" | "upload", label: string, text: string, checked: boolean): HTMLElement => {
    const radio = h("input", { type: "radio", name: "have-story", value, id: `have-${value}` });
    radio.checked = checked;
    return h("label", { class: "books-choice", for: radio.id }, [
      radio,
      h("span", { class: "books-choice-text" }, [h("strong", {}, label), h("span", {}, text)]),
    ]);
  };
  const choices = h("fieldset", { class: "books-choices" }, [
    h("legend", {}, "Do you already have the story written?"),
    choice(
      "write",
      "No, help me write it",
      "You describe the book, get an outline, then page drafts you can edit.",
      true,
    ),
    choice(
      "upload",
      "Yes, I have a Word or LibreOffice file",
      "You upload the file and we read the pages from it.",
      false,
    ),
  ]);

  const save = button("Start the book", () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "books-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        for (const x of Object.values(f)) x.setError(null);
        dup.hidden = true;
        const name = title.value.trim();
        const book = id.value.trim();
        const bad = (x: keyof typeof f, text: string): void => {
          if (x === "id") showId();
          f[x].setError(text);
          form.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
        };
        if (!name) return bad("title", "Enter a title.");
        const why = webNameProblem(book);
        if (why) return bad("id", why);
        const upload = form.querySelector<HTMLInputElement>("#have-upload")?.checked ?? false;
        rememberStart(book, upload ? "upload" : "describe");
        save.disabled = true;
        setMsg(msg, "Starting the book…");
        void adminApi
          .createProject({
            id: book,
            title: name,
            ...(subtitle.value.trim() ? { subtitle: subtitle.value.trim() } : {}),
            ...(ages.value.trim() ? { ages: ages.value.trim() } : {}),
          })
          .then(() => ctx.navigate(hrefOf("books", book, "manuscript", upload ? "upload" : "describe")))
          .catch((err) => {
            save.disabled = false;
            setMsg(msg, `That did not work. ${sentence(err instanceof Error ? err.message : "")}`, true);
          });
      },
    },
    [
      h("fieldset", {}, [f.title.root, webLine, idBox, choices, f.subtitle.root, f.ages.root]),
      h("div", { class: "books-actions" }, [save, button("Cancel", () => ctx.navigate("#books"))]),
      msg,
    ],
  );
  ctx.root.replaceChildren(
    pageHeader("New book", "Answer two questions. Then we lead you through the story, the pictures and publishing."),
    form,
  );
}
