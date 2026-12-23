import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";

// A synthetic family order book for the reader tests, built from the real foundation book.
// Only page 4's picture is an order picture (a 1-pixel PNG generated here as bytes, served by a route);
// every other picture keeps its existing foundation file, so no image is committed.

export const ORDER_ID = "test-order";
export const TITLE_LINE = "For the Levi family";
export const DEDICATION = "For Noa, who lit the first candle.";

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const PNG_BYTES = Buffer.from(PNG_BASE64, "base64");

export const foundation = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "books", "hanukkah", "book.json"), "utf8"),
) as {
  version: string;
  title: string;
  pages: { number: number; image: { file: string } }[];
  [key: string]: unknown;
};

export interface OrderBookOptions {
  orderId?: string;
  titleLine?: string;
  dedication?: string;
  /** A hidden mouse on page 4 (`name` is the mouse's name in the reader's question). */
  mouse?: { hint: string; name?: string };
  /** Page 4's title becomes blank. */
  blankTitle?: boolean;
}

/** The order book: the foundation with page 4 pointing at the served order picture, plus a personalization block. */
export function buildFixtureBook(opts: OrderBookOptions = {}): Record<string, unknown> {
  const orderId = opts.orderId ?? ORDER_ID;
  const book = structuredClone(foundation);
  const page4 = book.pages.find((p) => p.number === 4);
  if (!page4) throw new Error("foundation book has no page 4");
  page4.image.file = `orders/${orderId}/images/page-04.png`;
  if (opts.blankTitle) (page4 as unknown as Record<string, unknown>).title = "  ";
  if (opts.mouse) (page4 as unknown as Record<string, unknown>).hiddenMouse = opts.mouse;
  const personalization: Record<string, unknown> = {
    orderId,
    foundationVersion: foundation.version,
    createdAt: "2026-01-01T00:00:00Z",
    people: [
      { id: "dad", name: "Dad", role: "abba", ageGroup: "adult", mode: "described" },
      { id: "kid", name: "Kid", role: "child", ageGroup: "child-6-9", mode: "described" },
    ],
    pages: [{ number: 4, members: ["dad", "kid"] }],
  };
  const titleLine = "titleLine" in opts ? opts.titleLine : TITLE_LINE;
  const dedication = "dedication" in opts ? opts.dedication : DEDICATION;
  if (titleLine) personalization.titleLine = titleLine;
  if (dedication) personalization.dedication = dedication;
  book.personalization = personalization;
  return book;
}

/**
 * Serves the order book and its one picture. Uses context.route (not page.route) so requests made
 * by the service worker are intercepted too. Returns the list of served paths.
 */
export async function routeOrder(context: BrowserContext, opts: OrderBookOptions = {}): Promise<string[]> {
  const orderId = opts.orderId ?? ORDER_ID;
  const served: string[] = [];
  const body = JSON.stringify(buildFixtureBook(opts));
  await context.route(`**/orders/${orderId}/book.json`, (route) => {
    served.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 200, contentType: "application/json", body });
  });
  await context.route(`**/orders/${orderId}/images/page-04.png`, (route) => {
    served.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG_BYTES });
  });
  return served;
}
