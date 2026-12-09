// Saved order id. Every access is guarded: the page still works when storage is blocked.
const KEY = "create:orderId";

export function loadOrderId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveOrderId(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // storage unavailable
  }
}

export function clearOrderId(): void {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(FURTHEST);
  } catch {
    // storage unavailable
  }
}

// The furthest step this browser reached for the saved order: the step list links up to it.
const FURTHEST = "create:furthest";

export function loadFurthest(orderId: string): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(FURTHEST) ?? "null") as { id?: unknown; step?: unknown } | null;
    return v && v.id === orderId && typeof v.step === "string" ? v.step : null;
  } catch {
    return null;
  }
}

export function saveFurthest(orderId: string, step: string): void {
  try {
    localStorage.setItem(FURTHEST, JSON.stringify({ id: orderId, step }));
  } catch {
    // storage unavailable
  }
}
