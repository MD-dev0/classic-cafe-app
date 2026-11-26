/*
 * A small, dependency-free QR Code encoder.
 *
 * Byte mode, versions 1-10, all four error-correction levels. That is far more
 * than this app needs: every code it prints points at something like
 * https://order.example.com/t/T7, which is under 40 characters.
 *
 * Why hand-rolled rather than npm `qrcode`: the point of this project is that a
 * venue can clone it and run `node server.js` with nothing to install. Node's
 * built-in modules cover the server and the database, so the QR code should not
 * be the reason npm shows up.
 *
 * scripts/verify-qr.js checks this implementation module-for-module against the
 * `qrcode` package (a devDependency) so the encoder is proven, not just hopeful.
 */

/* ---------------------------------------------------------------- GF(256) */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d; // primitive polynomial
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Generator polynomial of degree n, highest power first. */
function rsGenerator(n) {
  let poly = [1];
  for (let d = 0; d < n; d++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let i = 0; i < poly.length; i++) {
      next[i] ^= poly[i];
      next[i + 1] ^= gfMul(poly[i], EXP[d]);
    }
    poly = next;
  }
  return poly;
}

/** Reed-Solomon remainder for one block. */
function rsEncode(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Array(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

/* ------------------------------------------------------------- QR tables */

// total codewords (data + ec) per version, versions 1-10.
const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

// [ecCodewordsPerBlock, [ [blocks, dataCodewordsEach], ... ] ] per version 1-10.
const EC_TABLE = {
  1: { L: [7, [[1, 19]]], M: [10, [[1, 16]]], Q: [13, [[1, 13]]], H: [17, [[1, 9]]] },
  2: { L: [10, [[1, 34]]], M: [16, [[1, 28]]], Q: [22, [[1, 22]]], H: [28, [[1, 16]]] },
  3: { L: [15, [[1, 55]]], M: [26, [[1, 44]]], Q: [18, [[2, 17]]], H: [22, [[2, 13]]] },
  4: { L: [20, [[1, 80]]], M: [18, [[2, 32]]], Q: [26, [[2, 24]]], H: [16, [[4, 9]]] },
  5: { L: [26, [[1, 108]]], M: [24, [[2, 43]]], Q: [18, [[2, 15], [2, 16]]], H: [22, [[2, 11], [2, 12]]] },
  6: { L: [18, [[2, 68]]], M: [16, [[4, 27]]], Q: [24, [[4, 19]]], H: [28, [[4, 15]]] },
  7: { L: [20, [[2, 78]]], M: [18, [[4, 31]]], Q: [18, [[2, 14], [4, 15]]], H: [26, [[4, 13], [1, 14]]] },
  8: { L: [24, [[2, 97]]], M: [22, [[2, 38], [2, 39]]], Q: [22, [[4, 18], [2, 19]]], H: [26, [[4, 14], [2, 15]]] },
  9: { L: [30, [[2, 116]]], M: [22, [[3, 36], [2, 37]]], Q: [20, [[4, 16], [4, 17]]], H: [24, [[4, 12], [4, 13]]] },
  10: { L: [18, [[2, 68], [2, 69]]], M: [26, [[4, 43], [1, 44]]], Q: [24, [[6, 19], [2, 20]]], H: [28, [[6, 15], [2, 16]]] }
};

const ALIGNMENT = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};

// extra unused bits appended after the interleaved codeword stream.
const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };

const ECC_BITS = { L: 0b01, M: 0b00, Q: 0b11, H: 0b10 };

function dataCapacity(version, level) {
  const [, groups] = EC_TABLE[version][level];
  return groups.reduce((n, [blocks, each]) => n + blocks * each, 0);
}

/**
 * Block layout for a version and error-correction level: how the final codeword
 * stream is chopped up. Exported because a decoder has to know this too - the
 * data codewords are interleaved across blocks, so reading the stream as one
 * contiguous run only works when there is a single block.
 */
export function layout(version, level) {
  const [ecLen, groups] = EC_TABLE[version][level];
  return {
    ecLen,
    // data codewords in each block, in the order the spec defines
    blocks: groups.flatMap(([count, each]) => Array.from({ length: count }, () => each)),
    total: TOTAL_CODEWORDS[version],
    remainderBits: REMAINDER_BITS[version]
  };
}

/**
 * Undo the block interleaving, returning the data codewords in stream order.
 * The error-correction codewords are consumed and discarded.
 */
export function deinterleave(codewords, version, level) {
  const { ecLen, blocks } = layout(version, level);
  const out = blocks.map(() => []);
  let p = 0;
  for (let i = 0; i < Math.max(...blocks); i++) {
    for (let b = 0; b < blocks.length; b++) {
      if (i < blocks[b]) out[b].push(codewords[p++]);
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (let b = 0; b < blocks.length; b++) p++; // skip the ECC codewords
  }
  return out.flat();
}

/* ------------------------------------------------------------ bit buffer */

class Bits {
  constructor() {
    this.bits = [];
  }
  push(value, length) {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
  get length() {
    return this.bits.length;
  }
  toBytes() {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((b, i) => {
      if (b) out[i >> 3] |= 0x80 >> (i & 7);
    });
    return out;
  }
}

/* --------------------------------------------------------- final message */

function chooseVersion(byteLength, level) {
  for (let v = 1; v <= 10; v++) {
    const countBits = v < 10 ? 8 : 16;
    const needed = 4 + countBits + byteLength * 8;
    if (needed <= dataCapacity(v, level) * 8) return v;
  }
  throw new Error(`QR payload too long: ${byteLength} bytes does not fit a version 10 code at level ${level}`);
}

function buildCodewords(bytes, version, level) {
  const countBits = version < 10 ? 8 : 16;
  const capacity = dataCapacity(version, level);

  const bb = new Bits();
  bb.push(0b0100, 4); // byte mode
  bb.push(bytes.length, countBits);
  for (const b of bytes) bb.push(b, 8);

  const limit = capacity * 8;
  for (let i = 0; i < 4 && bb.length < limit; i++) bb.push(0, 1); // terminator
  while (bb.length % 8 !== 0) bb.push(0, 1);

  const data = Array.from(bb.toBytes());
  const padBytes = [0xec, 0x11];
  for (let i = 0; data.length < capacity; i++) data.push(padBytes[i % 2]);

  // Split into blocks, RS-encode each, then interleave.
  const { ecLen, blocks: sizes } = layout(version, level);
  const blocks = [];
  let cursor = 0;
  for (const each of sizes) {
    const chunk = data.slice(cursor, cursor + each);
    cursor += each;
    blocks.push({ data: chunk, ec: rsEncode(chunk, ecLen) });
  }

  const out = [];
  const maxData = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxData; i++) {
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const b of blocks) out.push(b.ec[i]);
  }
  return out;
}

/* -------------------------------------------------------------- matrix */

function makeMatrix(version) {
  const size = version * 4 + 17;
  const mod = Array.from({ length: size }, () => new Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFn = (r, c, v) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mod[r][c] = v;
    reserved[r][c] = true;
  };

  // Finder patterns plus their separators.
  const finder = (row, col) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(row + r, col + c, dark ? 1 : 0);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0 ? 1 : 0);
    setFn(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Alignment patterns, skipping the three that would sit on a finder.
  const centres = ALIGNMENT[version];
  for (const r of centres) {
    for (const c of centres) {
      const nearFinder =
        (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
      if (nearFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const edge = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r + dr, c + dc, edge === 1 ? 0 : 1);
        }
      }
    }
  }

  // Dark module, always set.
  setFn(size - 8, 8, 1);

  // Version information, 18 modules, only present from version 7 up. These must
  // be reserved like every other function pattern - otherwise the data walk
  // writes payload bits into them and writeVersion then overwrites that payload.
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const r = Math.floor(i / 3);
      const c = i % 3;
      setFn(size - 11 + c, r, 0); // bottom-left block
      setFn(r, size - 11 + c, 0); // top-right block
    }
  }

  // Reserve the format-information strips (values written later).
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) { mod[8][i] = 0; reserved[8][i] = true; }
    if (!reserved[i][8]) { mod[i][8] = 0; reserved[i][8] = true; }
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][size - 1 - i]) { mod[8][size - 1 - i] = 0; reserved[8][size - 1 - i] = true; }
    if (!reserved[size - 1 - i][8]) { mod[size - 1 - i][8] = 0; reserved[size - 1 - i][8] = true; }
  }

  return { mod, reserved, size };
}

function placeData(matrix, codewords) {
  const { mod, reserved, size } = matrix;
  let bitIndex = 0;
  const total = codewords.length * 8;

  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5; // skip the vertical timing column
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (reserved[row][col]) continue;
        let bit = 0;
        if (bitIndex < total) {
          bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        mod[row][col] = bit;
      }
    }
  }
}

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0
];

function applyMask(matrix, maskId) {
  const { mod, reserved, size } = matrix;
  const out = mod.map((row) => row.slice());
  const fn = MASKS[maskId];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && fn(r, c)) out[r][c] ^= 1;
    }
  }
  return out;
}

/** ISO 18004 penalty score. Lower is better; only used to pick a mask. */
function penalty(grid) {
  const size = grid.length;
  let score = 0;

  const runScore = (line) => {
    let s = 0;
    let run = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) {
        run++;
      } else {
        if (run >= 5) s += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) s += 3 + (run - 5);
    return s;
  };

  for (let r = 0; r < size; r++) score += runScore(grid[r]);
  for (let c = 0; c < size; c++) score += runScore(grid.map((row) => row[c]));

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }

  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (line, i, pat) => {
    for (let k = 0; k < 11; k++) if (line[i + k] !== pat[k]) return false;
    return true;
  };
  for (let r = 0; r < size; r++) {
    for (let i = 0; i + 11 <= size; i++) {
      if (matches(grid[r], i, A) || matches(grid[r], i, B)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    const col = grid.map((row) => row[c]);
    for (let i = 0; i + 11 <= size; i++) {
      if (matches(col, i, A) || matches(col, i, B)) score += 40;
    }
  }

  let dark = 0;
  for (const row of grid) for (const v of row) dark += v;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;

  return score;
}

function bch15(value) {
  let v = value << 10;
  for (let i = 4; i >= 0; i--) {
    if ((v >> (i + 10)) & 1) v ^= 0b10100110111 << i;
  }
  return ((value << 10) | v) ^ 0b101010000010010;
}

function bch18(value) {
  let v = value << 12;
  for (let i = 5; i >= 0; i--) {
    if ((v >> (i + 12)) & 1) v ^= 0b1111100100101 << i;
  }
  return (value << 12) | v;
}

function writeFormat(grid, level, maskId) {
  const size = grid.length;
  const bits = bch15((ECC_BITS[level] << 3) | maskId);
  for (let i = 0; i < 15; i++) {
    const bit = (bits >> i) & 1;
    // Copy 1, around the top-left finder.
    if (i < 6) grid[i][8] = bit;
    else if (i === 6) grid[7][8] = bit;
    else if (i === 7) grid[8][8] = bit;
    else if (i === 8) grid[8][7] = bit;
    else grid[8][14 - i] = bit;
    // Copy 2, split between the other two finders.
    if (i < 8) grid[8][size - 1 - i] = bit;
    else grid[size - 15 + i][8] = bit;
  }
  grid[size - 8][8] = 1; // dark module
}

function writeVersion(grid, version) {
  if (version < 7) return;
  const size = grid.length;
  const bits = bch18(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    const r = Math.floor(i / 3);
    const c = i % 3;
    grid[size - 11 + c][r] = bit; // bottom-left
    grid[r][size - 11 + c] = bit; // top-right
  }
}

/**
 * Encode text as a QR matrix.
 *
 * `forceMask` exists for scripts/verify-qr.js. The spec lets an encoder pick any
 * of the eight masks, so comparing against a reference implementation means
 * pinning the mask first and then checking that every module agrees.
 *
 * @returns {{ size:number, modules:number[][], version:number, level:string }}
 */
export function encodeQR(text, { level = 'M', minVersion = 1, forceMask = null } = {}) {
  if (!['L', 'M', 'Q', 'H'].includes(level)) throw new Error(`unknown level ${level}`);
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  let version = chooseVersion(bytes.length, level);
  if (version < minVersion) {
    version = minVersion;
    if (bytes.length * 8 + 4 + 8 > dataCapacity(version, level) * 8) {
      throw new Error(`payload does not fit version ${version} at level ${level}`);
    }
  }

  const codewords = buildCodewords(bytes, version, level);
  const matrix = makeMatrix(version);
  placeData(matrix, codewords);

  let best = null;
  for (let maskId = 0; maskId < 8; maskId++) {
    if (forceMask !== null && maskId !== forceMask) continue;
    const grid = applyMask(matrix, maskId);
    writeFormat(grid, level, maskId);
    writeVersion(grid, version);
    const score = penalty(grid);
    if (!best || score < best.score) best = { score, grid };
  }

  return { size: matrix.size, modules: best.grid, reserved: matrix.reserved, version, level };
}

/** The interleaved data + error-correction codeword stream. Used by the tests. */
export function codewordsOf(text, { level = 'M' } = {}) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  const version = chooseVersion(bytes.length, level);
  return { version, codewords: buildCodewords(bytes, version, level) };
}

/**
 * Render a QR code as an SVG string. `scale` is pixels per module, and the
 * quiet zone is always at least four modules, as the spec requires: a caller
 * cannot shrink it to zero and produce a card that some phones refuse.
 */
export function qrToSVG(text, { level = 'M', scale = 8, margin = 4, dark = '#0B0B0B', light = '#FFFFFF', title = '' } = {}) {
  const { size, modules } = encodeQR(text, { level });
  const quiet = Math.max(4, Math.trunc(margin) || 4);
  const dim = (size + quiet * 2) * scale;
  const parts = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        parts.push(`M${(c + quiet) * scale} ${(r + quiet) * scale}h${scale}v${scale}h-${scale}z`);
      }
    }
  }
  const label = title ? `<title>${title.replace(/[<>&]/g, '')}</title>` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="QR code">${label}` +
    `<rect width="${dim}" height="${dim}" fill="${light}"/>` +
    `<path fill="${dark}" d="${parts.join('')}"/></svg>`
  );
}
