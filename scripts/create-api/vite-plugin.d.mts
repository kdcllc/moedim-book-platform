import type { Plugin } from "vite";

/** Mounts the local family-book wizard API (/api) on the Vite dev server. Dev only: no preview, no build. */
export function createApiPlugin(): Plugin;
