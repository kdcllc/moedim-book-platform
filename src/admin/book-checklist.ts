// The "Files" checklist of the New book stepper: pure helpers plus an injectable-fetch probe
// (docs/family-book/admin-design.md, New book stepper). No DOM work.
import type { CatalogEntryView } from "../create/api-types";

export type CheckState = "ready" | "missing" | "unknown";
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ChecklistItem {
  key: "book" | "cover";
  label: string;
  state: CheckState;
  /** Plain words about the state, shown next to the label. */
  detail: string;
  /** The command that fixes a missing item. */
  fix?: string;
}

export interface Probes {
  book: CheckState;
  /** Absent when the entry has no cover image: nothing was fetched. */
  cover?: CheckState;
}

export interface BookCommand {
  label: string;
  command: string;
}

/** The commands that make the files of a catalog book, in the order they are run. */
export function commandsFor(id: string): BookCommand[] {
  return [
    { label: "Build book.json from the story", command: `npm run book -- --book ${id}` },
    { label: "Make the pictures and the cover", command: `BOOK_ID=${id} scripts/generate-images.sh` },
    { label: "Make the reader copies of the pictures", command: `npm run art:copies -- --book ${id}` },
    { label: "Check the book", command: `npm run validate -- --book ${id}` },
  ];
}

/**
 * Fetches `url` with GET and no cache. `json: true` also needs a JSON body with `pages`.
 * 200 is ready; 4xx and a wrong body are missing; a network error or 5xx is unknown.
 */
export async function probe(url: string, fetchFn: FetchFn = (i, o) => fetch(i, o), json = false): Promise<CheckState> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", cache: "no-store" });
  } catch {
    return "unknown";
  }
  if (res.status >= 500) return "unknown";
  if (!res.ok) return "missing";
  if (!json) return "ready";
  try {
    const data = (await res.json()) as { pages?: unknown } | null;
    return data && typeof data === "object" && Array.isArray(data.pages) ? "ready" : "missing";
  } catch {
    return "missing";
  }
}

/** Probes both files of an entry (the cover only when it is set). */
export async function probeEntry(
  entry: Pick<CatalogEntryView, "bundle" | "coverImage">,
  fetchFn: FetchFn = (i, o) => fetch(i, o),
): Promise<Probes> {
  const [book, cover] = await Promise.all([
    probe(entry.bundle.bookUrl, fetchFn, true),
    entry.coverImage ? probe(entry.coverImage, fetchFn) : Promise.resolve(undefined),
  ]);
  return cover === undefined ? { book } : { book, cover };
}

const DETAIL: Record<CheckState, string> = {
  ready: "found",
  missing: "not found",
  unknown: "could not be checked (network error)",
};

export function checklistFor(entry: Pick<CatalogEntryView, "id" | "coverImage">, probes: Probes): ChecklistItem[] {
  const [build, pictures] = commandsFor(entry.id);
  const book: ChecklistItem = {
    key: "book",
    label: "book.json",
    state: probes.book,
    detail: DETAIL[probes.book],
    ...(probes.book === "ready" ? {} : { fix: build?.command ?? "" }),
  };
  if (!entry.coverImage || probes.cover === undefined) {
    return [
      book,
      {
        key: "cover",
        label: "Cover image",
        state: "missing",
        detail: "not set",
        fix: pictures?.command ?? "",
      },
    ];
  }
  return [
    book,
    {
      key: "cover",
      label: "Cover image",
      state: probes.cover,
      detail: DETAIL[probes.cover],
      ...(probes.cover === "ready" ? {} : { fix: pictures?.command ?? "" }),
    },
  ];
}
