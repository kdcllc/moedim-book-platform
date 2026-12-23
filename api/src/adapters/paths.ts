// Path safety shared by every adapter. Violations throw before any I/O.
import type { FileArea } from "../ports.js";

// Up to 45 characters: a book id (40) with the "book-" prefix of its cost ledger.
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,44}$/;
const SEGMENT = /^[A-Za-z0-9._-]+$/;

export const FILE_AREAS: readonly FileArea[] = ["photos", "work", "orders", "pdf", "books"];
/** The areas `deleteOrder` clears: every area except `books`. */
export const ORDER_AREAS: readonly FileArea[] = FILE_AREAS.filter((a) => a !== "books");

export function checkArea(area: string): FileArea {
  if (!(FILE_AREAS as readonly string[]).includes(area)) throw new Error("bad path");
  return area as FileArea;
}

export function checkOrderId(orderId: string): string {
  if (typeof orderId !== "string" || !ORDER_ID.test(orderId)) throw new Error("bad path");
  return orderId;
}

/** Returns the validated segments of a relative `/`-separated path. */
export function checkPath(path: string): string[] {
  if (typeof path !== "string" || path.length === 0) throw new Error("bad path");
  const segs = path.split("/");
  for (const s of segs) {
    if (s === "" || s === "." || s === ".." || !SEGMENT.test(s)) throw new Error("bad path");
  }
  return segs;
}

/** An optional list prefix: empty or a valid path (a trailing slash is allowed). */
export function checkPrefix(prefix: string | undefined): string[] {
  if (prefix === undefined || prefix === "") return [];
  return checkPath(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
}

const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".pdf": "application/pdf",
  ".json": "application/json",
};

export function contentTypeFor(path: string): string {
  const i = path.lastIndexOf(".");
  return (i >= 0 && TYPES[path.slice(i).toLowerCase()]) || "application/octet-stream";
}
