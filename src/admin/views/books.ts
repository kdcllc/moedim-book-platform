// Books (`#books`): the list of books and drafts, New book (`#books/new`), a book's engine steps (`#books/<id>`,
// `#books/<id>/<step>`; book-project.ts) and the catalog details (`#books/<id>/edit`).
// Contract: docs/family-book/book-engine.md and docs/family-book/admin-design.md.

import { BOOK_ID, type BookProjectSummary, type CatalogEntryView, DEFAULT_BOOK_ID } from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import { type BookRow, mergeBooks, sentence, stepLabel } from "../book-checklist";
import { detailsForm, problem, statusBadge } from "../catalog";
import { hrefOf } from "../router";
import {
  button,
  emptyState,
  field,
  h,
  head,
  loadingState,
  msgRegion,
  pageHeader,
  row,
  setMsg,
  tableWrap,
  type ViewContext,
  type ViewModule,
  when,
} from "../ui";
import { mountProject, unmountProject } from "./book-project";
import "./books.css";

/** A result carried over a route change (shown once by the next books page). */
let flash = "";

const bookHash = (id: string, ...rest: string[]): string => hrefOf("books", id, ...rest);

interface Loaded {
  books: CatalogEntryView[];
  source: "database" | "built-in";
  projects: BookProjectSummary[];
  /** Set when the drafts could not be loaded; the catalog still shows. */
  projectsError: string | null;
}

async function load(): Promise<Loaded> {
  const [list, projects] = await Promise.all([
    adminApi.listCatalog(),
    adminApi.projects().then(
      (p) => ({ projects: p, error: null as string | null }),
      (e: unknown) => ({ projects: [] as BookProjectSummary[], error: sentence(e instanceof Error ? e.message : "") }),
    ),
  ]);
  return { books: list.books, source: list.source, projects: projects.projects, projectsError: projects.error };
}

async function mount(ctx: ViewContext, params: string[]): Promise<void> {
  const [first, second] = params;
  if (first && first !== "new" && second !== "edit") return mountProject(ctx, params);
  ctx.root.append(loadingState());
  let loaded: Loaded;
  try {
    loaded = await load();
  } catch (e) {
    ctx.root.replaceChildren(pageHeader("Books"));
    ctx.root.append(
      h("p", { class: "adm-msg bad", "aria-live": "polite" }, `The books could not be loaded. ${problem(e)}`),
    );
    return;
  }
  if (!first) return renderList(ctx, loaded);
  if (first === "new" && !second) return renderNew(ctx, loaded);
  const entry = loaded.books.find((b) => b.id === first) ?? null;
  if (!entry) {
    ctx.root.replaceChildren(
      pageHeader("Books"),
      emptyState(
        `There is no book with the id ${first} in the catalog.`,
        button("Back to Books", () => ctx.navigate("#books")),
      ),
    );
    return;
  }
  if (second === "edit") return renderDetails(ctx, loaded.books, entry);
  ctx.navigate("#books");
}

// --- list ---
function renderList(ctx: ViewContext, loaded: Loaded): void {
  let { books, projects } = loaded;
  const msg = msgRegion();
  if (flash) setMsg(msg, flash);
  flash = "";
  if (loaded.projectsError) setMsg(msg, `The drafts could not be loaded. ${loaded.projectsError}`, true);
  let confirming: string | null = null;
  const holder = h("div", { class: "books-list" });

  const reload = async (): Promise<void> => {
    try {
      const next = await load();
      books = next.books;
      projects = next.projects;
    } catch (e) {
      setMsg(msg, `The books could not be loaded. ${problem(e)}`, true);
    }
    draw();
  };

  const edit = (b: BookRow): HTMLButtonElement => {
    const go = button(
      "Edit",
      () => {
        if (b.hasProject) return ctx.navigate(bookHash(b.id));
        go.disabled = true;
        setMsg(msg, `Making a draft of ${b.title} from its published version…`);
        void adminApi
          .projectFromPublished(b.id)
          .then(() => ctx.navigate(bookHash(b.id)))
          .catch((err) => {
            go.disabled = false;
            setMsg(msg, `That did not work. ${sentence(err instanceof Error ? err.message : "")}`, true);
          });
      },
      { ariaLabel: `Edit ${b.id}` },
    );
    return go;
  };

  const remove = async (b: BookRow): Promise<void> => {
    if (b.inCatalog) await adminApi.deleteCatalog(b.id);
    if (b.hasProject) {
      try {
        await adminApi.deleteProject(b.id);
      } catch (e) {
        if (!(e instanceof AdminApiError && e.status === 404)) throw e;
      }
    }
  };

  const actions = (b: BookRow): HTMLElement => {
    if (confirming === b.id) {
      return h("span", { class: "books-actions" }, [
        h("span", {}, b.inCatalog && b.hasProject ? `Delete ${b.id} and its draft?` : `Delete ${b.id}?`),
        button(
          "Yes, delete",
          () => {
            setMsg(msg, "Deleting…");
            void remove(b)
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
      edit(b),
      b.inCatalog
        ? button("Details", () => ctx.navigate(bookHash(b.id, "edit")), { ariaLabel: `Catalog details of ${b.id}` })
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
    const rows = mergeBooks(books, projects);
    const table = h("table", { class: "adm-table" }, [
      h("caption", { class: "sr-only" }, "Books and drafts"),
      head(["Title", "Book id", "Status", "Version", "Working on", "Updated", "Actions"]),
      h(
        "tbody",
        {},
        rows.map((b) =>
          row(
            [
              b.title,
              b.id,
              statusBadge(b.status),
              b.version ?? "not published",
              b.step ? stepLabel(b.step) : "nothing",
              when(b.updatedAt),
              actions(b),
            ],
            { 5: "nowrap" },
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
      ...(loaded.source === "built-in" ? [seedNote] : []),
      rows.length ? tableWrap("Books and drafts", table) : emptyState("No books yet."),
    );
  }

  ctx.root.replaceChildren(
    pageHeader("Books", undefined, [button("New book", () => ctx.navigate("#books/new"), { primary: true })]),
    msg,
    holder,
  );
  draw();
}

// --- new book ---
function renderNew(ctx: ViewContext, loaded: Loaded): void {
  const taken = new Set([...loaded.books.map((b) => b.id), ...loaded.projects.map((p) => p.id)]);
  const id = h("input", { type: "text", maxlength: "40", autocomplete: "off" });
  const title = h("input", { type: "text", maxlength: "120", required: true });
  const subtitle = h("input", { type: "text", maxlength: "200" });
  const ages = h("input", { type: "text", maxlength: "40" });
  const f = {
    id: field("Book id", id, "Lowercase letters, digits and hyphens, up to 40. It cannot change after saving."),
    title: field("Title", title),
    subtitle: field("Subtitle", subtitle),
    ages: field("Ages", ages),
  };
  const msg = msgRegion();
  const dup = h("p", { class: "books-dup" });
  dup.hidden = true;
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
        const book = id.value.trim();
        const bad = (x: keyof typeof f, text: string): void => {
          f[x].setError(text);
          form.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
        };
        if (!BOOK_ID.test(book) || book === "new")
          return bad("id", "Use lowercase letters, digits and hyphens, up to 40 characters.");
        if (taken.has(book)) {
          dup.replaceChildren(h("a", { href: bookHash(book) }, `Open ${book}`));
          dup.hidden = false;
          return bad("id", "A book with this id already exists");
        }
        if (!title.value.trim()) return bad("title", "Enter a title.");
        save.disabled = true;
        setMsg(msg, "Starting the book…");
        void adminApi
          .createProject({
            id: book,
            title: title.value.trim(),
            ...(subtitle.value.trim() ? { subtitle: subtitle.value.trim() } : {}),
            ...(ages.value.trim() ? { ages: ages.value.trim() } : {}),
          })
          .then(() => ctx.navigate(bookHash(book)))
          .catch((err) => {
            save.disabled = false;
            setMsg(msg, `That did not work. ${sentence(err instanceof Error ? err.message : "")}`, true);
          });
      },
    },
    [
      h("h3", {}, "Start a book"),
      h("fieldset", {}, [f.id.root, dup, f.title.root, f.subtitle.root, f.ages.root]),
      h("div", { class: "books-actions" }, [save, button("Cancel", () => ctx.navigate("#books"))]),
      msg,
    ],
  );
  ctx.root.replaceChildren(
    pageHeader("New book", "Next you add the manuscript, approve the text, then make the pictures and publish."),
    form,
  );
}

// --- catalog details ---
function renderDetails(ctx: ViewContext, books: CatalogEntryView[], entry: CatalogEntryView): void {
  const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
  ctx.root.replaceChildren(
    pageHeader("Catalog details"),
    detailsForm({
      mode: "edit",
      entry,
      existingIds: books.map((b) => b.id),
      heading: `Catalog details of ${entry.id}`,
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

export const view: ViewModule = { mount, unmount: unmountProject };
