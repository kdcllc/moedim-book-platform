// The drawn "good vs bad crop" example for the crop tool: simple illustrated figures and a box, as inline SVG.
// Illustrated shapes only (no photos, no real people).
import { h } from "./ui";

const NS = "http://www.w3.org/2000/svg";

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  kids: SVGElement[] = [],
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  node.append(...kids);
  return node;
}

/** A head and shoulders centred at `cx`; the head is a circle of radius 14 with hair on top. */
function figure(cx: number, fill: string, hair: string): SVGElement {
  return svg("g", {}, [
    svg("path", {
      d: `M${cx - 24} 96 C${cx - 24} 70 ${cx - 12} 64 ${cx} 64 C${cx + 12} 64 ${cx + 24} 70 ${cx + 24} 96 Z`,
      fill,
    }),
    svg("circle", { cx, cy: 46, r: 14, fill: "#f2c9a0" }),
    svg("path", {
      d: `M${cx - 15} 44 C${cx - 15} 28 ${cx + 15} 28 ${cx + 15} 44 C${cx + 8} 38 ${cx - 8} 38 ${cx - 15} 44 Z`,
      fill: hair,
    }),
  ]);
}

/** A two-tone box (white under dark) so it shows on any picture. */
function box(x: number, y: number, w: number, hgt: number): SVGElement {
  return svg("g", { fill: "none" }, [
    svg("rect", { x, y, width: w, height: hgt, stroke: "#fff", "stroke-width": 4 }),
    svg("rect", { x, y, width: w, height: hgt, stroke: "#1b1b1b", "stroke-width": 2, "stroke-dasharray": "6 3" }),
  ]);
}

function panel(label: string, caption: string, aria: string, content: SVGElement[]): HTMLElement {
  const art = svg("svg", { viewBox: "0 0 120 100", role: "img", "aria-label": aria, class: "crop-example-art" }, [
    svg("rect", { x: 0, y: 0, width: 120, height: 100, fill: "#dfe9ee" }),
    ...content,
  ]);
  return h("figure", { class: "crop-example-panel" }, [
    art,
    h("figcaption", {}, [h("strong", {}, label), ` ${caption}`]),
  ]);
}

export function cropExample(): HTMLElement {
  return h("div", { class: "crop-example" }, [
    panel(
      "Good",
      "Whole head and shoulders, one person.",
      "Drawing of one person with a box around the whole head and the shoulders, with a little room around the hair.",
      [figure(60, "#6b8fb3", "#5a3a22"), box(28, 16, 64, 80)],
    ),
    panel(
      "Too tight",
      "The chin and hair are cut off.",
      "Drawing of one person with a small box that covers only the middle of the face, cutting off the hair and the chin.",
      [figure(60, "#b36b6b", "#5a3a22"), box(50, 36, 22, 18)],
    ),
    panel(
      "Two people",
      "Only one person per box.",
      "Drawing of two people standing side by side with one box around both of them, which is not allowed.",
      [figure(36, "#6b8fb3", "#5a3a22"), figure(86, "#8fb36b", "#c9a227"), box(8, 16, 108, 80)],
    ),
  ]);
}
