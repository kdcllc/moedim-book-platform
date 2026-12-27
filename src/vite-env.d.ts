/// <reference types="vite/client" />

/** "version" from package.json, set by vite.config.ts. Names the offline caches. */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Where people write to leave the waiting list; set at build time, never committed. */
  readonly VITE_CONTACT_EMAIL?: string;
}
