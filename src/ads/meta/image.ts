import { IMAGE } from "./limits";

export type ImageInfo = { mime: "image/jpeg" | "image/png"; width: number; height: number };

const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** JPEG markers that carry the picture's size (start of frame). */
const isFrame = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/**
 * What kind of image these bytes are and how large, read from the file's own header. The file
 * name and the type the browser claims are not trusted. Null when it is not a JPEG or PNG.
 */
export function readImage(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length >= 24 && PNG.every((v, i) => bytes[i] === v) && String.fromCharCode(...bytes.subarray(12, 16)) === "IHDR") {
    const width = u32(bytes, 16);
    const height = u32(bytes, 20);
    return width > 0 && height > 0 && width <= 30_000 && height <= 30_000 ? { mime: "image/png", width, height } : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) {
        at++; // padding
      } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        at += 2; // markers without a length
      } else if (isFrame(marker)) {
        const height = u16(bytes, at + 5);
        const width = u16(bytes, at + 7);
        return width > 0 && height > 0 ? { mime: "image/jpeg", width, height } : null;
      } else {
        const length = u16(bytes, at + 2);
        if (length < 2) return null;
        at += 2 + length;
      }
    }
  }
  return null;
}

export type ImageProblem = "too-large" | "not-image" | "too-small";

/** Why an upload is refused, or the image's details when it is accepted. */
export function acceptImage(bytes: Uint8Array): ImageInfo | ImageProblem {
  if (bytes.length === 0 || bytes.length > IMAGE.maxBytes) return bytes.length === 0 ? "not-image" : "too-large";
  const info = readImage(bytes);
  if (!info) return "not-image";
  return info.width < IMAGE.minWidth ? "too-small" : info;
}

/** A note when the image is not the 4:5 shape Meta recommends for the feed. It still works: Meta crops or pads it. */
export function imageNote(width: number, height: number): string | null {
  const ratio = width / height;
  if (Math.abs(ratio - IMAGE.ratio) / IMAGE.ratio <= IMAGE.tolerance) return null;
  return `The image is ${width} × ${height}. Meta recommends 4:5 for the feed (for example 1440 × 1800), so this one may be cropped or shown smaller.`;
}
