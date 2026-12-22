import { afterEach, describe, expect, it } from "vitest";
import {
  type CropRect,
  clampRect,
  cropStatus,
  defaultRect,
  dragHandle,
  fromDisplay,
  GOOD_CROP_SIDE,
  keyStep,
  MIN_CROP_SIDE,
  rectFromDrag,
  toDisplay,
} from "../../src/create/crop";
import {
  CROP_DECODE_MAX_SIDE,
  cropPhoto,
  decodePhoto,
  fitSize,
  JPEG_QUALITY,
  PhotoPrepError,
} from "../../src/create/image-prep";

const W = 1000;
const H = 800;
const R: CropRect = { x: 300, y: 200, width: 400, height: 300 };

describe("clampRect", () => {
  it("rounds, keeps inside the image, min 1 px", () => {
    expect(clampRect({ x: 10.4, y: 9.6, width: 20.5, height: 0 }, W, H)).toEqual({
      x: 10,
      y: 10,
      width: 21,
      height: 1,
    });
    expect(clampRect({ x: -50, y: -5, width: 100, height: 100 }, W, H)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(clampRect({ x: 950, y: 790, width: 100, height: 100 }, W, H)).toEqual({
      x: 900,
      y: 700,
      width: 100,
      height: 100,
    });
    expect(clampRect({ x: 0, y: 0, width: 5000, height: 5000 }, W, H)).toEqual({ x: 0, y: 0, width: W, height: H });
  });
});

describe("rectFromDrag", () => {
  const out = { x: 300, y: 200, width: 100, height: 50 };
  it("works in all four directions", () => {
    expect(rectFromDrag({ x: 300, y: 200 }, { x: 400, y: 250 }, W, H)).toEqual(out);
    expect(rectFromDrag({ x: 400, y: 250 }, { x: 300, y: 200 }, W, H)).toEqual(out);
    expect(rectFromDrag({ x: 400, y: 200 }, { x: 300, y: 250 }, W, H)).toEqual(out);
    expect(rectFromDrag({ x: 300, y: 250 }, { x: 400, y: 200 }, W, H)).toEqual(out);
  });
  it("clamps at every edge", () => {
    expect(rectFromDrag({ x: 500, y: 400 }, { x: -100, y: -100 }, W, H)).toEqual({
      x: 0,
      y: 0,
      width: 500,
      height: 400,
    });
    expect(rectFromDrag({ x: 500, y: 400 }, { x: 5000, y: 5000 }, W, H)).toEqual({
      x: 500,
      y: 400,
      width: 500,
      height: 400,
    });
  });
  it("a click without movement is 1 px, inside the image", () => {
    expect(rectFromDrag({ x: 1000, y: 800 }, { x: 1000, y: 800 }, W, H)).toEqual({
      x: 999,
      y: 799,
      width: 1,
      height: 1,
    });
  });
});

describe("dragHandle", () => {
  it("move translates and keeps the size", () => {
    expect(dragHandle(R, "move", 50, -20, W, H)).toEqual({ x: 350, y: 180, width: 400, height: 300 });
  });
  it("move stops at each edge with the size kept", () => {
    expect(dragHandle(R, "move", -9999, 0, W, H)).toEqual({ ...R, x: 0 });
    expect(dragHandle(R, "move", 9999, 0, W, H)).toEqual({ ...R, x: 600 });
    expect(dragHandle(R, "move", 0, -9999, W, H)).toEqual({ ...R, y: 0 });
    expect(dragHandle(R, "move", 0, 9999, W, H)).toEqual({ ...R, y: 500 });
  });
  it("each corner moves only itself; the opposite corner stays", () => {
    expect(dragHandle(R, "nw", -50, -40, W, H)).toEqual({ x: 250, y: 160, width: 450, height: 340 });
    expect(dragHandle(R, "ne", 50, -40, W, H)).toEqual({ x: 300, y: 160, width: 450, height: 340 });
    expect(dragHandle(R, "sw", -50, 40, W, H)).toEqual({ x: 250, y: 200, width: 450, height: 340 });
    expect(dragHandle(R, "se", 50, 40, W, H)).toEqual({ x: 300, y: 200, width: 450, height: 340 });
  });
  it("corners stop at the image edges", () => {
    expect(dragHandle(R, "nw", -9999, -9999, W, H)).toEqual({ x: 0, y: 0, width: 700, height: 500 });
    expect(dragHandle(R, "se", 9999, 9999, W, H)).toEqual({ x: 300, y: 200, width: 700, height: 600 });
  });
  it("dragging past the opposite corner flips the box (never inverted, never below 1 px)", () => {
    expect(dragHandle(R, "se", -500, -400, W, H)).toEqual({ x: 200, y: 100, width: 100, height: 100 });
    expect(dragHandle(R, "nw", 400, 300, W, H)).toEqual({ x: 700, y: 500, width: 1, height: 1 });
    const r = dragHandle(R, "se", -400, -300, W, H);
    expect(r.width).toBeGreaterThanOrEqual(1);
    expect(r.height).toBeGreaterThanOrEqual(1);
  });
});

describe("keyStep", () => {
  it("step is 1 % of the longer side, Shift 10 %", () => {
    expect(keyStep(R, "ArrowRight", false, W, H, "move")).toEqual({ ...R, x: 310 });
    expect(keyStep(R, "ArrowLeft", false, W, H, "move")).toEqual({ ...R, x: 290 });
    expect(keyStep(R, "ArrowDown", true, W, H, "move")).toEqual({ ...R, y: 300 });
    expect(keyStep(R, "ArrowUp", true, W, H, "move")).toEqual({ ...R, y: 100 });
  });
  it("at least 1 px on tiny images", () => {
    expect(keyStep({ x: 1, y: 1, width: 5, height: 5 }, "ArrowRight", false, 20, 20, "move")).toEqual({
      x: 2,
      y: 1,
      width: 5,
      height: 5,
    });
  });
  it("resize grows and shrinks the right/bottom edges", () => {
    expect(keyStep(R, "ArrowRight", false, W, H, "resize")).toEqual({ ...R, width: 410 });
    expect(keyStep(R, "ArrowLeft", false, W, H, "resize")).toEqual({ ...R, width: 390 });
    expect(keyStep(R, "ArrowDown", true, W, H, "resize")).toEqual({ ...R, height: 400 });
    expect(keyStep(R, "ArrowUp", true, W, H, "resize")).toEqual({ ...R, height: 200 });
  });
  it("move and resize stop at the image edges; resize keeps 1 px", () => {
    expect(keyStep({ ...R, x: 0 }, "ArrowLeft", true, W, H, "move")).toEqual({ ...R, x: 0 });
    expect(keyStep({ ...R, x: 600 }, "ArrowRight", true, W, H, "resize")).toEqual({ ...R, x: 600, width: 400 });
    expect(keyStep({ x: 0, y: 0, width: 5, height: 5 }, "ArrowLeft", true, W, H, "resize")).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 5,
    });
  });
  it("other keys give null", () => {
    expect(keyStep(R, "a", false, W, H, "move")).toBeNull();
    expect(keyStep(R, "Enter", true, W, H, "resize")).toBeNull();
  });
});

describe("defaultRect", () => {
  it("is a centred square of half the shorter side", () => {
    expect(defaultRect(1000, 800)).toEqual({ x: 300, y: 200, width: 400, height: 400 });
    expect(defaultRect(800, 1000)).toEqual({ x: 200, y: 300, width: 400, height: 400 });
  });
  it("stays valid on a tiny image", () => {
    expect(defaultRect(1, 1)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });
});

describe("cropStatus", () => {
  const sq = (n: number) => ({ x: 0, y: 0, width: n, height: n });
  it("thresholds at 255/256/511/512", () => {
    expect(MIN_CROP_SIDE).toBe(256);
    expect(GOOD_CROP_SIDE).toBe(512);
    expect(cropStatus(sq(255))).toEqual({
      canSave: false,
      warning: "Too small: draw a bigger box around the head and shoulders.",
    });
    expect(cropStatus(sq(256))).toMatchObject({ canSave: true });
    expect(cropStatus(sq(256)).warning).toMatch(/^Small: the face may not be recognised/);
    expect(cropStatus(sq(511)).warning).toMatch(/^Small:/);
    expect(cropStatus(sq(512))).toEqual({ canSave: true, warning: null });
  });
  it("uses the shorter side", () => {
    expect(cropStatus({ x: 0, y: 0, width: 2000, height: 255 }).canSave).toBe(false);
    expect(cropStatus({ x: 0, y: 0, width: 255, height: 2000 }).canSave).toBe(false);
  });
});

describe("display mapping", () => {
  it("maps with the scale", () => {
    expect(toDisplay(R, 0.5)).toEqual({ x: 150, y: 100, width: 200, height: 150 });
    expect(fromDisplay({ x: 150, y: 100, width: 200, height: 150 }, 0.5)).toEqual(R);
  });
  it("never returns a width or height below 1", () => {
    expect(fromDisplay({ x: 0, y: 0, width: 0.1, height: 0 }, 2)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });
  it("round-trips whole source pixels", () => {
    for (const scale of [0.1, 0.37, 0.5, 1, 1.5]) {
      const r = { x: 123, y: 457, width: 311, height: 89 };
      expect(fromDisplay(toDisplay(r, scale), scale)).toEqual(r);
    }
  });
});

describe("cropPhoto (stubbed canvas)", () => {
  const g = globalThis as any;
  const saved = g.document;
  afterEach(() => {
    g.document = saved;
  });
  function stub(blob: Blob | null) {
    const calls: any[][] = [];
    const canvas: any = {
      width: 0,
      height: 0,
      getContext: () => ({
        set fillStyle(v: string) {
          calls.push(["fillStyle", v]);
        },
        fillRect: (...a: any[]) => calls.push(["fillRect", ...a]),
        drawImage: (...a: any[]) => calls.push(["drawImage", ...a]),
      }),
      toBlob: (cb: (b: Blob | null) => void, type: string, q: number) => {
        calls.push(["toBlob", type, q]);
        cb(blob);
      },
    };
    g.document = { createElement: () => canvas };
    return { canvas, calls };
  }

  it("draws exactly the rect onto a fitSize canvas, white first, as JPEG", async () => {
    const out = new Blob(["x"]);
    const { canvas, calls } = stub(out);
    const src = {} as CanvasImageSource;
    const rect = { x: 100, y: 50, width: 3200, height: 1600 };
    expect(await cropPhoto(src, rect)).toBe(out);
    const fit = fitSize(rect.width, rect.height);
    expect(fit.width).toBe(1600);
    expect([canvas.width, canvas.height]).toEqual([fit.width, fit.height]);
    expect(calls[0]).toEqual(["fillStyle", "#fff"]);
    expect(calls[1]).toEqual(["fillRect", 0, 0, fit.width, fit.height]);
    expect(calls[2]).toEqual(["drawImage", src, 100, 50, 3200, 1600, 0, 0, fit.width, fit.height]);
    expect(calls[3]).toEqual(["toBlob", "image/jpeg", JPEG_QUALITY]);
  });

  it("never upscales a small crop", async () => {
    const { canvas } = stub(new Blob(["x"]));
    await cropPhoto({} as CanvasImageSource, { x: 0, y: 0, width: 300, height: 200 });
    expect([canvas.width, canvas.height]).toEqual([300, 200]);
  });

  it("a null blob is a PhotoPrepError", async () => {
    stub(null);
    await expect(cropPhoto({} as CanvasImageSource, { x: 0, y: 0, width: 300, height: 300 })).rejects.toBeInstanceOf(
      PhotoPrepError,
    );
  });
});

describe("decodePhoto with maxSide (stubbed Image and createImageBitmap)", () => {
  const g = globalThis as any;
  const saved = { Image: g.Image, cib: g.createImageBitmap, url: g.URL.createObjectURL, rev: g.URL.revokeObjectURL };
  afterEach(() => {
    g.Image = saved.Image;
    g.createImageBitmap = saved.cib;
    g.URL.createObjectURL = saved.url;
    g.URL.revokeObjectURL = saved.rev;
  });

  it("probes the size by load (never decode()) and resizes only the longer side", async () => {
    let decodeCalled = false;
    g.URL.createObjectURL = () => "blob:x";
    g.URL.revokeObjectURL = () => {};
    g.Image = class {
      naturalWidth = 8000;
      naturalHeight = 4000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode() {
        decodeCalled = true;
        return Promise.resolve();
      }
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    };
    const seen: any[] = [];
    g.createImageBitmap = async (_f: unknown, opts: any) => {
      seen.push(opts);
      return { width: 4096, height: 2048, close() {} };
    };
    const dec = await decodePhoto(new File(["x"], "a.jpg", { type: "image/jpeg" }), CROP_DECODE_MAX_SIDE);
    expect(decodeCalled).toBe(false);
    expect(seen).toEqual([{ imageOrientation: "from-image", resizeWidth: 4096, resizeQuality: "high" }]);
    expect([dec.width, dec.height]).toEqual([4096, 2048]);
  });
});
