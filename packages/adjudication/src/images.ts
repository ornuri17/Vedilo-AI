// Evidence images for the review page. PNG and JPEG only, re-encoded at the container level: every
// chunk or segment that doesn't draw the image (text, EXIF, XMP, ICC profiles, comments, times) is
// dropped, so no camera, author, software or file name reaches the reviewer. The pixels are kept as
// they are; screenshots are not blurred (milestone 6). No dependency: both containers are walked here.

/** An image that isn't a PNG or JPEG, or is damaged. The message says which and why. */
export class ImageError extends Error {
  override name = "ImageError";
}

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
/** The PNG chunks that draw the image: header, palette, transparency, data, end. */
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The PNG with only the chunks in PNG_KEEP, each copied as it was (with its CRC). */
export function stripPng(bytes: Uint8Array, label = "the image"): Uint8Array {
  if (!startsWith(bytes, PNG_SIGNATURE)) throw new ImageError(`${label} is not a PNG`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  let at = PNG_SIGNATURE.length;
  let first = true;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) throw new ImageError(`${label} is a damaged PNG: a chunk header is cut off`);
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const end = at + 12 + length;
    if (end > bytes.length) throw new ImageError(`${label} is a damaged PNG: chunk ${type} runs past the end of the file`);
    if (first && type !== "IHDR") throw new ImageError(`${label} is a damaged PNG: it doesn't start with IHDR`);
    first = false;
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") {
      const stripped = concat(parts);
      if (!parts.some((part) => String.fromCharCode(...part.subarray(4, 8)) === "IDAT")) throw new ImageError(`${label} is a damaged PNG: it has no image data`);
      return stripped;
    }
  }
  throw new ImageError(`${label} is a damaged PNG: it has no IEND chunk`);
}

const JPEG_SOI = Uint8Array.of(0xff, 0xd8);
const EOI = 0xd9;
const SOS = 0xda;

/**
 * JPEG markers that draw the image: frame headers (SOF0 to SOF15 except C4, C8 and CC), Huffman and
 * arithmetic tables (C4, CC), quantisation tables (DB), restart interval (DD) and line count (DC).
 * Dropped: APP0 to APP15 (JFIF, EXIF, XMP, ICC, Adobe) and COM. Anything else is refused.
 */
function jpegKeeps(marker: number): boolean | null {
  if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) return true;
  if (marker === 0xdb || marker === 0xdd || marker === 0xdc) return true;
  if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) return false;
  return null;
}

/** The JPEG with only the segments that draw it, and each scan's entropy-coded data. */
export function stripJpeg(bytes: Uint8Array, label = "the image"): Uint8Array {
  if (!startsWith(bytes, JPEG_SOI)) throw new ImageError(`${label} is not a JPEG`);
  const parts: Uint8Array[] = [JPEG_SOI];
  let at = 2;
  let frames = 0;
  let scans = 0;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new ImageError(`${label} is a damaged JPEG: expected a marker at byte ${at}`);
    while (bytes[at] === 0xff && bytes[at + 1] === 0xff) at++; // fill bytes
    const marker = bytes[at + 1];
    if (marker === undefined) break;
    if (marker === EOI) {
      if (frames === 0 || scans === 0) throw new ImageError(`${label} is a damaged JPEG: it has no frame or no scan`);
      parts.push(Uint8Array.of(0xff, EOI));
      return concat(parts);
    }
    if (at + 4 > bytes.length) throw new ImageError(`${label} is a damaged JPEG: a segment header is cut off`);
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) throw new ImageError(`${label} is a damaged JPEG: a segment runs past the end of the file`);
    if (marker === SOS) {
      scans++;
      // The scan's entropy-coded data runs to the next marker that isn't a stuffed 0xFF00 or a restart (D0 to D7).
      let scanEnd = end;
      while (scanEnd < bytes.length) {
        if (bytes[scanEnd] === 0xff) {
          const next = bytes[scanEnd + 1];
          if (next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) {
            scanEnd += 2;
            continue;
          }
          if (next === 0xff) {
            scanEnd++;
            continue;
          }
          break;
        }
        scanEnd++;
      }
      parts.push(bytes.subarray(at, scanEnd));
      at = scanEnd;
      continue;
    }
    const keep = jpegKeeps(marker);
    if (keep === null) throw new ImageError(`${label} uses a JPEG marker this tool doesn't read (0xFF${marker.toString(16).toUpperCase().padStart(2, "0")})`);
    if (keep) {
      parts.push(bytes.subarray(at, end));
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) frames++;
    }
    at = end;
  }
  throw new ImageError(`${label} is a damaged JPEG: it has no end marker`);
}

export type ImageType = "png" | "jpeg";

/** The type from the file's first bytes, never its name. null: neither PNG nor JPEG. */
export function imageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "png";
  if (startsWith(bytes, Uint8Array.of(0xff, 0xd8, 0xff))) return "jpeg";
  return null;
}

/**
 * The image with its metadata removed, as a data URL. `label` names it in the error (a file the
 * operator chose, never shown on the page). Throws ImageError for anything but a PNG or JPEG.
 */
export function imageDataUrl(bytes: Uint8Array, label = "the image"): string {
  const type = imageType(bytes);
  if (type === null) throw new ImageError(`${label} is not a PNG or JPEG image. Only PNG and JPEG can be used as evidence; convert it first.`);
  const stripped = type === "png" ? stripPng(bytes, label) : stripJpeg(bytes, label);
  return `data:image/${type};base64,${Buffer.from(stripped).toString("base64")}`;
}
