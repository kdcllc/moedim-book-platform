// Shared by the Books views: the details form of a catalog entry and the pure checks behind it
// (docs/family-book/ux-api.md, Catalog). Nothing here touches the DOM at import time.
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
} from "../create/api-types";
import { focusFirstInvalid } from "../create/ui";
import { AdminApiError, adminApi } from "./api";
import { type BadgeVariant, badge, button, type Child, field, h, setMsg } from "./ui";

type DetailsField = "id" | "title" | "subtitle" | "ages" | "language" | "cover" | "status" | "sort" | "version";

interface DetailsValues {
  id: string;
  title: string;
  subtitle: string;
  ages: string;
  language: string;
  cover: string;
  status: CatalogStatus;
  sort: string;
  version: string;
  personalizable: boolean;
}

type Checked = { ok: true; id: string; input: AdminCatalogInput } | { ok: false; field: DetailsField; message: string };

interface CheckOptions {
  /** The saved entry this form edits; absent for a new book. */
  entry?: CatalogEntryView | null;
  /** Ids already in the catalog: a new book may not reuse one. */
  existingIds?: string[];
}

const DUPLICATE_ID = "A book with this id already exists";

/** Validates the form values and builds the PUT body (default bundle from the id, `expectedUpdatedAt` when saved). */
function checkDetails(v: DetailsValues, o: CheckOptions = {}): Checked {
  const bad = (f: DetailsField, message: string): Checked => ({ ok: false, field: f, message });
  const id = v.id.trim();
  if (!isBookId(id)) return bad("id", "Use lowercase letters, digits and hyphens, up to 40 characters.");
  if (!o.entry && o.existingIds?.includes(id)) return bad("id", DUPLICATE_ID);
  if (!v.title.trim()) return bad("title", "Enter a title.");
  if (!CATALOG_LANGUAGE.test(v.language.trim())) return bad("language", "Use a code like en or en-US.");
  const n = Number(v.sort);
  if (v.sort.trim() === "" || !Number.isInteger(n) || n < 0 || n > CATALOG_SORT_MAX)
    return bad("sort", `Enter a whole number from 0 to ${CATALOG_SORT_MAX}.`);
  if (!CATALOG_VERSION.test(v.version.trim())) return bad("version", "Use the form 1.0.0.");
  const input: AdminCatalogInput = {
    title: v.title.trim(),
    language: v.language.trim(),
    status: v.status,
    sortOrder: n,
    version: v.version.trim(),
    personalizable: v.personalizable,
    bundle: { kind: "static", bookUrl: bookUrls(id).bookJson },
  };
  if (v.subtitle.trim()) input.subtitle = v.subtitle.trim();
  if (v.ages.trim()) input.ages = v.ages.trim();
  if (v.cover.trim()) input.coverImage = v.cover.trim();
  if (o.entry) input.expectedUpdatedAt = o.entry.updatedAt;
  return { ok: true, id, input };
}

/** A PUT body that repeats a saved entry with some changes and its `updatedAt` as `expectedUpdatedAt`. */
export function inputFromEntry(e: CatalogEntryView, change: Partial<AdminCatalogInput> = {}): AdminCatalogInput {
  const { id: _id, updatedAt, ...rest } = e;
  return { ...rest, ...change, expectedUpdatedAt: updatedAt };
}

/** The message under a failed save; a 409 gets the reload wording. */
export function problem(e: unknown): string {
  if (e instanceof AdminApiError && e.status === 409) return "Someone else changed this book; reload and try again.";
  return e instanceof Error ? e.message : "Something went wrong.";
}

const STATUS_BADGE: Record<CatalogStatus, [string, BadgeVariant]> = {
  published: ["Published", "success"],
  draft: ["Draft", "warning"],
  hidden: ["Hidden", "neutral"],
};
export const statusBadge = (s: CatalogStatus): HTMLElement => badge(...STATUS_BADGE[s]);

export interface DetailsFormConfig {
  /** `new`: id editable, no cover or status field. `resume`: the stepper on a saved draft. `edit`: every field. */
  mode: "new" | "resume" | "edit";
  entry: CatalogEntryView | null;
  existingIds: string[];
  heading: string;
  submitLabel: string;
  /** Where the save result shows. */
  msg: HTMLElement;
  onSaved(saved: CatalogEntryView): void;
  /** Extra buttons next to the submit button. */
  extra?: Child[];
}

export function detailsForm(cfg: DetailsFormConfig): HTMLFormElement {
  const { entry: e, mode } = cfg;
  const text = (value: string, max: number, extra: Record<string, string | boolean> = {}) =>
    h("input", { type: "text", maxlength: String(max), value, ...extra });
  const idIn = h("input", {
    type: "text",
    maxlength: "40",
    autocomplete: "off",
    value: e?.id ?? "",
    readonly: !!e,
  });
  const title = text(e?.title ?? "", CATALOG_TITLE_MAX, { required: true });
  const subtitle = text(e?.subtitle ?? "", CATALOG_SUBTITLE_MAX);
  const ages = text(e?.ages ?? "", CATALOG_AGES_MAX);
  const language = text(e?.language ?? "en", 5, { required: true });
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
  const version = text(e?.version ?? "1.0.0", 20, { required: true });
  const pers = h("input", { type: "checkbox", id: `books-pers-${mode}` });
  pers.checked = e?.personalizable ?? false;
  const bookUrl = h("input", { type: "text", readonly: true, value: e ? e.bundle.bookUrl : "" });

  const f = {
    id: field("Book id", idIn, "Lowercase letters, digits and hyphens, up to 40. It cannot change after saving."),
    title: field("Title", title),
    subtitle: field("Subtitle", subtitle),
    ages: field("Ages", ages),
    language: field("Language", language, "For example en or en-US."),
    cover: field("Cover image URL", cover),
    status: field("Status", statusSel, "Only published books show in the reader's library."),
    sort: field("Sort order", sort, `A whole number from 0 to ${CATALOG_SORT_MAX}.`),
    version: field("Version", version, "Like 1.0.0."),
    bookUrl: field("Book file URL", bookUrl, "Filled from the book id."),
  };
  const dup = h("p", { class: "books-dup" });
  dup.hidden = true;
  const syncUrl = (): void => {
    const v = idIn.value.trim();
    bookUrl.value = isBookId(v) ? bookUrls(v).bookJson : "";
  };
  idIn.addEventListener("input", syncUrl);
  syncUrl();

  const save = button(cfg.submitLabel, () => {}, { primary: true, type: "submit" });
  const status = (): CatalogStatus => (mode === "edit" ? (statusSel.value as CatalogStatus) : (e?.status ?? "draft"));
  const form = h(
    "form",
    {
      class: "books-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        for (const x of Object.values(f)) x.setError(null);
        dup.hidden = true;
        const r = checkDetails(
          {
            id: idIn.value,
            title: title.value,
            subtitle: subtitle.value,
            ages: ages.value,
            language: language.value,
            cover: mode === "edit" ? cover.value : (e?.coverImage ?? ""),
            status: status(),
            sort: sort.value,
            version: version.value,
            personalizable: pers.checked,
          },
          { entry: e, existingIds: cfg.existingIds },
        );
        if (!r.ok) {
          f[r.field].setError(r.message);
          if (r.message === DUPLICATE_ID) {
            dup.replaceChildren(
              h("a", { href: `#books/${encodeURIComponent(idIn.value.trim())}/edit` }, `Edit ${idIn.value.trim()}`),
            );
            dup.hidden = false;
          }
          focusFirstInvalid(form);
          return;
        }
        save.disabled = true;
        setMsg(cfg.msg, "Saving…");
        void adminApi
          .putCatalog(r.id, r.input)
          .then((saved) => cfg.onSaved(saved))
          .catch((err) => setMsg(cfg.msg, `That did not work. ${problem(err)}`, true))
          .finally(() => {
            save.disabled = false;
          });
      },
    },
    [
      h("h3", {}, cfg.heading),
      h("fieldset", {}, [
        f.id.root,
        dup,
        f.title.root,
        f.subtitle.root,
        f.ages.root,
        f.language.root,
        mode === "edit" ? f.cover.root : false,
        mode === "edit" ? f.status.root : false,
        f.sort.root,
        f.version.root,
        h("div", { class: "check" }, [
          pers,
          h("label", { for: pers.id }, "Families can make their own version of this book"),
        ]),
        f.bookUrl.root,
      ]),
      h("div", { class: "books-actions" }, [save, ...(cfg.extra ?? [])]),
      cfg.msg,
    ],
  );
  return form;
}
