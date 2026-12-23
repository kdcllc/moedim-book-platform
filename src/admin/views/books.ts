// Books (`#books`): the catalog list, the New book stepper (`#books/new`, `#books/<id>/setup`) and the editor
// (`#books/<id>/edit`). Contract: docs/family-book/admin-design.md, New book stepper.

import type { CatalogEntryView } from "../../create/api-types";
import { DEFAULT_BOOK_ID } from "../../create/api-types";
import { adminApi } from "../api";
import { checklistFor, commandsFor, type Probes, probeEntry } from "../book-checklist";
import { detailsForm, inputFromEntry, problem, statusBadge } from "../catalog";
import { hrefOf } from "../router";
import {
  button,
  checklistItem,
  emptyState,
  field,
  h,
  head,
  loadingState,
  msgRegion,
  pageHeader,
  row,
  setMsg,
  stepper,
  tableWrap,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import "./books.css";

/** A result carried over a route change (shown once by the next books page). */
let flash = "";
const STEPS = ["Details", "Files", "Review", "Publish"];

const bookHash = (id: string, ...rest: string[]): string => hrefOf("books", id, ...rest);

async function loadBooks(): Promise<CatalogEntryView[]> {
  return (await adminApi.listCatalog()).books;
}

async function mount(ctx: ViewContext, params: string[]): Promise<void> {
  const [first, second] = params;
  ctx.root.append(loadingState());
  let books: CatalogEntryView[];
  let source: "database" | "built-in" = "database";
  try {
    if (!first) {
      const list = await adminApi.listCatalog();
      books = list.books;
      source = list.source;
    } else books = await loadBooks();
  } catch (e) {
    ctx.root.replaceChildren(pageHeader("Books"));
    ctx.root.append(
      h("p", { class: "adm-msg bad", "aria-live": "polite" }, `The books could not be loaded. ${problem(e)}`),
    );
    return;
  }
  if (!first) return renderList(ctx, books, source);
  if (first === "new" && !second) return renderStepper(ctx, books, null);
  const entry = books.find((b) => b.id === first) ?? null;
  if (!entry) {
    ctx.root.replaceChildren(
      pageHeader("Books"),
      emptyState(
        `There is no book with the id ${first}.`,
        button("Back to Books", () => ctx.navigate("#books")),
      ),
    );
    return;
  }
  if (second === "edit") return renderEdit(ctx, books, entry);
  if (second === "setup") return renderStepper(ctx, books, entry);
  ctx.navigate("#books");
}

// --- list ---
function renderList(ctx: ViewContext, books: CatalogEntryView[], source: "database" | "built-in"): void {
  const msg = msgRegion();
  if (flash) setMsg(msg, flash);
  flash = "";
  let confirming: string | null = null;
  const holder = h("div", { class: "books-list" });

  const reload = async (): Promise<void> => {
    try {
      books = await loadBooks();
    } catch (e) {
      setMsg(msg, `The books could not be loaded. ${problem(e)}`, true);
    }
    draw();
  };

  const actions = (b: CatalogEntryView): HTMLElement => {
    if (confirming === b.id) {
      return h("span", { class: "books-actions" }, [
        h("span", {}, `Delete ${b.id}?`),
        button(
          "Yes, delete",
          () => {
            setMsg(msg, "Deleting…");
            void adminApi
              .deleteCatalog(b.id)
              .then(async () => {
                confirming = null;
                await reload();
                setMsg(msg, `Deleted ${b.id}.`);
              })
              .catch((err) => setMsg(msg, `That did not work. ${problem(err)}`, true));
          },
          { primary: true, ariaLabel: `Yes, delete ${b.id}` },
        ),
        button(
          "Keep it",
          () => {
            confirming = null;
            draw();
          },
          { ariaLabel: `Keep ${b.id}` },
        ),
      ]);
    }
    return h("span", { class: "books-actions" }, [
      button("Edit", () => ctx.navigate(bookHash(b.id, "edit")), { ariaLabel: `Edit ${b.id}` }),
      b.status === "draft"
        ? button("Continue setup", () => ctx.navigate(bookHash(b.id, "setup")), {
            ariaLabel: `Continue setup of ${b.id}`,
          })
        : false,
      b.id === DEFAULT_BOOK_ID
        ? false
        : button(
            "Delete",
            () => {
              confirming = b.id;
              draw();
            },
            { ariaLabel: `Delete ${b.id}` },
          ),
    ]);
  };

  function draw(): void {
    const table = h("table", { class: "adm-table" }, [
      h("caption", { class: "sr-only" }, "Books in the catalog"),
      head(["Title", "Id", "Status", "Version", "Personalizable", "Sort order", "Updated", "Actions"], [5]),
      h(
        "tbody",
        {},
        books.map((b) =>
          row(
            [
              b.title,
              b.id,
              statusBadge(b.status),
              b.version,
              b.personalizable ? "yes" : "no",
              String(b.sortOrder),
              when(b.updatedAt),
              actions(b),
            ],
            { 5: "num", 6: "nowrap" },
          ),
        ),
      ),
    ]);
    const seedNote = h(
      "p",
      { class: "hint books-note" },
      "The catalog is empty and the seed has not run, so the reader shows the built-in Hanukkah entry.",
    );
    holder.replaceChildren(
      ...(source === "built-in" ? [seedNote] : []),
      books.length ? tableWrap("Books in the catalog", table) : emptyState("No books yet."),
    );
  }

  ctx.root.replaceChildren(
    pageHeader("Books", undefined, [button("New book", () => ctx.navigate("#books/new"), { primary: true })]),
    msg,
    holder,
  );
  draw();
}

// --- edit ---
function renderEdit(ctx: ViewContext, books: CatalogEntryView[], entry: CatalogEntryView): void {
  const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
  ctx.root.replaceChildren(
    pageHeader("Edit book"),
    detailsForm({
      mode: "edit",
      entry,
      existingIds: books.map((b) => b.id),
      heading: `Edit ${entry.id}`,
      submitLabel: "Save changes",
      msg,
      onSaved: (saved) => {
        flash = `Saved ${saved.id}.`;
        ctx.navigate("#books");
      },
      extra: [button("Cancel", () => ctx.navigate("#books"), { ariaLabel: "Cancel editing" })],
    }),
  );
}

// --- stepper ---
function renderStepper(ctx: ViewContext, books: CatalogEntryView[], start: CatalogEntryView | null): void {
  let entry = start;
  let step = start ? 1 : 0;
  let probes: Probes | null = null;
  let probing = 0;
  const note = h("p", { class: "adm-msg", "aria-live": "polite" });
  if (flash) setMsg(note, flash);
  flash = "";
  const live = h("p", { class: "sr-only", role: "status" });
  const nav = h("div", { class: "books-steps" });
  const body = h("div", { class: "books-step" });

  const recheck = (): void => {
    if (!entry) return;
    const e = entry;
    const mine = ++probing;
    probes = null;
    draw();
    void probeEntry(e).then((p) => {
      if (mine !== probing) return;
      probes = p;
      draw();
    });
  };
  const go = (n: number): void => {
    step = n;
    if ((n === 1 || n === 2) && !probes && entry) recheck();
    else draw();
  };
  const back = () => button("Back", () => go(step - 1));

  const checklist = (withFix: boolean): HTMLElement => {
    if (!entry) return h("div");
    if (!probes) return loadingState("Checking the files…");
    return h(
      "ul",
      { class: "books-checklist", "aria-label": "Files of this book" },
      checklistFor(entry, probes).map((i) =>
        checklistItem(i.detail === "not set" ? `${i.label} (not set)` : i.label, i.state, withFix ? i.fix : undefined),
      ),
    );
  };

  const stepDetails = (): HTMLElement => {
    const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
    return detailsForm({
      mode: entry ? "resume" : "new",
      entry,
      existingIds: books.map((b) => b.id),
      heading: entry ? "Details" : "Add a book",
      submitLabel: "Save draft",
      msg,
      onSaved: (saved) => {
        const isNew = !entry;
        entry = saved;
        books = [...books.filter((b) => b.id !== saved.id), saved];
        probes = null;
        if (isNew) {
          flash = `Saved draft ${saved.id}.`;
          ctx.navigate(bookHash(saved.id, "setup"));
        } else {
          setMsg(note, `Saved ${saved.id}.`);
          go(1);
        }
      },
      extra: entry ? [button("Next: Files", () => go(1))] : [],
    });
  };

  const stepFiles = (e: CatalogEntryView): HTMLElement => {
    const coverIn = h("input", { type: "text", maxlength: "300", value: "" });
    const coverField = field(
      "Cover image URL",
      coverIn,
      "Where the cover picture is served from, like /books/<id>/images/cover.jpg.",
    );
    const coverMsg = h("p", { class: "adm-msg", "aria-live": "polite" });
    const saveCover = button("Save cover URL", () => {
      const v = coverIn.value.trim();
      if (!v) {
        coverField.setError("Enter the cover image URL.");
        return;
      }
      coverField.setError(null);
      saveCover.disabled = true;
      setMsg(coverMsg, "Saving…");
      void adminApi
        .putCatalog(e.id, inputFromEntry(e, { coverImage: v }))
        .then((saved) => {
          entry = saved;
          setMsg(note, `Saved ${saved.id}.`);
          recheck();
        })
        .catch((err) => setMsg(coverMsg, `That did not work. ${problem(err)}`, true))
        .finally(() => {
          saveCover.disabled = false;
        });
    });
    return h("section", {}, [
      h("h3", {}, "Files"),
      h(
        "p",
        { class: "hint" },
        "The book's files are made on your computer. Missing items do not stop you; the review warns.",
      ),
      checklist(true),
      probes && !e.coverImage ? h("div", { class: "books-cover" }, [coverField.root, saveCover, coverMsg]) : false,
      h("h3", {}, "Commands"),
      h(
        "ul",
        { class: "books-commands" },
        commandsFor(e.id).map((c) =>
          h("li", {}, [
            h("span", {}, `${c.label}: `),
            h("code", {}, c.command),
            button("Copy", () => void navigator.clipboard?.writeText(c.command), { ariaLabel: `Copy: ${c.label}` }),
          ]),
        ),
      ),
      h("div", { class: "books-actions" }, [
        back(),
        button("Re-check", recheck),
        button("Next: Review", () => go(2), { primary: true }),
      ]),
    ]);
  };

  const stepReview = (e: CatalogEntryView): HTMLElement => {
    const item = (k: string, v: string) => [h("dt", {}, k), h("dd", {}, v)];
    const problems = probes ? checklistFor(e, probes).filter((i) => i.state !== "ready") : [];
    return h("section", {}, [
      h("h3", {}, "Review"),
      h("dl", { class: "books-summary" }, [
        ...item("Id", e.id),
        ...item("Title", e.title),
        ...item("Subtitle", e.subtitle ?? "none"),
        ...item("Ages", e.ages ?? "none"),
        ...item("Language", e.language),
        ...item("Version", e.version),
        ...item("Sort order", String(e.sortOrder)),
        ...item("Families can make their own version", e.personalizable ? "yes" : "no"),
        ...item("Book file URL", e.bundle.bookUrl),
      ]),
      checklist(false),
      problems.length
        ? h(
            "p",
            { class: "books-warn", role: "status" },
            `Warning: ${problems.map((i) => i.label).join(" and ")} ${problems.length > 1 ? "are" : "is"} not ready. You can still publish, but readers may see a broken book.`,
          )
        : false,
      h("div", { class: "books-actions" }, [back(), button("Next: Publish", () => go(3), { primary: true })]),
    ]);
  };

  const stepPublish = (e: CatalogEntryView): HTMLElement => {
    const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
    const holder = h("section", {}, []);
    const pub = button(
      "Publish",
      () => {
        pub.disabled = true;
        setMsg(msg, "Publishing…");
        void adminApi
          .putCatalog(e.id, inputFromEntry(e, { status: "published" }))
          .then((saved) => {
            entry = saved;
            ctx.say(`Published ${saved.id}.`);
            holder.replaceChildren(
              h("h3", {}, "Published"),
              h(
                "p",
                { class: "adm-msg", role: "status" },
                `Published ${saved.id}. Readers can now find it in the library.`,
              ),
              h("div", { class: "books-actions" }, [
                h("a", { class: "btn primary", href: `/?book=${encodeURIComponent(saved.id)}` }, "Read the book"),
                button("Back to Books", () => ctx.navigate("#books")),
              ]),
            );
          })
          .catch((err) => {
            pub.disabled = false;
            setMsg(msg, `That did not work. ${problem(err)}`, true);
          });
      },
      { primary: true },
    );
    holder.append(
      h("h3", {}, "Publish"),
      h("p", {}, `Publishing ${e.title} puts it in the reader's library. Keeping it as a draft leaves it as saved.`),
      h("div", { class: "books-actions" }, [
        back(),
        pub,
        button("Keep as draft", () => {
          flash = `Kept ${e.id} as a draft.`;
          ctx.navigate("#books");
        }),
      ]),
      msg,
    );
    return holder;
  };

  function draw(): void {
    nav.replaceChildren(stepper(STEPS, step));
    live.textContent = `Step ${step + 1} of ${STEPS.length}: ${STEPS[step] ?? ""}`;
    const e = entry;
    body.replaceChildren(
      step === 0 || !e ? stepDetails() : step === 1 ? stepFiles(e) : step === 2 ? stepReview(e) : stepPublish(e),
    );
  }

  ctx.root.replaceChildren(pageHeader(entry ? `Set up ${entry.title}` : "New book"), live, nav, note, body);
  if (step === 1 && entry) recheck();
  else draw();
}

export const view: ViewModule = { mount };
