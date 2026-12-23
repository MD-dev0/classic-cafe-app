/*
 * Browser-side dish photograph crop and encoding for the manager photo editor.
 *
 * Mirrors the server contract in src/menu-photos.js: the browser center-crops
 * to 4:3, draws the exact 480x360 card and 1024x768 large canvases, encodes
 * WebP within the 120 KB ceiling, and sends strict base64. No image library and
 * no dependency: the canvas encoder is the whole pipeline.
 */

export const PHOTO_CARD = Object.freeze({ width: 480, height: 360 });
export const PHOTO_LARGE = Object.freeze({ width: 1024, height: 768 });
export const PHOTO_MAX_BYTES = 120 * 1024;
const QUALITIES = Object.freeze([0.82, 0.74, 0.66, 0.58, 0.5, 0.42, 0.35]);

/** The largest centered 4:3 rectangle inside an oriented source image. */
export function centerCrop43(width, height) {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return null;
  if (width * 3 > height * 4) {
    const cropHeight = height;
    const cropWidth = (height * 4) / 3;
    return { x: (width - cropWidth) / 2, y: 0, width: cropWidth, height: cropHeight };
  }
  if (width * 3 < height * 4) {
    const cropWidth = width;
    const cropHeight = (width * 3) / 4;
    return { x: 0, y: (height - cropHeight) / 2, width: cropWidth, height: cropHeight };
  }
  return { x: 0, y: 0, width, height };
}

/** Draw the crop onto a canvas whose backing size is exactly width x height. */
export function drawPhotoCrop(canvas, image, crop, width, height) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Object.assign(new Error('2d canvas unavailable'), { code: 'CANVAS_UNAVAILABLE' });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
}

/** The canvas a WebP header claims, or null. Matches src/menu-photos.js. */
export function webpDimensions(bytes) {
  if (!bytes || bytes.length < 30) return null;
  const tag = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (tag(0, 4) !== 'RIFF' || tag(8, 12) !== 'WEBP') return null;
  const form = tag(12, 16);

  if (form === 'VP8X') {
    return {
      width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
      height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1
    };
  }
  if (form === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const w = bytes[26] | (bytes[27] << 8);
    const h = bytes[28] | (bytes[29] << 8);
    if ((w & 0xc000) !== 0 || (h & 0xc000) !== 0) return null;
    return { width: w & 0x3fff, height: h & 0x3fff };
  }
  if (form === 'VP8L') {
    if (bytes[20] !== 0x2f) return null;
    const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
    if (((bits >>> 29) & 0x07) !== 0) return null;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Encode one canvas as WebP, lowering quality until the 120 KB ceiling fits. */
export async function encodeCanvasWebp(canvas, expected) {
  if (!canvas || typeof canvas.toBlob !== 'function') {
    throw Object.assign(new Error('canvas toBlob unavailable'), { code: 'PHOTO_WRONG_TYPE' });
  }
  for (const quality of QUALITIES) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (!blob || !blob.size) {
      throw Object.assign(new Error('empty WebP encode'), { code: 'PHOTO_WRONG_TYPE' });
    }
    if (blob.type !== 'image/webp') {
      throw Object.assign(new Error('browser did not encode WebP'), { code: 'PHOTO_WRONG_TYPE' });
    }
    if (blob.size > PHOTO_MAX_BYTES) continue;
    const size = webpDimensions(new Uint8Array(await blob.arrayBuffer()));
    if (!size || size.width !== expected.width || size.height !== expected.height) {
      throw Object.assign(new Error('WebP header size mismatch'), { code: 'PHOTO_WRONG_SIZE' });
    }
    return blob;
  }
  throw Object.assign(new Error('WebP is over the 120 KB ceiling'), { code: 'PHOTO_TOO_LARGE' });
}

/** Strict standard padded base64, no data URL prefix and no line breaks. */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

/** The exact `{ card, large }` base64 strings the PATCH route expects. */
export async function encodePhotoPair({
  image,
  crop,
  createCanvas = () => document.createElement('canvas')
}) {
  const largeCanvas = createCanvas();
  drawPhotoCrop(largeCanvas, image, crop, PHOTO_LARGE.width, PHOTO_LARGE.height);
  const large = await encodeCanvasWebp(largeCanvas, PHOTO_LARGE);

  const cardCanvas = createCanvas();
  drawPhotoCrop(cardCanvas, image, crop, PHOTO_CARD.width, PHOTO_CARD.height);
  const card = await encodeCanvasWebp(cardCanvas, PHOTO_CARD);

  return {
    card: await blobToBase64(card),
    large: await blobToBase64(large)
  };
}
