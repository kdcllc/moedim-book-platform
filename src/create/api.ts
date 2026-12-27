// Typed fetch client for the wizard API (see docs/family-book/ux-api.md).
import type {
  ApiError,
  CatalogListView,
  EstimateView,
  OrderView,
  PersonInput,
  PhotoSlot,
  RunRequest,
  RunView,
  ShareView,
  SupportThreadSummary,
  SupportThreadView,
  WizardStep,
} from "./api-types";
import { TERMS_VERSION } from "./terms";

export type FileKind = "photos" | "sheets" | "images" | "coloring" | "masters";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly error: string;
  readonly problems: string[];

  constructor(status: number, error: string, problems: string[] = []) {
    super(error);
    this.name = "ApiRequestError";
    this.status = status;
    this.error = error;
    this.problems = problems;
  }

  /** The hosted API answers 401 when nobody is signed in. */
  get signInNeeded(): boolean {
    return this.status === 401;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

const seg = (value: string | number): string => encodeURIComponent(String(value));

export function createApiClient({ baseUrl = "/api", fetch = globalThis.fetch }: ApiClientOptions = {}) {
  const orderPath = (orderId: string) => `${baseUrl}/orders/${seg(orderId)}`;

  async function request(path: string, init: RequestInit): Promise<Response> {
    const res = await fetch(path, init);
    if (!res.ok) {
      let body: Partial<ApiError> = {};
      try {
        body = ((await res.json()) ?? {}) as Partial<ApiError>;
      } catch {
        // non-JSON error body
      }
      throw new ApiRequestError(
        res.status,
        (typeof body.error === "string" && body.error) || res.statusText || `HTTP ${res.status}`,
        Array.isArray(body.problems) ? body.problems : [],
      );
    }
    return res;
  }

  async function json<T>(path: string, method: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const res = await request(path, init);
    return (await res.json()) as T;
  }

  async function empty(path: string, method: string, body?: unknown): Promise<void> {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    await request(path, init);
  }

  return {
    getCatalog: (): Promise<CatalogListView> => json<CatalogListView>(`${baseUrl}/catalog`, "GET"),
    createOrder: (baseBook?: string): Promise<OrderView> =>
      json<OrderView>(`${baseUrl}/orders`, "POST", {
        consent: true,
        adult: true,
        termsVersion: TERMS_VERSION,
        ...(baseBook ? { baseBook } : {}),
      }),
    getOrder: (orderId: string): Promise<OrderView> => json<OrderView>(orderPath(orderId), "GET"),
    putFamily: (
      orderId: string,
      family: { people: PersonInput[]; titleLine?: string | null; dedication?: string | null },
    ): Promise<OrderView> => json<OrderView>(`${orderPath(orderId)}/family`, "PUT", family),
    putStep: (orderId: string, step: WizardStep): Promise<void> => empty(`${orderPath(orderId)}/step`, "PUT", { step }),
    putPhoto: async (orderId: string, personId: string, n: PhotoSlot, blob: Blob): Promise<OrderView> => {
      const res = await request(`${orderPath(orderId)}/photos/${seg(personId)}/${seg(n)}`, {
        method: "PUT",
        headers: { "content-type": blob.type },
        body: blob,
      });
      return (await res.json()) as OrderView;
    },
    deletePhoto: (orderId: string, personId: string, n: PhotoSlot): Promise<OrderView> =>
      json<OrderView>(`${orderPath(orderId)}/photos/${seg(personId)}/${seg(n)}`, "DELETE"),
    getEstimate: (orderId: string): Promise<EstimateView> =>
      json<EstimateView>(`${orderPath(orderId)}/estimate`, "GET"),
    startRun: (orderId: string, req: RunRequest): Promise<RunView> =>
      json<RunView>(`${orderPath(orderId)}/run`, "POST", req),
    putDescription: (orderId: string, personId: string, description: string): Promise<OrderView> =>
      json<OrderView>(`${orderPath(orderId)}/descriptions/${seg(personId)}`, "PUT", { description }),
    createShare: (orderId: string): Promise<ShareView> => json<ShareView>(`${orderPath(orderId)}/share`, "POST"),
    revokeShare: (orderId: string): Promise<void> => empty(`${orderPath(orderId)}/share`, "DELETE"),
    listSupportThreads: (): Promise<SupportThreadSummary[]> =>
      json<SupportThreadSummary[]>(`${baseUrl}/support/threads`, "GET"),
    createSupportThread: (input: { subject: string; body: string; orderId?: string }): Promise<SupportThreadView> =>
      json<SupportThreadView>(`${baseUrl}/support/threads`, "POST", input),
    getSupportThread: (tid: string): Promise<SupportThreadView> =>
      json<SupportThreadView>(`${baseUrl}/support/threads/${seg(tid)}`, "GET"),
    postSupportMessage: (tid: string, body: string): Promise<SupportThreadView> =>
      json<SupportThreadView>(`${baseUrl}/support/threads/${seg(tid)}/messages`, "POST", { body }),
    closeSupportThread: (tid: string): Promise<SupportThreadView> =>
      json<SupportThreadView>(`${baseUrl}/support/threads/${seg(tid)}/close`, "POST"),
    reopenSupportThread: (tid: string): Promise<SupportThreadView> =>
      json<SupportThreadView>(`${baseUrl}/support/threads/${seg(tid)}/reopen`, "POST"),
    deleteOrder: (orderId: string): Promise<void> => empty(orderPath(orderId), "DELETE"),
    fileUrl: (orderId: string, kind: FileKind, name: string): string =>
      `${orderPath(orderId)}/files/${seg(kind)}/${seg(name)}`,
    pdfUrl: (orderId: string): string => `${orderPath(orderId)}/pdf`,
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
