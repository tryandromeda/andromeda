// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type DatabaseSync, saveImage } from "./db.ts";

/** Max decoded size. A resized 256px WebP is usually 10 to 40 KB. */
export const MAX_IMAGE_BYTES = 300 * 1024;

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** True if `bytes` begins with `prefix`. */
function startsWith(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

/** Whether the bytes' magic number matches the claimed type. */
function matchesType(bytes: Uint8Array, mime: string): boolean {
  switch (mime) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(bytes, [0x47, 0x49, 0x46, 0x38]); // "GIF8"
    case "image/webp":
      // "RIFF" ???? "WEBP"
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
        startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
    default:
      return false;
  }
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  // atob output is Latin-1, so indexing is safe from the Nova non-BMP panic.
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type StoreImageResult = { ok: true; id: string } | { ok: false; error: string };

/** Validates a `data:image/...;base64,...` URL and stores the image under its content hash. */
export async function storeImageDataUrl(
  db: DatabaseSync,
  dataUrl: unknown,
  uploaderId: number,
): Promise<StoreImageResult> {
  if (typeof dataUrl !== "string") return { ok: false, error: "Image must be a data URL" };
  // Cheap length bound before any regex: base64 is 4 chars per 3 bytes, plus the prefix.
  if (dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) {
    return { ok: false, error: `Images must be under ${MAX_IMAGE_BYTES / 1024} KB` };
  }
  // Validate as ASCII before slicing. Nova panics slicing strings with non-BMP chars.
  if (!/^data:image\/[a-z]+;base64,[A-Za-z0-9+\/]*={0,2}$/.test(dataUrl)) {
    return { ok: false, error: "Image must be a base64 data URL" };
  }
  const marker = dataUrl.indexOf(";base64,");
  const mime = dataUrl.slice(5, marker);
  if (!ALLOWED_TYPES.includes(mime)) {
    return { ok: false, error: "Images must be PNG, JPEG, WebP or GIF" };
  }
  const base64 = dataUrl.slice(marker + ";base64,".length);

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(base64);
  } catch {
    return { ok: false, error: "Image data is not valid base64" };
  }
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: `Images must be under ${MAX_IMAGE_BYTES / 1024} KB` };
  }
  if (!matchesType(bytes, mime)) {
    return { ok: false, error: "That file isn't the image type it claims to be" };
  }

  const id = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  saveImage(db, { id, mime, data: base64, byteSize: bytes.length, uploaderId });
  return { ok: true, id };
}
