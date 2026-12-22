// Pure crop geometry for the Photos step's "Crop from a family photo" tool (no DOM).
// All rectangles are in source-image pixels and are integers after every operation.
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A crop whose shorter side is below this cannot be saved. */
export const MIN_CROP_SIDE = 256;
/** Below this the preview warns that the face may not be recognised. */
export const GOOD_CROP_SIDE = 512;

export type CropHandle = "nw" | "ne" | "sw" | "se" | "move";

interface Pt {
  x: number;
  y: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Inside the image, width/height at least 1, rounded. Size is kept when the box only sticks out (it is shifted). */
export function clampRect(r: CropRect, imgW: number, imgH: number): CropRect {
  const width = clamp(Math.round(r.width), 1, imgW);
  const height = clamp(Math.round(r.height), 1, imgH);
  return {
    x: clamp(Math.round(r.x), 0, imgW - width),
    y: clamp(Math.round(r.y), 0, imgH - height),
    width,
    height,
  };
}

/** A box between two points, any drag direction; points are clamped to the image, at least 1 px each way. */
export function rectFromDrag(start: Pt, end: Pt, imgW: number, imgH: number): CropRect {
  const ax = clamp(Math.round(start.x), 0, imgW);
  const ay = clamp(Math.round(start.y), 0, imgH);
  const bx = clamp(Math.round(end.x), 0, imgW);
  const by = clamp(Math.round(end.y), 0, imgH);
  return clampRect(
    {
      x: Math.min(ax, bx),
      y: Math.min(ay, by),
      width: Math.max(1, Math.abs(bx - ax)),
      height: Math.max(1, Math.abs(by - ay)),
    },
    imgW,
    imgH,
  );
}

/**
 * `move` translates (size kept, stops at the edges). A corner moves that corner only; the opposite corner stays fixed.
 * Dragging a corner past the opposite one flips the box consistently (the box is the span between the two points),
 * and it never gets smaller than 1 px.
 */
export function dragHandle(
  r: CropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  imgW: number,
  imgH: number,
): CropRect {
  const c = clampRect(r, imgW, imgH);
  if (handle === "move") return clampRect({ ...c, x: c.x + dx, y: c.y + dy }, imgW, imgH);
  const left = handle === "nw" || handle === "sw";
  const top = handle === "nw" || handle === "ne";
  const moved: Pt = { x: (left ? c.x : c.x + c.width) + dx, y: (top ? c.y : c.y + c.height) + dy };
  const fixed: Pt = { x: left ? c.x + c.width : c.x, y: top ? c.y + c.height : c.y };
  return rectFromDrag(fixed, moved, imgW, imgH);
}

/** Arrow keys: step is 1 % of the longer image side (at least 1 px), Shift is 10 %. Other keys give null. */
export function keyStep(
  r: CropRect,
  key: string,
  shift: boolean,
  imgW: number,
  imgH: number,
  mode: "move" | "resize",
): CropRect | null {
  const dirs: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const d = dirs[key];
  if (!d) return null;
  const step = Math.max(1, Math.round(Math.max(imgW, imgH) * (shift ? 0.1 : 0.01)));
  const c = clampRect(r, imgW, imgH);
  if (mode === "move") return clampRect({ ...c, x: c.x + d[0] * step, y: c.y + d[1] * step }, imgW, imgH);
  // Resize keeps the top-left corner: the right/bottom edges stop at the image edge, the size at 1 px.
  return {
    ...c,
    width: clamp(c.width + d[0] * step, 1, imgW - c.x),
    height: clamp(c.height + d[1] * step, 1, imgH - c.y),
  };
}

/** A centred square of half the shorter image side. */
export function defaultRect(imgW: number, imgH: number): CropRect {
  const side = Math.max(1, Math.round(Math.min(imgW, imgH) / 2));
  return clampRect({ x: (imgW - side) / 2, y: (imgH - side) / 2, width: side, height: side }, imgW, imgH);
}

export function cropStatus(r: CropRect): { canSave: boolean; warning: string | null } {
  const side = Math.min(r.width, r.height);
  if (side < MIN_CROP_SIDE) {
    return { canSave: false, warning: "Too small: draw a bigger box around the head and shoulders." };
  }
  if (side < GOOD_CROP_SIDE) {
    return {
      canSave: true,
      warning: "Small: the face may not be recognised. A bigger box or a sharper photo works better.",
    };
  }
  return { canSave: true, warning: null };
}

/** Source pixels to on-screen pixels (`scale` = displayed width / source width). Not rounded. */
export function toDisplay(r: CropRect, scale: number): CropRect {
  return { x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale };
}

/** On-screen pixels back to whole source pixels. */
export function fromDisplay(r: CropRect, scale: number): CropRect {
  return {
    x: Math.round(r.x / scale),
    y: Math.round(r.y / scale),
    width: Math.max(1, Math.round(r.width / scale)),
    height: Math.max(1, Math.round(r.height / scale)),
  };
}
