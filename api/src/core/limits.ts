// Spend allowance and settings: the database record (settings container), else the deploy settings as fallback.
import type { AccountRecord, SettingsRecord, Stores } from "../ports.js";
import { envCap } from "./order-view.js";

export const DEFAULT_USER_CAP_USD = 20;

export interface EffectiveSettings {
  userCapUsd: number;
  orderCapUsd: number;
  /** Stored admin entries (lower-cased emails or exact userIds); the owner is not in it. */
  admins: string[];
  source: "database" | "defaults";
  updatedAt: string | null;
}

type Env = Record<string, string | undefined>;

export function envUserCap(env: Env): number {
  const n = Number(env.USER_CAP_USD);
  return env.USER_CAP_USD !== undefined && env.USER_CAP_USD !== "" && Number.isFinite(n) && n > 0
    ? n
    : DEFAULT_USER_CAP_USD;
}

export async function loadSettings(stores: Pick<Stores, "settings">, env: Env): Promise<EffectiveSettings> {
  const rec: SettingsRecord | null = await stores.settings.get();
  if (rec) {
    return {
      userCapUsd: rec.userCapUsd,
      orderCapUsd: rec.orderCapUsd,
      admins: Array.isArray(rec.admins) ? rec.admins : [],
      source: "database",
      updatedAt: rec.updatedAt ?? null,
    };
  }
  return { userCapUsd: envUserCap(env), orderCapUsd: envCap(env), admins: [], source: "defaults", updatedAt: null };
}

/** The owner from OWNER_EMAIL (trimmed): equals the email case-insensitively or the userId exactly. An empty OWNER_EMAIL matches nobody. */
export function isOwner(who: { userId: string; email: string | null }, env: Env): boolean {
  const owner = (env.OWNER_EMAIL ?? "").trim();
  if (!owner) return false;
  return who.userId === owner || (who.email !== null && who.email.toLowerCase() === owner.toLowerCase());
}

export function isAdmin(
  who: { userId: string; email: string | null },
  settings: Pick<EffectiveSettings, "admins">,
  env: Env,
): boolean {
  if (isOwner(who, env)) return true;
  const email = who.email?.toLowerCase() ?? null;
  return settings.admins.some((a) =>
    a.includes("@") ? email !== null && a.toLowerCase() === email : a === who.userId,
  );
}

export const personCap = (
  account: Pick<AccountRecord, "capOverrideUsd">,
  settings: Pick<EffectiveSettings, "userCapUsd">,
): number => account.capOverrideUsd ?? settings.userCapUsd;

/** All the person's other books from the cost log plus the current book's ledger spend (D5). */
export async function personSpent(
  stores: Pick<Stores, "costs">,
  account: Pick<AccountRecord, "orderIds">,
  currentOrderId?: string,
  currentLedgerUsd = 0,
): Promise<number> {
  const others = account.orderIds.filter((id) => id !== currentOrderId);
  return (await stores.costs.sumByOrders(others)) + (Number(currentLedgerUsd) || 0);
}

/** Dollars rounded down to whole cents. */
export const floorCents = (n: number): number => Math.floor(n * 100 + 1e-6) / 100;
export const roundCents = (n: number): number => Math.round(n * 100) / 100;
export const usd = (n: number): string => `$${n.toFixed(2)}`;
