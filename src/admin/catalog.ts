// Shared by the Books views: the details form of a catalog entry and the pure checks behind it
// (docs/family-book/ux-api.md, Catalog). Nothing here touches the DOM at import time.
import { isBookId } from "../books";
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

/** Validates the form values and builds the PUT body (the saved entry keeps its bundle). */
function checkDetails(v: DetailsValues, entry: CatalogEntryView): Checked {
  const bad = (f: DetailsField, message: string): Checked => ({ ok: false, field: f, message });
  const id = v.id.trim();
  if (!isBookId(id)) return bad("id", "Use lowercase letters, digits and hyphens, up to 40 characters.");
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
    bundle: entry.bundle,
  };
  if (v.subtitle.trim()) input.subtitle = v.subtitle.trim();
  if (v.ages.trim()) input.ages = v.ages.trim();
  if (v.cover.trim()) input.coverImage = v.cover.trim();
  input.expectedUpdatedAt = entry.updatedAt;
  return { ok: true, id, input };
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
  entry: CatalogEntryView;
  heading: string;
  submitLabel: string;
  /** Where the save result shows. */
  msg: HTMLElement;
  onSaved(saved: CatalogEntryView): void;
  /** Extra buttons next to the submit button. */
  extra?: Child[];
}

export function detailsForm(cfg: DetailsFormConfig): HTMLFormElement {
  const e = cfg.entry;
  const text = (value: string, max: number, extra: Record<string, string | boolean> = {}) =>
    h("input", { type: "text", maxlength: String(max), value, ...extra });
  const idIn = h("input", {
    type: "text",
    maxlength: "40",
    autocomplete: "off",
    value: e.id,
    readonly: true,
  });
  const title = text(e.title ?? "", CATALOG_TITLE_MAX, { required: true });
  const subtitle = text(e.subtitle ?? "", CATALOG_SUBTITLE_MAX);
  const ages = text(e.ages ?? "", CATALOG_AGES_MAX);
  const language = text(e.language ?? "en", 5, { required: true });
  const cover = text(e.coverImage ?? "", 300);
  const statusSel = h(
    "select",
    {},
    CATALOG_STATUSES.map((s) => h("option", { value: s }, s)),
  );
  statusSel.value = e.status ?? "draft";
  const sort = h("input", {
    type: "number",
    step: "1",
    min: "0",
    max: String(CATALOG_SORT_MAX),
    required: true,
    value: String(e.sortOrder ?? 0),
  });
  const version = text(e.version ?? "1.0.0", 20, { required: true });
  const pers = h("input", { type: "checkbox", id: "books-pers" });
  pers.checked = e.personalizable ?? false;

  const f = {
    id: field("Book id", idIn, "Lowercase letters, digits and hyphens, up to 40. It cannot change after saving."),
    title: field("Title", title),
    subtitle: field("Subtitle", subtitle),
    ages: field("Ages", ages),
    language: field("Language", language, "For example en or en-US."),
    cover: field(
      "Cover image URL",
      cover,
      "Leave this empty to use the book's own cover. Only for a picture hosted elsewhere.",
    ),
    status: field("Status", statusSel, "Only published books show in the reader's library."),
    sort: field("Sort order", sort, `A whole number from 0 to ${CATALOG_SORT_MAX}.`),
    version: field("Version", version, "Like 1.0.0."),
  };
  const advanced = h("details", { class: "books-details" }, [h("summary", {}, "Advanced"), f.cover.root]);
  advanced.open = !!e.coverImage;
  const save = button(cfg.submitLabel, () => {}, { primary: true, type: "submit" });
  const form = h(
    "form",
    {
      class: "books-form",
      novalidate: true,
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        for (const x of Object.values(f)) x.setError(null);
        const r = checkDetails(
          {
            id: idIn.value,
            title: title.value,
            subtitle: subtitle.value,
            ages: ages.value,
            language: language.value,
            cover: cover.value,
            status: statusSel.value as CatalogStatus,
            sort: sort.value,
            version: version.value,
            personalizable: pers.checked,
          },
          e,
        );
        if (!r.ok) {
          f[r.field].setError(r.message);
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
        f.title.root,
        f.subtitle.root,
        f.ages.root,
        f.language.root,
        f.status.root,
        f.sort.root,
        f.version.root,
        h("div", { class: "check" }, [
          pers,
          h("label", { for: pers.id }, "Families can make their own version of this book"),
        ]),
        advanced,
      ]),
      h("div", { class: "books-actions" }, [save, ...(cfg.extra ?? [])]),
      cfg.msg,
    ],
  );
  return form;
}
