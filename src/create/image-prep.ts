import type { CropRect } from "./crop";

// Resizes a photo in the browser and re-encodes it as JPEG. Drawing to a canvas drops EXIF
// (including location). Never upscales.
export const MAX_SIDE = 1600;
export const JPEG_QUALITY = 0.9;

export class PhotoPrepError extends Error {}

export function fitSize(w: number, h: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Longer side the crop tool decodes a group photo to (bounds phone memory; the output stays 1600 px or less). */
export const CROP_DECODE_MAX_SIDE = 4096;

export interface DecodedPhoto {
  source: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

const OPEN_ERROR =
  "This picture could not be opened. If it is a HEIC photo, choose a JPEG or PNG, or change the camera setting to 'Most Compatible'.";

// Reads the EXIF-rotated size from the loaded header (no full decode: load, not decode()).
async function naturalSize(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("load"));
      img.src = url;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Decodes a picture. With `maxSide` the decode is bounded to that longer side (never decoded at full size first). */
export async function decodePhoto(file: File, maxSide?: number): Promise<DecodedPhoto> {
  let target: { width: number; height: number } | null = null;
  if (maxSide) {
    try {
      const size = await naturalSize(file);
      const longer = Math.max(size.width, size.height);
      if (longer > maxSide) target = fitSize(size.width, size.height, maxSide);
    } catch {
      throw new PhotoPrepError(OPEN_ERROR);
    }
  }
  if (typeof createImageBitmap === "function") {
    try {
      const opts: ImageBitmapOptions = { imageOrientation: "from-image" };
      if (target) {
        // Pass only the longer side's size so the browser keeps the aspect ratio.
        if (target.width >= target.height) opts.resizeWidth = target.width;
        else opts.resizeHeight = target.height;
        opts.resizeQuality = "high";
      }
      const bmp = await createImageBitmap(file, opts);
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // fall through to <img>
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (target) {
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new PhotoPrepError("This browser cannot resize pictures.");
      ctx.drawImage(img, 0, 0, target.width, target.height);
      URL.revokeObjectURL(url);
      return {
        source: canvas,
        width: target.width,
        height: target.height,
        close: () => {
          canvas.width = 0;
          canvas.height = 0;
        },
      };
    }
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    if (e instanceof PhotoPrepError) throw e;
    throw new PhotoPrepError(OPEN_ERROR);
  }
}

export async function preparePhoto(file: File): Promise<Blob> {
  if (file.type && !file.type.startsWith("image/")) {
    throw new PhotoPrepError("That file is not a picture. Choose a JPEG or PNG photo.");
  }
  const dec = await decodePhoto(file).catch((e: unknown) => {
    if (e instanceof PhotoPrepError) throw e;
    throw new PhotoPrepError("This picture could not be opened. Try a JPEG or PNG photo.");
  });
  try {
    if (!dec.width || !dec.height) throw new PhotoPrepError("This picture could not be opened.");
    const { width, height } = fitSize(dec.width, dec.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new PhotoPrepError("This browser cannot resize pictures.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(dec.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new PhotoPrepError("This picture could not be saved. Try another one.");
    return blob;
  } finally {
    dec.close();
  }
}

/** Cuts `rect` (pixels of the decoded `source`) into a JPEG of 1600 px or less; EXIF is dropped by the canvas re-encode. */
export async function cropPhoto(source: CanvasImageSource, rect: CropRect): Promise<Blob> {
  if (!(rect.width >= 1) || !(rect.height >= 1)) throw new PhotoPrepError("Draw a box around the person first.");
  const { width, height } = fitSize(rect.width, rect.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoPrepError("This browser cannot resize pictures.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", JPEG_QUALITY));
  if (!blob) throw new PhotoPrepError("This picture could not be saved. Try another one.");
  return blob;
}
