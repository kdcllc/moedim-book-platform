// Typed fetch client for the hosted admin API (/api/admin/*). See docs/family-book/ux-api.md § Admin API.
import type {
  AdminAdmins,
  AdminBook,
  AdminCatalogInput,
  AdminCatalogListView,
  AdminCost,
  AdminMe,
  AdminOrder,
  AdminPerson,
  AdminSettings,
  AdminSupportThreadSummary,
  AdminSupportThreadView,
  CatalogEntryView,
} from "../create/api-types";

export class AdminApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
  }
}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new AdminApiError(0, "The server could not be reached. Check the connection and try again.");
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: unknown } | null)?.error;
    throw new AdminApiError(res.status, typeof msg === "string" && msg ? msg : `The request failed (${res.status}).`);
  }
  return data as T;
}

const enc = encodeURIComponent;

export const adminApi = {
  me: () => call<AdminMe>("/api/admin/me"),
  people: () => call<AdminPerson[]>("/api/admin/people"),
  setCap: (userId: string, capUsd: number | null) =>
    call<AdminPerson>(`/api/admin/people/${enc(userId)}/cap`, "PUT", { capUsd }),
  linkEmail: (userId: string, email: string) =>
    call<AdminPerson>(`/api/admin/people/${enc(userId)}/email`, "PUT", { email }),
  books: (userId: string) => call<AdminBook[]>(`/api/admin/people/${enc(userId)}/books`),
  costs: (orderId: string) => call<AdminCost[]>(`/api/admin/books/${enc(orderId)}/costs`),
  orders: () => call<AdminOrder[]>("/api/admin/orders"),
  settings: () => call<AdminSettings>("/api/admin/settings"),
  saveSettings: (s: { userCapUsd: number; orderCapUsd: number }) =>
    call<AdminSettings>("/api/admin/settings", "PUT", s),
  admins: () => call<AdminAdmins>("/api/admin/admins"),
  saveAdmins: (admins: string[]) => call<AdminAdmins>("/api/admin/admins", "PUT", { admins }),
  listCatalog: () => call<AdminCatalogListView>("/api/admin/catalog"),
  putCatalog: (id: string, input: AdminCatalogInput) =>
    call<CatalogEntryView>(`/api/admin/catalog/${enc(id)}`, "PUT", input),
  deleteCatalog: (id: string) => call<null>(`/api/admin/catalog/${enc(id)}`, "DELETE"),
  listSupport: (status?: "open" | "closed" | "all") =>
    call<AdminSupportThreadSummary[]>(`/api/admin/support${status ? `?status=${status}` : ""}`),
  getSupport: (tid: string) => call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}`),
  replySupport: (tid: string, body: string) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}/messages`, "POST", { body }),
  noteSupport: (tid: string, body: string) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}/notes`, "POST", { body }),
  updateSupport: (tid: string, change: { status?: "open" | "closed"; assignee?: string | null }) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}`, "PUT", change),
};
