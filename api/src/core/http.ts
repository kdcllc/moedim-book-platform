// Small response helpers and the error type shared by the core handler modules.
import type { CoreResponse } from "../ports.js";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const COMMON = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export function jsonResponse(status: number, body: unknown): CoreResponse {
  return {
    status,
    headers: { ...COMMON, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

export function errorResponse(status: number, error: string, problems?: string[]): CoreResponse {
  return jsonResponse(status, problems ? { error, problems } : { error });
}

export function emptyResponse(status: number): CoreResponse {
  return { status, headers: { ...COMMON }, body: null };
}

export function fileResponse(bytes: Uint8Array, contentType: string, extra: Record<string, string> = {}): CoreResponse {
  return {
    status: 200,
    headers: {
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "content-type": contentType,
      ...extra,
    },
    body: bytes,
  };
}

export const isObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
