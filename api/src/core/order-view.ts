// Builds the wizard's OrderView and RunView from an order record and its stored files (as scripts/create-api/server.mjs does
// from folders). Reads only; never writes.

import { readRunCurrent } from "../../../scripts/family/progress-file.mjs";
import { DEFAULT_BOOK_ID, personalizedPages, readerFileName } from "../pipeline.js";
import type { FileArea, OrderRecord, OrderView, RunView, StoredFile, Stores, WizardStep } from "../ports.js";
import { isObject } from "./http.js";

export const STEPS: readonly WizardStep[] = [
  "start",
  "family",
  "photos",
  "describe",
  "characters",
  "dedication",
  "summary",
  "progress",
  "review",
  "delivery",
];
export const PERSON_ID = /^[a-z][a-z0-9-]{0,23}$/;
export const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
export const PHOTO_FILE = /^([1-3])\.(jpg|png)$/;
export const DEFAULT_CAP_USD = 20;

const decoder = new TextDecoder();
const urlOf = (id: string, tail: string) => `/api/orders/${id}/${tail}`;
const ms = (f: StoredFile) => Date.parse(f.modifiedAt);

export function envCap(env: Record<string, string | undefined>): number {
  const n = Number(env.FAMILY_ORDER_CAP);
  return env.FAMILY_ORDER_CAP !== undefined && env.FAMILY_ORDER_CAP !== "" && Number.isFinite(n) && n > 0
    ? n
    : DEFAULT_CAP_USD;
}

export function pagesTotalOf(foundation: unknown): number | null {
  try {
    return isObject(foundation) ? personalizedPages(foundation).length : null;
  } catch {
    return null;
  }
}

/** A JSON file of a work/orders area; the fallback when it is missing or not JSON. */
export async function readJsonFile<T>(
  files: Stores["files"],
  area: FileArea,
  id: string,
  path: string,
  fallback: T,
): Promise<T> {
  try {
    const hit = await files.get(area, id, path);
    if (!hit) return fallback;
    return JSON.parse(decoder.decode(hit.bytes)) as T;
  } catch {
    return fallback;
  }
}

export async function writeJsonFile(
  files: Stores["files"],
  area: FileArea,
  id: string,
  path: string,
  value: unknown,
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(value, null, 2) + "\n");
  await files.put(area, id, path, bytes, "application/json");
}

/** Files under a prefix, keyed by the name after it. */
export async function listByName(
  files: Stores["files"],
  area: FileArea,
  id: string,
  prefix: string,
): Promise<Map<string, StoredFile>> {
  const out = new Map<string, StoredFile>();
  for (const f of await files.list(area, id, prefix)) {
    const name = f.path.startsWith(prefix) ? f.path.slice(prefix.length) : f.path;
    if (name && !name.includes("/")) out.set(name, f);
  }
  return out;
}

/** The people's photos by person id: name `<n>.<ext>` -> file. */
export async function listPhotos(files: Stores["files"], id: string): Promise<Map<string, Map<string, StoredFile>>> {
  const out = new Map<string, Map<string, StoredFile>>();
  for (const f of await files.list("photos", id)) {
    const parts = f.path.split("/");
    if (parts.length !== 2 || !PHOTO_FILE.test(parts[1])) continue;
    if (!out.has(parts[0])) out.set(parts[0], new Map());
    out.get(parts[0])!.set(parts[1], f);
  }
  return out;
}

/** `/?order=<id>` once the order's reader book.json is stored, else null. */
export async function readerUrlOf(files: Stores["files"], id: string): Promise<string | null> {
  const hit = (await files.list("orders", id, "book.json")).some((f) => f.path === "book.json");
  return hit ? `/?order=${id}` : null;
}

export async function runViewOf(stores: Stores, order: OrderRecord): Promise<RunView> {
  const rec = order.run;
  const state = await readJsonFile<any>(stores.files, "work", order.id, "state.json", null);
  const stateStatus = String(state?.status ?? "");
  let kind: RunView["state"];
  let status: string;
  if (rec.state === "running") {
    kind = "running";
    status = "running";
  } else if (rec.state === "failed") {
    kind = "failed";
    status = stateStatus || "failed";
  } else {
    status = stateStatus;
    if (status === "done") kind = "done";
    else if (status.startsWith("stopped")) kind = "stopped";
    else if (status === "failed" || status === "validation failed" || status === "pdf failed") kind = "failed";
    else {
      kind = rec.state;
      status = status || rec.status || "";
    }
  }
  return {
    state: kind,
    status,
    steps: isObject(state?.steps) ? (state.steps as Record<string, string>) : {},
    logTail: [],
    until: (rec.until as RunView["until"]) ?? null,
    startedAt: rec.startedAt,
    redoPages: Array.isArray(rec.redoPages) && rec.redoPages.length ? rec.redoPages : null,
    // Stored steps are not used: they lag and say "done" from an earlier run during a redo.
    current: kind === "running" ? readRunCurrent(rec.current ?? null, {}, rec.startedAt) : null,
  };
}

export interface ViewContext {
  stores: Stores;
  pagesTotal: number | null;
  cap: number;
  /** Who reads the view; the share link is shown only to the order's owner. */
  viewerId?: string;
}

export async function buildView(ctx: ViewContext, order: OrderRecord): Promise<OrderView> {
  const { stores } = ctx;
  const id = order.id;
  const people: any[] = Array.isArray(order.family?.people) ? (order.family!.people as any[]) : [];

  // photos
  const photoFiles = await listPhotos(stores.files, id);
  const photos: OrderView["photos"] = {};
  for (const p of people) {
    if (typeof p?.id !== "string" || !PERSON_ID.test(p.id)) continue;
    const list: OrderView["photos"][string] = [];
    for (const name of [...(photoFiles.get(p.id)?.keys() ?? [])].sort()) {
      const m = PHOTO_FILE.exec(name)!;
      const f = photoFiles.get(p.id)!.get(name)!;
      list.push({
        n: Number(m[1]) as 1 | 2 | 3,
        url: urlOf(id, `files/photos/${p.id}-${m[1]}.${m[2]}?v=${Math.round(ms(f))}`),
        bytes: f.size,
      });
    }
    photos[p.id] = list;
  }

  // photo checks
  let checks: OrderView["checks"] = null;
  const rawChecks = await readJsonFile<any>(stores.files, "work", id, "photo-checks.json", null);
  if (isObject(rawChecks)) {
    checks = {};
    for (const [pid, list] of Object.entries(rawChecks)) {
      if (!Array.isArray(list)) continue;
      checks[pid] = list.flatMap((e: any) => {
        const m = PHOTO_FILE.exec(
          String(e?.file ?? "")
            .split(/[\\/]/)
            .pop() ?? "",
        );
        return m
          ? [
              {
                n: Number(m[1]) as 1 | 2 | 3,
                usable: e.usable === true,
                problems: Array.isArray(e.problems) ? e.problems.map(String) : [],
              },
            ]
          : [];
      });
    }
  }

  // descriptions
  let descriptions: OrderView["descriptions"] = null;
  const rawDesc = await readJsonFile<any>(stores.files, "work", id, "descriptions.json", null);
  if (isObject(rawDesc)) {
    descriptions = {};
    for (const [pid, d] of Object.entries(rawDesc)) {
      if (isObject(d) && typeof d.description === "string")
        descriptions[pid] = { description: d.description, edited: d.edited === true };
    }
  }

  // sheets
  let sheets: OrderView["sheets"] = null;
  const sheetFiles = await listByName(stores.files, "work", id, "sheets/");
  for (const p of people) {
    if (typeof p?.id !== "string" || !PERSON_ID.test(p.id)) continue;
    for (const ext of ["png", "jpg"]) {
      const f = sheetFiles.get(`${p.id}.${ext}`);
      if (!f) continue;
      const meta = await readJsonFile<any>(stores.files, "work", id, `sheets/${p.id}.json`, {});
      sheets ??= {};
      sheets[p.id] = {
        url: urlOf(id, `files/sheets/${p.id}.${ext}?v=${Math.round(ms(f))}`),
        mode:
          meta.mode === "reference" ? "reference" : meta.mode === "described" ? "described" : (p.mode ?? "described"),
        redos: Number(order.sheetRedos?.[p.id]) || 0,
      };
      break;
    }
  }

  // pages
  let pages: OrderView["pages"] = null;
  const rawPages = await readJsonFile<any>(stores.files, "work", id, "pages.json", null);
  if (isObject(rawPages?.pages)) {
    const readerImages = await listByName(stores.files, "orders", id, "images/");
    const masterImages = await listByName(stores.files, "work", id, "images/");
    pages = Object.keys(rawPages.pages)
      .filter((k) => /^\d+$/.test(k))
      .map(Number)
      .sort((a, b) => a - b)
      .map((number) => {
        const rec = rawPages.pages[String(number)] ?? {};
        const file = typeof rec.file === "string" && FILE_NAME.test(rec.file) ? rec.file : null;
        let imageUrl: string | null = null;
        let drawnAt: string | null = null;
        if (file) {
          // The reader copy has its own name (a .png master gets a .jpg copy); a master newer than its reader copy wins
          // and is served as kind "masters", so a page just drawn again shows at once.
          let readerName: string | null = null;
          try {
            readerName = readerFileName("image", file);
          } catch {
            /* no extension: no reader copy */
          }
          const reader = [readerName, file]
            .filter((n): n is string => !!n)
            .map((n) => [n, readerImages.get(n)] as const)
            .find(([, f]) => f !== undefined);
          const master = masterImages.get(file);
          let hit: [string, string, number] | null = null;
          if (reader && (!master || ms(master) <= ms(reader[1]!))) hit = ["images", reader[0], ms(reader[1]!)];
          else if (master) hit = [reader ? "masters" : "images", file, ms(master)];
          if (hit) {
            imageUrl = urlOf(id, `files/${hit[0]}/${hit[1]}?v=${Math.round(hit[2])}`);
            drawnAt = new Date(hit[2]).toISOString();
          }
        }
        return {
          number,
          imageUrl,
          drawnAt,
          needsHuman: rec.needsHuman === true,
          problems: Array.isArray(rec.problems) ? rec.problems.map(String) : [],
          redos: Number(order.pageRedos?.[String(number)]) || 0,
        };
      });
  }

  const ledger = await readJsonFile<any>(stores.files, "work", id, "ledger.json", {});
  const pdf = await stores.files.list("pdf", id);
  return {
    orderId: id,
    step: (STEPS as readonly string[]).includes(order.step) ? (order.step as WizardStep) : "start",
    family: {
      people,
      titleLine: typeof order.family?.titleLine === "string" ? order.family.titleLine : null,
      dedication: typeof order.family?.dedication === "string" ? order.family.dedication : null,
    },
    photos,
    checks,
    descriptions,
    sheets,
    pages,
    pagesTotal: ctx.pagesTotal,
    run: await runViewOf(stores, order),
    cost: {
      spentUsd: Number(ledger?.spentUsd) || 0,
      capUsd: Number(order.run.capUsd) > 0 ? Number(order.run.capUsd) : ctx.cap,
    },
    readerUrl: await readerUrlOf(stores.files, id),
    pdfUrl: pdf.some((f) => f.path === "book.pdf") ? urlOf(id, "pdf") : null,
    share:
      order.share && ctx.viewerId === order.ownerId
        ? { url: `/?share=${order.share.token}`, createdAt: order.share.createdAt }
        : null,
    baseBook: order.baseBook ?? DEFAULT_BOOK_ID,
  };
}
