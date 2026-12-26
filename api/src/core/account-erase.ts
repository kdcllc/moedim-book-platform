// The full erase of one person (DELETE /api/admin/people/{userId}). Nothing here logs.
import type { AdminPersonDeleteResult } from "../../../src/create/api-types.js";
import type { OrderRecord, Principal, Stores } from "../ports.js";
import { codeIdOf, emailRateIdOf } from "./code-id.js";
import { HttpError } from "./http.js";
import { isAdmin, loadSettings } from "./limits.js";

export interface EraseRequest {
  userId: string;
  /** The typed confirmation, as sent. */
  confirmEmail: unknown;
  caller: Principal;
  env: Record<string, string | undefined>;
  /** Settles a run whose workflow has ended, so a finished run does not block the erase. */
  settle: (o: OrderRecord) => Promise<OrderRecord>;
}

/**
 * Removes the person's orders and files, cost entries, support threads, sessions and sign-in records, then the
 * account. The account goes last: after a failure part way, the same call can be run again.
 */
export async function eraseAccount(stores: Stores, req: EraseRequest): Promise<AdminPersonDeleteResult> {
  const { userId, caller, env } = req;
  const account = await stores.accounts.get(userId);
  if (!account) throw new HttpError(404, "unknown person");
  // read the settings directly: with a failing settings store a database admin must not look like a customer
  const settings = await loadSettings(stores, env);
  if (userId === caller.userId || isAdmin({ userId, email: account.email }, settings, env))
    throw new HttpError(403, "the owner, admins and yourself cannot be deleted");
  const typed = typeof req.confirmEmail === "string" ? req.confirmEmail.trim().toLowerCase() : "";
  if (!account.email || typed !== account.email.toLowerCase())
    throw new HttpError(400, "the email does not match this person");

  const ids = new Set([...account.orderIds, ...(await stores.orders.listByOwner(userId)).map((o) => o.id)]);
  const live: string[] = [];
  for (const id of [...ids]) {
    const o = await stores.orders.get(id);
    if (!o) continue;
    // an id also listed here but owned by someone else is not this person's to remove
    if (o.ownerId !== userId) {
      ids.delete(id);
      continue;
    }
    if ((await req.settle(o)).run.state === "running")
      throw new HttpError(409, "a run is in progress; wait for it to finish");
    live.push(id);
  }

  for (const id of live) {
    await stores.files.deleteOrder(id);
    await stores.orders.delete(id);
  }
  await stores.costs.deleteByOrders([...ids]);
  const threads = await stores.support.listByOwner(userId);
  for (const t of threads) await stores.support.delete(t.id);
  await stores.sessions?.deleteByUser(userId);
  await stores.codes?.delete(codeIdOf(account.email));
  await stores.codes?.delete(emailRateIdOf(account.email));
  await stores.accounts.delete(userId);
  return { userId, orders: live.length, threads: threads.length };
}
