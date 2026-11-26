/*
 * Verifies src/qr.js two independent ways.
 *
 * 1. CROSS-CHECK against the `qrcode` package (a devDependency the running app
 *    never imports). The two encoders may pick different mask patterns - the
 *    spec allows any of the eight - so the mask is pinned to the reference's
 *    choice and then every module is compared. If the bitstream, the
 *    Reed-Solomon correction, the block interleaving, the zigzag placement, the
 *    finder/timing/alignment patterns, the format bits and the version bits are
 *    all right, the two grids must match exactly.
 *
 *    One deliberate difference: this encoder is byte-mode only. When the
 *    reference packs a payload into Alphanumeric or Numeric segments it gets a
 *    shorter symbol and the two are no longer comparable module-for-module. Both
 *    decode to the same text - the reference is simply more compact. Those cases
 *    are reported and left to check 2.
 *
 * 2. ROUND-TRIP with an independent reader: pull the bits back out of the
 *    finished matrix, undo the mask, de-interleave the blocks, confirm every
 *    Reed-Solomon syndrome is zero, then parse the payload. This needs no
 *    third-party code, so it keeps working if the dev dependency is absent.
 *
 *   npm install && node scripts/verify-qr.js
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeQR, layout, codewordsOf } from '../src/qr.js';
import { cardTarget } from '../public/assets/js/qr-links.js';
import { DATA_DIR } from '../src/config.js';

let QRCode = null;
try {
  const mod = await import('qrcode');
  QRCode = mod.default ?? mod;
} catch {
  console.log('No `qrcode` dev dependency - running the round-trip check only.');
  console.log('Run `npm install` to enable the cross-check as well.\n');
}

/* ---------------------------------------------------- GF(256), built here */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Evaluate a codeword at alpha^i. Must be zero for every syndrome i. */
function syndrome(codeword, i) {
  let acc = 0;
  for (const c of codeword) acc = mul(acc, EXP[i]) ^ c;
  return acc;
}

/* ------------------------------------------- independent reader: the bits */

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

/** Read the data modules back out in zigzag order, undoing the mask. */
function dataBits(sym, maskId) {
  const { modules, reserved, size } = sym;
  const fn = MASKS[maskId];
  const bits = [];
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (reserved[row][col]) continue;
        bits.push(modules[row][col] ^ (fn(row, col) ? 1 : 0));
      }
    }
  }
  return bits;
}

/**
 * A reader's view of the symbol: the interleaved codeword stream, split into the
 * per-block data and error-correction runs the spec defines.
 */
function readBlocks(sym, maskId) {
  const { ecLen, blocks, total, remainderBits } = layout(sym.version, sym.level);
  const bits = dataBits(sym, maskId);
  if (bits.length < total * 8) throw new Error(`only ${bits.length} data bits, need ${total * 8}`);

  const stream = [];
  for (let i = 0; i < total * 8; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    stream.push(b);
  }

  const data = blocks.map(() => []);
  const ec = blocks.map(() => []);
  let p = 0;
  for (let i = 0; i < Math.max(...blocks); i++) {
    for (let b = 0; b < blocks.length; b++) if (i < blocks[b]) data[b].push(stream[p++]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (let b = 0; b < blocks.length; b++) ec[b].push(stream[p++]);
  }
  if (p !== total) throw new Error(`consumed ${p} codewords, expected ${total}`);
  return { stream, data, ec, remainderBits, spareBits: bits.length - total * 8 };
}

/** Every syndrome zero means the block really is a valid RS codeword. */
function checkSyndromes(data, ec, ecLen) {
  for (let b = 0; b < data.length; b++) {
    const full = data[b].concat(ec[b]);
    for (let i = 0; i < ecLen; i++) {
      if (syndrome(full, i) !== 0) return { block: b, syndrome: i };
    }
  }
  return null;
}

/** Parse the payload out of the de-interleaved data codewords. */
function parsePayload(dataBlocks, version) {
  const bits = [];
  for (const byte of dataBlocks.flat()) {
    for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  }
  let p = 0;
  const read = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | bits[p++];
    return v;
  };
  const mode = read(4);
  if (mode !== 0b0100) throw new Error(`expected byte mode (0100), read ${mode.toString(2).padStart(4, '0')}`);
  const count = read(version < 10 ? 8 : 16);
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = read(8);
  return new TextDecoder().decode(bytes);
}

/**
 * Read a finished symbol back to its text, without knowing which of the eight
 * masks the encoder chose. A wrong mask leaves non-zero Reed-Solomon syndromes,
 * so only the real one gets as far as the payload parser.
 *
 * This is the check that proves a printed card carries the exact URL expected,
 * not merely that encoding the same text twice agrees with itself.
 */
function decodeSymbol(sym) {
  const { ecLen } = layout(sym.version, sym.level);
  for (let m = 0; m < 8; m++) {
    let block;
    try {
      block = readBlocks(sym, m);
    } catch {
      continue;
    }
    if (checkSyndromes(block.data, block.ec, ecLen)) continue;
    try {
      return parsePayload(block.data, sym.version);
    } catch {
      continue;
    }
  }
  return null;
}

/* ------------------------------------------------------------- fixtures */

/*
 * Every card the venue will actually print, read out of data/config.json.
 *
 * The expected string is built here, independently of the sheet, as exactly
 * BASE/?t=ID (or BASE/?room=ID). That is the published public site's own form,
 * so the card works with no staff server involved. The shared builder is
 * checked against this string before the symbol is decoded: a bug in one must
 * not be able to agree with a bug in the other.
 *
 * The fixture set is generated rather than typed: a venue that renames T7 or
 * adds a table gets it verified on the next `npm test` instead of silently
 * shipping a card that scans to nothing. A hand-written list here would drift
 * from the data the day the venue changed its floor plan, and would keep
 * passing.
 */
const config = JSON.parse(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'));
/*
 * The file's own value, read straight off disk. QR_BASE_URL deliberately does
 * not apply here: the point of this check is that the committed data holds a real
 * public address, and an environment variable would let a green run on one
 * machine stand in for a file that is wrong for every other. The variable
 * overrides what the *server* prints; it does not get a vote on the data.
 */
const baseUrl = String(config.qr?.baseUrl ?? '').trim();
const cardOrigin = baseUrl.replace(/\/+$/, '');
const tables = config.locations?.tables ?? [];
const rooms = config.locations?.rooms ?? [];

const cardCases = [
  ...tables.map((t) => ({
    id: t.id,
    label: t.label ?? t.id,
    kind: 'table',
    expected: `${cardOrigin}/?t=${encodeURIComponent(t.id)}`
  })),
  ...rooms.map((r) => ({
    id: r.id,
    label: r.label ?? r.id,
    kind: 'room',
    expected: `${cardOrigin}/?room=${encodeURIComponent(r.id)}`
  }))
];

/*
 * The forms the old sheet printed. They are kept in the round-trip set so the
 * server's /t/ and /room/ redirects stay covered as well, even though no new
 * card carries them.
 */
const legacyLocationCases = [
  ...tables.map((t) => `${baseUrl}/t/${t.id}`),
  ...rooms.map((r) => `${baseUrl}/room/${r.id}`)
];

/* Shapes and payloads the encoder has to survive, not tied to this venue. */
const CASES = [
  ...cardCases.map((card) => card.expected),
  ...legacyLocationCases,
  `${baseUrl}/t/${tables[0]?.id ?? 'T1'}?lang=am`,
  'http://192.168.1.44:3000/t/T3',
  'http://localhost:3000/t/T2',
  'https://gara.hotel/t/T5?from=qr',
  'A',
  '12345678',
  'Dire Dawa / ድሬዳዋ / Dire Dawaa',
  'ጋራ ቤት — Table 7, 2 guests. Br 1,240.00',
  'Gara House, Station Road, Dire Dawa. Table 7, 2 guests. Br 1,240. Paid at the table.',
  'x'.repeat(120),
  'y'.repeat(190),
  'mango juice + kitfo + buna for table 3, no chilli please, እንደምን ስለጠውቅኝ አመሰግናለሁ'
];

/*
 * The one thing that must never pass silently: a printed card whose URL points
 * at the machine that generated it. The sheet is made on a laptop and scanned by
 * guests' phones on the floor, so `localhost` in a card is a dead card. Checked
 * here, against the data, before 20 symbols are encoded around it.
 */
const baseProblem = (() => {
  if (!baseUrl) return 'qr.baseUrl is empty';
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return `qr.baseUrl is not a URL (${baseUrl})`;
  }
  if (!/^https?:$/.test(url.protocol)) return `qr.baseUrl must be http or https (${baseUrl})`;
  // Brackets kept on an IPv6 hostname, so "[::1]" is matched as written. The same
  // set is refused by scripts/lint-data.js and by the sheet itself.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host === '::1' || /^127\./.test(host) || /^10\./.test(host) ||
    /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  return local ? `qr.baseUrl is a local address (${baseUrl})` : null;
})();

if (baseProblem) {
  console.log(`\n  FAIL  ${baseProblem}`);
  console.log('  Codes generated from it would only open on the machine that made them.');
  console.log('  Set qr.baseUrl in data/config.json to the address your guests will reach.\n');
  process.exit(1);
}

console.log(
  `\n  Verifying ${cardCases.length} printed code(s) from config.json ` +
    `(${tables.length} tables, ${rooms.length} rooms) against ${baseUrl}`
);

let failed = 0;
let crossChecked = 0;
let roundTripped = 0;
let skipped = 0;

/*
 * Decode the finished symbol each card actually prints and compare it to the
 * exact public URL. The shared builder must agree with the independently built
 * expected string before the symbol is trusted.
 */
let cardOk = 0;
const cardFailures = [];
for (const card of cardCases) {
  const built = cardTarget(baseUrl, { id: card.id, kind: card.kind });
  if (built !== card.expected) {
    cardFailures.push(`${card.id}: builder made ${built}, expected ${card.expected}`);
    continue;
  }

  const symbol = encodeQR(card.expected, { level: 'Q' });
  const decoded = decodeSymbol(symbol);
  if (decoded !== card.expected) {
    cardFailures.push(`${card.id}: decoded ${JSON.stringify(decoded)}, expected ${card.expected}`);
    continue;
  }

  cardOk++;
  console.log(`  card  ${card.id}  ok`);
}

if (cardFailures.length) {
  failed += cardFailures.length;
  for (const problem of cardFailures) console.log(`  FAIL  ${problem}`);
} else {
  console.log(`\n  ${cardOk} card(s) decoded back to the exact printed URL.`);
}

for (const level of ['L', 'M', 'Q', 'H']) {
  for (const text of CASES) {
    const label = `${level}  ${text.length > 44 ? `${text.slice(0, 41)}...` : text}`;

    let mine;
    try {
      mine = encodeQR(text, { level });
    } catch (err) {
      console.log(`  skip  ${label}  (${err.message})`);
      skipped++;
      continue;
    }

    /* -- check 2: round-trip, for every mask, plus a real ECC validation -- */
    let ok = false;
    let firstError = null;
    for (let m = 0; m < 8; m++) {
      const pinned = encodeQR(text, { level, forceMask: m });
      const { ecLen } = layout(pinned.version, level);
      let r;
      try {
        r = readBlocks(pinned, m);
      } catch (err) {
        firstError ??= err;
        continue;
      }

      // the interleaved stream must be exactly what the encoder intended
      const want = codewordsOf(text, { level }).codewords;
      if (r.stream.length !== want.length || r.stream.some((b, i) => b !== want[i])) {
        firstError ??= new Error(`codeword stream differs from the encoder's own output`);
        continue;
      }

      const bad = checkSyndromes(r.data, r.ec, ecLen);
      if (bad) {
        firstError ??= new Error(`non-zero syndrome ${bad.syndrome} in block ${bad.block}`);
        continue;
      }

      let got;
      try {
        got = parsePayload(r.data, pinned.version);
      } catch (err) {
        firstError ??= err;
        continue;
      }
      if (got !== text) {
        firstError ??= new Error(`payload came back as ${JSON.stringify(got.slice(0, 40))}`);
        continue;
      }
      ok = true;
      break;
    }
    if (!ok) {
      failed++;
      console.log(`  FAIL  ${label}  round-trip: ${firstError?.message ?? 'no mask decoded'}`);
      continue;
    }
    roundTripped++;

    /* -- check 1: compare against the reference, mask pinned -- */
    if (!QRCode) continue;
    const ref = QRCode.create(text, { errorCorrectionLevel: level });
    const modes = [...new Set(ref.segments.map((s) => s.mode.id))];
    if (modes.length > 1 || modes[0] !== 'Byte') {
      console.log(`  n/c   ${label}  reference packed it as [${modes.join('+')}] - not comparable (round-trip passed)`);
      skipped++;
      continue;
    }
    if (ref.version > 10) {
      console.log(`  skip  ${label}  reference needs version ${ref.version}, ours caps at 10`);
      skipped++;
      continue;
    }

    const pinned = encodeQR(text, { level, forceMask: ref.maskPattern });
    const size = ref.modules.size;
    let diff = null;
    if (pinned.version !== ref.version) diff = `version ${pinned.version} != ${ref.version}`;
    else if (pinned.size !== size) diff = `size ${pinned.size} != ${size}`;
    else {
      outer: for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (pinned.modules[r][c] !== ref.modules.data[r * size + c]) {
            diff = `module (row ${r}, col ${c}): ${pinned.modules[r][c]} != ${ref.modules.data[r * size + c]}`;
            break outer;
          }
        }
      }
    }
    if (diff) {
      failed++;
      console.log(`  FAIL  ${label}  ${diff}`);
      continue;
    }
    crossChecked++;
    console.log(`  ok    ${label}  v${pinned.version} ${size}x${size} mask ${ref.maskPattern}`);
  }
}

console.log(
  `\n  ${roundTripped} symbols round-tripped with zero RS syndromes, ` +
    `${crossChecked} matched the reference module-for-module, ${skipped} skipped, ${failed} failed.`
);
process.exit(failed === 0 ? 0 : 1);
