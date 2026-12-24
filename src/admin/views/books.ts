// Books (`#books`): the list of books and drafts, New book (`#books/new`), a book's engine steps (`#books/<id>`,
// `#books/<id>/<step>`; book-project.ts) and the library listing (`#books/<id>/edit`).
// Contract: docs/family-book/book-engine.md and docs/family-book/admin-design.md.

import { type BookProjectSummary, type CatalogEntryView, DEFAULT_BOOK_ID } from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import { type BookRow, mergeBooks, sentence, stepLabel } from "../book-checklist";
import { detailsForm, problem, statusBadge } from "../catalog";
import { hrefOf } from "../router";
import {
  button,
  emptyState,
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
import { renderNew } from "./book-new";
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
  if (first === "new" && !second) return renderNew(ctx, loaded.books, loaded.projects);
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
  if (second === "edit") return renderDetails(ctx, entry);
  ctx.navigate("#books");
}

// --- list ---
/**
 * Below 1400 px the table is drawn as cards by CSS. Explicit roles keep it a table for screen readers when its display
 * changes, and each cell carries its column's name for the card.
 */
function cardify(table: HTMLElement): void {
  table.setAttribute("role", "table");
  for (const g of table.querySelectorAll("thead, tbody")) g.setAttribute("role", "rowgroup");
  for (const r of table.querySelectorAll("tr")) r.setAttribute("role", "row");
  const names = Array.from(table.querySelectorAll("th")).map((t) => t.textContent ?? "");
  for (const t of table.querySelectorAll("th")) t.setAttribute("role", "columnheader");
  for (const r of table.querySelectorAll("tbody tr")) {
    Array.from(r.children).forEach((c, i) => {
      c.setAttribute("role", "cell");
      c.setAttribute("data-label", names[i] ?? "");
      if (i === 0) c.classList.add("books-card-title");
      if (i === 1 || (i === 4 && c.textContent === "nothing")) c.classList.add("books-card-skip");
      if (i === names.length - 1) c.classList.add("books-card-actions");
    });
  }
}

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
        ? button("Library listing", () => ctx.navigate(bookHash(b.id, "edit")), {
            ariaLabel: `Library listing of ${b.id}`,
          })
        : false,
      b.status === "published"
        ? h(
            "a",
            {
              class: "btn",
              href: `/?book=${encodeURIComponent(b.id)}`,
              target: "_blank",
              rel: "noopener",
              "aria-label": `Read the book ${b.id} (opens in a new tab)`,
            },
            "Read the book",
          )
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
    cardify(table);
    const seedNote = h(
      "p",
      { class: "hint books-note" },
      "No books are published yet. Readers see an empty library until a book is published here.",
    );
    const noDraft = h("p", { class: "hint books-note" }, [
      "You have no book in progress. ",
      h("a", { class: "adm-link", href: "#books/new" }, "New book"),
      " leads you through writing one.",
    ]);
    holder.replaceChildren(
      ...(loaded.source === "built-in" ? [seedNote] : []),
      ...(projects.length === 0 ? [noDraft] : []),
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

// --- catalog details ---
function renderDetails(ctx: ViewContext, entry: CatalogEntryView): void {
  const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
  ctx.root.replaceChildren(
    pageHeader("Library listing"),
    detailsForm({
      entry,
      heading: `Library listing of ${entry.id}`,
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
