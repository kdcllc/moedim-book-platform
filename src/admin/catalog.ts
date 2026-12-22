// The "Books" section of /admin.html: list, add, edit, hide and delete catalog entries (docs/family-book/ux-api.md, Catalog).

import { bookUrls, isBookId } from "../books";
import {
  type AdminCatalogInput,
  CATALOG_AGES_MAX,
  CATALOG_LANGUAGE,
  CATALOG_SORT_MAX,
  CATALOG_STATUSES,
  CATALOG_SUBTITLE_MAX,
  CATALOG_TITLE_MAX,
  CATALOG_VERSION,
  type CatalogEntryView,
  type CatalogStatus,
  DEFAULT_BOOK_ID,
} from "../create/api-types";
import { AdminApiError, adminApi } from "./api";

type Child = Node | string | null | false;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | ((ev: Event) => void)> = {},
  children: Child[] | Child = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false) continue;
    if (typeof v === "function") node.addEventListener(k.replace(/^on/, ""), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  for (const c of Array.isArray(children) ? children : [children]) if (c) node.append(c);
  return node;
}

const btn = (label: string, onClick: () => void, aria: string, primary = false, type: "button" | "submit" = "button") =>
  h("button", { type, class: primary ? "btn primary" : "btn", "aria-label": aria, onclick: onClick }, label);

let uid = 0;
function labelled(label: string, control: HTMLElement, hint?: string): { root: HTMLElement; err: HTMLElement } {
  const id = `cat-f${++uid}`;
  control.id = id;
  const err = h("p", { class: "field-error", id: `${id}-err`, role: "alert" });
  err.hidden = true;
  control.setAttribute("aria-describedby", `${id}-err${hint ? ` ${id}-hint` : ""}`);
  const root = h("div", { class: "field" }, [
    h("label", { for: id }, label),
    control,
    hint ? h("p", { class: "hint", id: `${id}-hint` }, hint) : false,
    err,
  ]);
  return { root, err };
}

const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

export function mountCatalog(holder: HTMLElement): Promise<void> {
  let books: CatalogEntryView[] = [];
  let source: "database" | "built-in" = "database";
  let editing: CatalogEntryView | null = null;
  let confirming: string | null = null;
  let loadError: string | null = null;
  const msg = h("p", { class: "adm-msg", "aria-live": "polite" });
  const say = (text: string, bad = false): void => {
    msg.textContent = text;
    msg.classList.toggle("bad", bad);
  };
  const problem = (e: unknown, conflict = false): string => {
    if (conflict && e instanceof AdminApiError && e.status === 409)
      return "Someone else changed this book; reload and try again.";
    return e instanceof Error ? e.message : "Something went wrong.";
  };

  async function reload(): Promise<void> {
    try {
      const list = await adminApi.listCatalog();
      books = list.books;
      source = list.source;
      loadError = null;
    } catch (e) {
      loadError = problem(e);
    }
    render();
  }

  function formEl(): HTMLElement {
    const e = editing;
    const text = (value: string, max: number, extra: Record<string, string | boolean> = {}) =>
      h("input", { type: "text", maxlength: String(max), value, ...extra });
    const idIn = h("input", {
      type: "text",
      maxlength: "40",
      pattern: "[a-z0-9][a-z0-9\\-]{0,39}",
      autocomplete: "off",
      value: e?.id ?? "",
      readonly: !!e,
    });
    const title = text(e?.title ?? "", CATALOG_TITLE_MAX, { required: true });
    const subtitle = text(e?.subtitle ?? "", CATALOG_SUBTITLE_MAX);
    const ages = text(e?.ages ?? "", CATALOG_AGES_MAX);
    const language = text(e?.language ?? "en", 5, { required: true, pattern: "[a-z]{2}(-[A-Z]{2})?" });
    const cover = text(e?.coverImage ?? "", 300);
    const statusSel = h(
      "select",
      {},
      CATALOG_STATUSES.map((s) => h("option", { value: s }, s)),
    );
    statusSel.value = e?.status ?? "draft";
    const sort = h("input", {
      type: "number",
      step: "1",
      min: "0",
      max: String(CATALOG_SORT_MAX),
      required: true,
      value: String(e?.sortOrder ?? 0),
    });
    const version = text(e?.version ?? "1.0.0", 20, { required: true, pattern: "\\d+\\.\\d+\\.\\d+" });
    const persId = `cat-f${++uid}`;
    const pers = h("input", { type: "checkbox", id: persId });
    pers.checked = e?.personalizable ?? false;
    const bookUrl = h("input", { type: "text", readonly: true, value: e ? e.bundle.bookUrl : "" });

    const f = {
      id: labelled("Book id", idIn, "Lowercase letters, digits and hyphens, up to 40. It cannot change after saving."),
      title: labelled("Title", title),
      subtitle: labelled("Subtitle", subtitle),
      ages: labelled("Ages", ages),
      language: labelled("Language", language, "For example en or en-US."),
      cover: labelled("Cover image URL", cover),
      status: labelled("Status", statusSel, "Only published books show in the reader's library."),
      sort: labelled("Sort order", sort, `A whole number from 0 to ${CATALOG_SORT_MAX}.`),
      version: labelled("Version", version, "Like 1.0.0."),
      bookUrl: labelled("Book file URL", bookUrl, "Filled from the book id."),
    };
    const syncUrl = (): void => {
      const v = idIn.value.trim();
      bookUrl.value = isBookId(v) ? bookUrls(v).bookJson : "";
    };
    idIn.addEventListener("input", syncUrl);
    syncUrl();

    const save = btn(e ? "Save changes" : "Add book", () => {}, e ? "Save changes" : "Add book", true, "submit");
    const cancel = btn(
      "Cancel",
      () => {
        editing = null;
        say("");
        render();
      },
      "Cancel editing",
    );
    const check = (): AdminCatalogInput | null => {
      for (const x of Object.values(f)) {
        x.err.hidden = true;
        x.err.textContent = "";
      }
      const bad = (k: keyof typeof f, t: string): null => {
        f[k].err.textContent = t;
        f[k].err.hidden = false;
        return null;
      };
      const id = idIn.value.trim();
      if (!isBookId(id)) return bad("id", "Use lowercase letters, digits and hyphens, up to 40 characters.");
      if (!title.value.trim()) return bad("title", "Enter a title.");
      if (!CATALOG_LANGUAGE.test(language.value.trim())) return bad("language", "Use a code like en or en-US.");
      const n = Number(sort.value);
      if (!Number.isInteger(n) || n < 0 || n > CATALOG_SORT_MAX)
        return bad("sort", `Enter a whole number from 0 to ${CATALOG_SORT_MAX}.`);
      if (!CATALOG_VERSION.test(version.value.trim())) return bad("version", "Use the form 1.0.0.");
      const input: AdminCatalogInput = {
        title: title.value.trim(),
        language: language.value.trim(),
        status: statusSel.value as CatalogStatus,
        sortOrder: n,
        version: version.value.trim(),
        personalizable: pers.checked,
        bundle: { kind: "static", bookUrl: bookUrls(id).bookJson },
      };
      if (subtitle.value.trim()) input.subtitle = subtitle.value.trim();
      if (ages.value.trim()) input.ages = ages.value.trim();
      if (cover.value.trim()) input.coverImage = cover.value.trim();
      if (e) input.expectedUpdatedAt = e.updatedAt;
      return input;
    };
    const form = h(
      "form",
      {
        class: "adm-cat-form",
        novalidate: true,
        "aria-labelledby": "h-cat-form",
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const input = check();
          if (!input) return;
          const id = idIn.value.trim();
          save.disabled = true;
          say("Saving…");
          void adminApi
            .putCatalog(id, input)
            .then(async () => {
              editing = null;
              await reload();
              say(`Saved ${id}.`);
            })
            .catch((err) => say(`That did not work. ${problem(err, true)}`, true))
            .finally(() => {
              save.disabled = false;
            });
        },
      },
      [
        h("h3", { id: "h-cat-form" }, e ? `Edit ${e.id}` : "Add a book"),
        h("fieldset", {}, [
          f.id.root,
          f.title.root,
          f.subtitle.root,
          f.ages.root,
          f.language.root,
          f.cover.root,
          f.status.root,
          f.sort.root,
          f.version.root,
          h("div", { class: "check" }, [
            pers,
            h("label", { for: persId }, "Families can make their own version of this book"),
          ]),
          f.bookUrl.root,
        ]),
        h("div", { class: "adm-cat-actions" }, [save, e ? cancel : false]),
        msg,
      ],
    );
    return form;
  }

  function actions(b: CatalogEntryView): HTMLElement {
    if (confirming === b.id) {
      return h("span", { class: "adm-cat-actions" }, [
        h("span", {}, `Delete ${b.id}?`),
        btn(
          "Yes, delete",
          () => {
            say("Deleting…");
            void adminApi
              .deleteCatalog(b.id)
              .then(async () => {
                confirming = null;
                await reload();
                say(`Deleted ${b.id}.`);
              })
              .catch((err) => say(`That did not work. ${problem(err)}`, true));
          },
          `Yes, delete ${b.id}`,
          true,
        ),
        btn(
          "Keep it",
          () => {
            confirming = null;
            render();
          },
          `Keep ${b.id}`,
        ),
      ]);
    }
    return h("span", { class: "adm-cat-actions" }, [
      btn(
        "Edit",
        () => {
          editing = b;
          confirming = null;
          say("");
          render();
          holder.querySelector<HTMLElement>("#h-cat-form")?.scrollIntoView?.({ block: "center" });
          holder.querySelector<HTMLInputElement>("#h-cat-form ~ fieldset input:not([readonly])")?.focus();
        },
        `Edit ${b.id}`,
      ),
      b.id === DEFAULT_BOOK_ID
        ? false
        : btn(
            "Delete",
            () => {
              confirming = b.id;
              render();
            },
            `Delete ${b.id}`,
          ),
    ]);
  }

  function render(): void {
    const rows = books.map((b) =>
      h("tr", {}, [
        h("td", {}, b.title),
        h("td", {}, b.id),
        h("td", {}, b.status),
        h("td", { class: "num" }, String(b.sortOrder)),
        h("td", {}, b.personalizable ? "yes" : "no"),
        h("td", {}, b.version),
        h("td", { class: "nowrap" }, when(b.updatedAt)),
        h("td", {}, actions(b)),
      ]),
    );
    const th = (c: string, cls = "") => h("th", { scope: "col", class: cls }, c);
    const table = h("table", { class: "adm-table" }, [
      h("caption", { class: "sr-only" }, "Books in the catalog"),
      h(
        "thead",
        {},
        h("tr", {}, [
          th("Title"),
          th("Id"),
          th("Status"),
          th("Sort order", "num"),
          th("Personalizable"),
          th("Version"),
          th("Updated"),
          th("Actions"),
        ]),
      ),
      h("tbody", {}, rows),
    ]);
    holder.replaceChildren(
      ...[
        h("h2", { id: "h-catalog" }, "Books"),
        loadError
          ? h("p", { class: "adm-msg bad", "aria-live": "polite" }, `The books could not be loaded. ${loadError}`)
          : false,
        source === "built-in"
          ? h(
              "p",
              { class: "hint adm-cat-note" },
              "The catalog is empty and the seed has not run, so the reader shows the built-in Hanukkah entry.",
            )
          : false,
        loadError
          ? false
          : h(
              "div",
              { class: "table-wrap", role: "region", "aria-label": "Books in the catalog", tabindex: "0" },
              table,
            ),
        loadError ? false : formEl(),
      ].filter((n): n is HTMLElement => n !== false),
    );
  }

  render();
  return reload();
}
