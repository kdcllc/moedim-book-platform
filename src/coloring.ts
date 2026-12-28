import { assetUrl } from "./data";
import { byId, el } from "./dom";

/** File name for a downloaded coloring page, e.g. "moedim-dev-books-coloring-p12.png". */
export function coloringFileName(pageNumber: number, file: string): string {
  const ext = (file.match(/\.(\w+)$/)?.[1] ?? "png").toLowerCase();
  return `moedim-dev-books-coloring-p${String(pageNumber).padStart(2, "0")}.${ext}`;
}

/** Downloads the coloring picture. Falls back to opening it in a new tab. */
export async function downloadColoring(file: string, pageNumber: number): Promise<void> {
  const name = coloringFileName(pageNumber, file);
  try {
    const res = await fetch(assetUrl(file));
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = el("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    window.open(assetUrl(file), "_blank", "noopener");
  }
}

let afterPrint: (() => void) | null = null;

/** Ends print mode once: removes the print-only page state and runs the caller's follow-up. */
function finishPrinting(): void {
  if (!document.body.classList.contains("printing")) return;
  document.body.classList.remove("printing");
  const next = afterPrint;
  afterPrint = null;
  next?.();
}

/** Fills the hidden print sheet with the coloring page and opens the print dialog.
 *  `onDone` runs once printing ends (the dialog closed). */
export function printColoring(file: string, title: string, bookTitle: string, onDone?: () => void): void {
  const sheet = byId("print-sheet");
  sheet.textContent = "";
  sheet.append(el("p", "print-book", bookTitle));
  sheet.append(el("h2", "print-title", title));
  const img = el("img", "print-image");
  img.alt = `Coloring page: ${title}`;
  sheet.append(img);
  sheet.append(el("p", "print-name", "Colored by: ______________________________"));

  const go = (): void => {
    afterPrint = onDone ?? null;
    document.body.classList.add("printing");
    window.print();
  };
  img.addEventListener("load", go, { once: true });
  img.addEventListener("error", go, { once: true });
  img.src = assetUrl(file);
}

// `afterprint` is the usual signal; some mobile browsers skip it, so the print media query leaving
// "print" also ends print mode.
window.addEventListener("afterprint", finishPrinting);
window.matchMedia?.("print").addEventListener?.("change", (e) => {
  if (!e.matches) finishPrinting();
});
