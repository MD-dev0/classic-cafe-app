import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/*
 * Manager-uploaded dish photographs.
 *
 * The browser crops and encodes both sizes before it uploads. The server checks
 * the same contract again because a request can be made by hand: RIFF/WEBP, the
 * exact card or large canvas, and the byte ceiling. Filenames are generated here
 * and never come from the request, so a client cannot choose a path.
 *
 * The parser reads only the WebP header. No image library and no new
 * dependency: the dimensions are stated in the first thirty bytes.
 */

export const MENU_PHOTO_DIR = 'menu-photos';
export const PHOTO_MAX_BYTES = 120 * 1024;
export const PHOTO_CARD = Object.freeze({ width: 480, height: 360, label: 'card photograph' });
export const PHOTO_LARGE = Object.freeze({ width: 1024, height: 768, label: 'large photograph' });

const WEBP_HEADER_BYTES = 30;
const SAFE_NAME = /^menu-[1-9]\d*-v\d+-[a-f0-9]{8}(-lg)?\.webp$/;

export function menuPhotoDir(dataDir) {
  return join(dataDir, MENU_PHOTO_DIR);
}

/** Only names this server generates may be read back. No separators, no dots. */
export function isSafeMenuPhotoName(name) {
  return typeof name === 'string' && SAFE_NAME.test(name);
}

function failure(code, message, status = 400) {
  return { error: { code, message, status } };
}

/** The canvas a WebP header claims, or the reason it cannot be read. */
export function webpDimensions(buf) {
  try {
    if (!Buffer.isBuffer(buf)) return { why: 'there were no bytes to read a header from' };
    if (buf.length < WEBP_HEADER_BYTES) {
      return { why: `truncated - ${buf.length} byte(s) cannot hold a WebP header` };
    }
    if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') {
      return { why: 'not a WebP file - it carries no RIFF/WEBP signature' };
    }

    const form = buf.toString('latin1', 12, 16);

    if (form === 'VP8X') {
      const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
      return { width, height };
    }

    if (form === 'VP8 ') {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
        return { why: 'the VP8 frame header has no start code, so the file is malformed' };
      }
      const w = buf.readUInt16LE(26);
      const h = buf.readUInt16LE(28);
      if ((w & 0xc000) !== 0 || (h & 0xc000) !== 0) {
        return { why: 'the VP8 frame header describes a non-key frame, so its size cannot be read' };
      }
      return { width: w & 0x3fff, height: h & 0x3fff };
    }

    if (form === 'VP8L') {
      if (buf[20] !== 0x2f) return { why: 'the VP8L header has no lossless signature byte' };
      const bits = buf.readUInt32LE(21);
      if (((bits >>> 29) & 0x07) !== 0) {
        return { why: 'the VP8L header declares a bitstream version this cannot read' };
      }
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }

    return { why: 'unrecognised WebP chunk - only VP8X, VP8 and VP8L carry a readable canvas' };
  } catch (err) {
    return { why: `the header could not be read (${err?.message ?? 'unknown error'})` };
  }
}

function decodePhoto(value, label, expected) {
  if (typeof value !== 'string' || !value.trim()) {
    return failure('BAD_PHOTO', `${label} is missing`);
  }
  if (value.length > Math.ceil(PHOTO_MAX_BYTES * 4 / 3) + 8) {
    return failure('PHOTO_TOO_LARGE', `${label} is over the ${PHOTO_MAX_BYTES / 1024} KB ceiling`);
  }
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return failure('BAD_PHOTO', `${label} is not valid base64`);
  }

  const buf = Buffer.from(value, 'base64');
  if (!buf.length || buf.length > PHOTO_MAX_BYTES) {
    return failure(
      'PHOTO_TOO_LARGE',
      `${label} is over the ${PHOTO_MAX_BYTES / 1024} KB ceiling`
    );
  }

  const canvas = webpDimensions(buf);
  if (canvas.why) {
    return failure('PHOTO_WRONG_TYPE', `${label}: ${canvas.why}`);
  }
  if (canvas.width !== expected.width || canvas.height !== expected.height) {
    return failure(
      'PHOTO_WRONG_SIZE',
      `${label} is ${canvas.width}x${canvas.height}; it must be exactly ${expected.width}x${expected.height}`
    );
  }
  return { buffer: buf };
}

/**
 * Validate the two base64 payloads the browser sends.
 *
 * Returns { card, large } on success, or { error: { code, message, status } }.
 * Nothing is written here, so a bad large photograph cannot leave the card
 * behind: both are checked before either is saved.
 */
export function validatePhotoPayload(photo) {
  if (!photo || typeof photo !== 'object' || Array.isArray(photo)) {
    return failure('BAD_PHOTO', 'photo must be an object with card and large images');
  }
  const card = decodePhoto(photo.card, 'card photograph', PHOTO_CARD);
  if (card.error) return card;
  const large = decodePhoto(photo.large, 'large photograph', PHOTO_LARGE);
  if (large.error) return large;
  return { card: card.buffer, large: large.buffer };
}

function atomicWrite(path, contents, ops) {
  const directory = dirname(path);
  ops.mkdirSync(directory, { recursive: true });
  const temp = join(
    directory,
    `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  let fd = null;
  try {
    fd = ops.openSync(temp, 'wx');
    ops.writeSync(fd, contents);
    ops.fsyncSync(fd);
    ops.closeSync(fd);
    fd = null;
    ops.renameSync(temp, path);
  } catch (err) {
    if (fd !== null) {
      try { ops.closeSync(fd); } catch { /* report the original failure */ }
    }
    try { ops.unlinkSync(temp); } catch { /* no temp file to remove */ }
    throw err;
  }
}

const DEFAULT_OPS = { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync };

/**
 * Save a checked pair under server-generated versioned names.
 *
 * The version token makes the URL immutable for a year, the same rule the
 * shipped /assets/photos files follow. The large file is the card name with
 * "-lg" before ".webp", so the guest page's existing derivation still works.
 */
export function savePhotoPair({ dataDir, id, card, large, ops = {} }) {
  if (!Buffer.isBuffer(card) || !Buffer.isBuffer(large)) {
    throw new Error('savePhotoPair needs two validated buffers');
  }
  const directory = menuPhotoDir(dataDir);
  const version = `menu-${id}-v${Date.now()}-${randomBytes(4).toString('hex')}`;
  const cardName = `${version}.webp`;
  const largeName = `${version}-lg.webp`;
  const writeOps = { ...DEFAULT_OPS, ...ops };
  atomicWrite(join(directory, cardName), card, writeOps);
  atomicWrite(join(directory, largeName), large, writeOps);
  return {
    imageUrl: `/menu-photo/${cardName}`,
    cardName,
    largeName,
    cardPath: join(directory, cardName),
    largePath: join(directory, largeName)
  };
}
