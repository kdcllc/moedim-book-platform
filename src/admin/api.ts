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
  AdminPersonDeleteInput,
  AdminPersonDeleteResult,
  AdminSettings,
  AdminSupportThreadSummary,
  AdminSupportThreadView,
  BookBriefInput,
  BookCastApprovalInput,
  BookCastSheetInput,
  BookCheckView,
  BookEstimateView,
  BookOutlineInput,
  BookPageApprovalInput,
  BookPagesInput,
  BookPageWordsInput,
  BookPictureInput,
  BookProjectCreate,
  BookProjectSummary,
  BookProjectUpdate,
  BookProjectView,
  BookPublishInput,
  BookPublishView,
  BookRestoreInput,
  BookRunRequest,
  BookSceneInput,
  BookSetupInput,
  BookStage,
  CatalogEntryView,
  WaitlistRowsView,
  WaitlistSummaryView,
} from "../create/api-types";

export class AdminApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
  }
}

/** A file sent as the whole request body (the manuscript). */
interface RawBody {
  file: Blob;
  type: string;
}

async function call<T>(path: string, method = "GET", body?: unknown, raw?: RawBody): Promise<T> {
  let res: Response;
  const contentType = raw ? raw.type : body !== undefined ? "application/json" : null;
  try {
    res = await fetch(path, {
      method,
      headers: { accept: "application/json", ...(contentType ? { "content-type": contentType } : {}) },
      body: raw ? raw.file : body !== undefined ? JSON.stringify(body) : undefined,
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
const project = (id: string, rest = ""): string => `/api/admin/projects/${enc(id)}${rest}`;

export const adminApi = {
  me: () => call<AdminMe>("/api/admin/me"),
  people: () => call<AdminPerson[]>("/api/admin/people"),
  setCap: (userId: string, capUsd: number | null) =>
    call<AdminPerson>(`/api/admin/people/${enc(userId)}/cap`, "PUT", { capUsd }),
  linkEmail: (userId: string, email: string) =>
    call<AdminPerson>(`/api/admin/people/${enc(userId)}/email`, "PUT", { email }),
  deletePerson: (userId: string, confirmEmail: string) =>
    call<AdminPersonDeleteResult>(`/api/admin/people/${enc(userId)}`, "DELETE", {
      confirmEmail,
    } satisfies AdminPersonDeleteInput),
  deleteOrder: (orderId: string) => call<null>(`/api/admin/orders/${enc(orderId)}`, "DELETE"),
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
  projects: () => call<BookProjectSummary[]>("/api/admin/projects"),
  project: (id: string) => call<BookProjectView>(project(id)),
  createProject: (input: BookProjectCreate) => call<BookProjectView>("/api/admin/projects", "POST", input),
  deleteProject: (id: string) => call<null>(project(id), "DELETE"),
  projectFromPublished: (id: string) => call<BookProjectView>(project(id, "/from-published"), "POST"),
  putManuscript: (id: string, file: Blob, type: string, expectedUpdatedAt: string) =>
    call<BookProjectView>(project(id, `/manuscript?expectedUpdatedAt=${enc(expectedUpdatedAt)}`), "PUT", undefined, {
      file,
      type,
    }),
  putBrief: (id: string, input: BookBriefInput) => call<BookProjectView>(project(id, "/brief"), "PUT", input),
  putOutline: (id: string, input: BookOutlineInput) => call<BookProjectView>(project(id, "/outline"), "PUT", input),
  putPages: (id: string, input: BookPagesInput) => call<BookProjectView>(project(id, "/pages"), "PUT", input),
  putPageWords: (id: string, n: number, input: BookPageWordsInput) =>
    call<BookProjectView>(project(id, `/pages/${n}`), "PUT", input),
  putPageApproval: (id: string, n: number, input: BookPageApprovalInput) =>
    call<BookProjectView>(project(id, `/pages/${n}/approval`), "PUT", input),
  putProject: (id: string, input: BookProjectUpdate) => call<BookProjectView>(project(id), "PUT", input),
  putSetup: (id: string, input: BookSetupInput) => call<BookProjectView>(project(id, "/setup"), "PUT", input),
  putScene: (id: string, n: number, input: BookSceneInput) =>
    call<BookProjectView>(project(id, `/pages/${n}/scene`), "PUT", input),
  putCastApproval: (id: string, castId: string, input: BookCastApprovalInput) =>
    call<BookProjectView>(project(id, `/cast/${enc(castId)}/approval`), "PUT", input),
  putCastSheet: (id: string, castId: string, input: BookCastSheetInput) =>
    call<BookProjectView>(project(id, `/cast/${enc(castId)}/sheet`), "PUT", input),
  putPicture: (id: string, n: number, input: BookPictureInput) =>
    call<BookProjectView>(project(id, `/pages/${n}/picture`), "PUT", input),
  check: (id: string) => call<BookCheckView>(project(id, "/check")),
  publish: (id: string, input: BookPublishInput) => call<BookPublishView>(project(id, "/publish"), "POST", input),
  restore: (id: string, input: BookRestoreInput) => call<BookPublishView>(project(id, "/restore"), "POST", input),
  estimate: (id: string, stage: BookStage, scope: { pages?: number[]; cast?: string[]; redo?: boolean } = {}) => {
    const q = [`stage=${enc(stage)}`];
    if (scope.pages) q.push(`pages=${scope.pages.join(",")}`);
    if (scope.cast) q.push(`cast=${scope.cast.map(enc).join(",")}`);
    if (scope.redo) q.push("redo=true");
    return call<BookEstimateView>(project(id, `/estimate?${q.join("&")}`));
  },
  runStage: (id: string, req: BookRunRequest) => call<BookProjectView>(project(id, "/run"), "POST", req),
  listSupport: (status?: "open" | "closed" | "all") =>
    call<AdminSupportThreadSummary[]>(`/api/admin/support${status ? `?status=${status}` : ""}`),
  getSupport: (tid: string) => call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}`),
  replySupport: (tid: string, body: string) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}/messages`, "POST", { body }),
  noteSupport: (tid: string, body: string) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}/notes`, "POST", { body }),
  updateSupport: (tid: string, change: { status?: "open" | "closed"; assignee?: string | null }) =>
    call<AdminSupportThreadView>(`/api/admin/support/${enc(tid)}`, "PUT", change),
  getWaitlistSummary: (list: string) => call<WaitlistSummaryView>(`/api/admin/waitlist?list=${enc(list)}`),
  getWaitlistRows: (list: string, cursor?: string, limit?: number) => {
    const q = [`list=${enc(list)}`];
    if (cursor) q.push(`cursor=${enc(cursor)}`);
    if (limit) q.push(`limit=${limit}`);
    return call<WaitlistRowsView>(`/api/admin/waitlist/rows?${q.join("&")}`);
  },
  deleteWaitlistRow: (id: string) => call<null>(`/api/admin/waitlist/${enc(id)}`, "DELETE"),
  waitlistExportUrl: (list: string) => `/api/admin/waitlist/export.csv?list=${enc(list)}`,
};
