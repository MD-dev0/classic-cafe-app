/*
 * Lints data/ for the mistakes that are invisible in code review but very
 * visible to a guest holding a phone: a repeated word in one of the four
 * languages, a translation that is missing, an empty string, or a middle dot
 * slipped into interface copy.
 *
 *   node scripts/lint-data.js
 *
 * Exits non-zero if anything is wrong, so it can sit in a pre-pitch check.
 */
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, PUBLIC_DIR, ROOT, dataFile } from '../src/config.js';

/*
 * --pack lints a demo venue pack, with DATA_DIR pointed at demo/<venue>/.
 *
 * A pack deliberately carries no dish photographs, while the application's own
 * public/assets/photos/ still holds the shipped menu's files. The unreferenced-
 * photo sweep would therefore report every one of those files and bury the real
 * findings. --pack turns that one sweep off. Every other check runs exactly as
 * it does for data/, and a run with no flag is unchanged.
 */
const pack = process.argv.slice(2).includes('--pack');

const config = JSON.parse(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'));
const menu = JSON.parse(readFileSync(dataFile('menu.json'), 'utf8'));
const langs = (config.copy?.languages ?? []).map((l) => l.code);
const nameLangs = config.copy?.itemNameLanguages ?? langs;
const descLangs = config.copy?.itemDescriptionLanguages ?? langs;
const problems = [];

/*
 * Words that genuinely repeat, and must be allowed to. "Tim tim" is the real
 * name of the Ethiopian avocado salad, not a typo, and a linter that cannot be
 * told about that is a linter people learn to ignore.
 */
const ALLOWED_REPEATS = new Set(['item 202 name.en:Tim tim']);

const check = (text, where) => {
  if (typeof text !== 'string') return;
  /*
   * A phone number repeats digits by design - "+251 000 000 000" is three pairs
   * of the same three characters - so the repeated-word check does not apply to
   * it. That is a structural fact about the field, not a one-off excuse, so it
   * is handled here rather than in the allow-list below.
   */
  if (!where.endsWith('brand.phone') && /\b(\w+)\s+\1\b/iu.test(text) && !ALLOWED_REPEATS.has(`${where}:${text}`)) {
    problems.push(`repeated word   ${where}: ${JSON.stringify(text)}`);
  }
  if (text.includes(' · ')) {
    problems.push(`middle dot      ${where}: ${JSON.stringify(text)}`);
  }
  /*
   * Descriptions may be unwritten. copy.guest.demoNote is also optional by
   * design: an empty string is the supported way to hide the footer DEMO line,
   * and the café trial pack uses it so the trial does not label itself a demo.
   * brand.social.* is optional the same way: the guest page draws a button only
   * for an account the venue has published, so an empty handle is a decision
   * ("we are not on Facebook") rather than a half-finished edit. brand.creditUrl
   * is optional too: empty is the supported way to leave the footer credit as
   * plain text, which is what the deployed site does. brand.openHours.* ships
   * empty for the same reason brand.hours ships "[fill in]": the badge must be
   * absent until a venue states its own hours, never show the template's.
   * Every other copy string must still be non-empty.
   */
  const optional = where.includes('description')
    || where === 'copy.guest.demoNote'
    || where === 'brand.creditUrl'
    || where === 'brand.openHours.open'
    || where === 'brand.openHours.close'
    || where.startsWith('brand.social.');
  if (!text.trim() && !optional) {
    problems.push(`empty string    ${where}`);
  }
};

const walk = (node, path) => {
  if (typeof node === 'string') return check(node, path);
  if (!node || typeof node !== 'object') return;
  // An object carrying an "en" key is a language map, so it owes an answer in
  // every language. Anything else is a group of unrelated keys (like
  // copy.guest.tableLabel vs copy.guest.sendOrder) and is walked through.
  if (typeof node.en === 'string') return requireLangs(node, path, langs);
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('_')) continue;
    walk(v, path ? `${path}.${k}` : k);
  }
};

const missing = [];
/*
 * Names must exist in every language the menu is offered in. Descriptions are
 * optional: most venues have not written one yet, and the app hides the line when
 * it is empty, so demanding prose would only produce filler.
 */
const requireLangs = (node, where, wanted) => {
  if (!node || typeof node !== 'object') return;
  for (const l of wanted) {
    if (!(l in node)) missing.push(`${where} has no "${l}"`);
    else check(node[l], `${where}.${l}`);
  }
};

/* Same as requireLangs, but an empty string is a legitimate answer. */
const requireLangsOptional = (node, where, wanted) => {
  if (!node || typeof node !== 'object') return;
  for (const l of wanted) {
    if (l in node && node[l]) check(node[l], `${where}.${l}`);
  }
};

walk(config.copy, 'copy');
walk(config.brand, 'brand');

/* ------------------------------------------------ copy the page scripts read */
/*
 * A key the served JavaScript asks for must exist in the committed example.
 * The venue's own config.json can lag behind the code, and the staff page has
 * English fallbacks for its newest strings, but the example is the template a
 * new install starts from: a key missing there ships a blank label to every
 * venue that copies it. That is exactly how the sign-out dialog arrived with a
 * heading and two buttons and no words in any of them.
 */
const PAGE_SCRIPTS = [
  'assets/js/staff.js',
  'assets/js/guest.js',
  'assets/js/history.js',
  'assets/js/print.js',
  'assets/js/receipt.js'
];
const withoutJsComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const copyAt = (tree, key) =>
  key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), tree);

const usedCopyKeys = new Map();
for (const rel of PAGE_SCRIPTS) {
  let src;
  try {
    src = withoutJsComments(readFileSync(join(PUBLIC_DIR, rel), 'utf8'));
  } catch {
    problems.push(`no page script  ${rel} - cannot check the copy keys it reads`);
    continue;
  }
  for (const match of src.matchAll(/(['"`])((?:staff|guest)\.[A-Za-z0-9_.]+)\1/g)) {
    const key = match[2];
    if (!usedCopyKeys.has(key)) usedCopyKeys.set(key, new Set());
    usedCopyKeys.get(key).add(rel);
  }
}

/*
 * These are built as `staff.${status}` in the board and history renderers, so
 * the literal scan above cannot see them. The four values are the database
 * statuses the pages can draw.
 */
for (const status of ['new', 'preparing', 'ready', 'delivered']) {
  const key = `staff.${status}`;
  if (!usedCopyKeys.has(key)) usedCopyKeys.set(key, new Set());
  usedCopyKeys.get(key).add('order status');
}

const exampleConfig = JSON.parse(readFileSync(join(ROOT, 'data', 'config.example.json'), 'utf8'));
const exampleCopy = exampleConfig.copy ?? {};
const exampleLangs = (exampleCopy.languages ?? []).map((l) => l.code);

for (const [key, files] of [...usedCopyKeys].sort(([a], [b]) => a.localeCompare(b))) {
  const value = copyAt(exampleCopy, key);
  const where = [...files].join(', ');
  if (value === undefined) {
    problems.push(`missing copy key ${key} - read by ${where}, absent from data/config.example.json`);
  } else if (typeof value === 'string') {
    if (!value.trim()) problems.push(`empty copy key   ${key} - read by ${where}`);
  } else if (value && typeof value === 'object') {
    const absent = exampleLangs.filter(
      (code) => typeof value[code] !== 'string' || !value[code].trim()
    );
    if (absent.length) {
      problems.push(`missing copy lang ${key} - read by ${where}, no ${absent.join(', ')}`);
    }
  } else {
    problems.push(`bad copy value  ${key} - read by ${where}, expected a string or a language map`);
  }
}

/*
 * Section names follow the same policy as dish names: required in the languages
 * the menu is actually offered in. The four UI languages are a different thing -
 * interface copy stays complete for all of them even when two are not offered
 * yet - and that is checked separately by walk() over config.copy.
 */
for (const cat of menu.categories ?? []) {
  requireLangs(cat.name, `section ${cat.id}`, nameLangs);
}

/* ------------------------------------------------ what an Amharic name may hold */

/*
 * One rule about the characters inside a name.am, and it exists because of a
 * real one.
 *
 * Item 46 read "\u1A39\u1355\u134D \u1235\u1273\u12ED\u120D \u1353\u12DD\u12DB" -
 * a transliteration that had picked up U+1A39, which is in the Ethiopic
 * Supplement's old Vithkuqi reservation and is in no Ethiopic font on any
 * device. The line was not missing a translation and it was not missing a
 * review: it was present, it was plausible, and it rendered as a box or a
 * question mark beside the dish. Nothing else in this file would ever have
 * noticed, because every other check here asks whether a string EXISTS.
 *
 * So this asks what a string CONTAINS. An Amharic dish or section name is Ethiopic
 * letters and numerals, digits, spaces and punctuation - nothing else. A Latin
 * letter, a digit from another script, a stray control character or a zero-width
 * joiner is a mistake, and it is found here, while the venue is editing the
 * file, rather than on a guest's phone.
 *
 * The ranges are written \u{...} rather than \uXXXX on purpose. In a character
 * class the four-digit form ends at the fourth hex digit and swallows the first
 * character of whatever follows it - "\u1E7E0-\u1E7FF0-9" silently means the
 * range U+1E7F0-U+1E7FF, then a literal "F", then 0-9 - so a bracketed class is
 * exactly where a rule like this quietly stops covering what it claims to.
 */
const ETHIOPIC_G = /[\u{1200}-\u{137F}\u{1380}-\u{139F}\u{2D80}-\u{2DDE}\u{AB00}-\u{AB2F}\u{1E7E0}-\u{1E7FF}]/u;

/*
 * Whitespace is spelled out as the space characters rather than as \s, because
 * \s also matches CR and LF and a newline in the middle of a dish name is a
 * formatting accident, not punctuation: it would push the card's second line
 * down and make one card in a row taller than its neighbour. Space, no-break
 * space and thin space are the three that can legitimately appear.
 */
const AM_NAME_ALLOWED_G =
  /[\u{1200}-\u{137F}\u{1380}-\u{139F}\u{2D80}-\u{2DDE}\u{AB00}-\u{AB2F}\u{1E7E0}-\u{1E7FF}0-9\u0020\u00A0\u2009\-–—'’‘“”!?.,:;()\[\]{}&/+*#%@"]/u;

/** The codepoint of a character, the way a font or a hex editor names it. */
const codePointOf = (ch) =>
  `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * The reason an Amharic name may not be printed as it stands, or null.
 *
 * Pure, and it never throws: a name that is not a string at all has already been
 * reported as missing by requireLangs(), and reporting it twice in two different
 * words helps nobody. Every offending character is named by codepoint, because
 * "there is something wrong with this line" is not an instruction a venue can act
 * on and "U+1A39" is.
 */
function amNameProblem(text) {
  if (typeof text !== 'string' || !text) return null;
  const bad = [...text].filter((ch) => !AM_NAME_ALLOWED_G.test(ch));
  if (!bad.length) return null;
  const named = [...new Set(bad)].map(
    (ch) => `${codePointOf(ch)}${ETHIOPIC_G.test(ch) ? ' (Ethiopic)' : ''}`
  );
  return (
    `name.am may hold only Ethiopic letters and numerals, digits, spaces and ` +
    `punctuation - found ${named.join(', ')}`
  );
}

for (const cat of menu.categories ?? []) {
  const why = amNameProblem(cat.name?.am);
  if (why) problems.push(`bad am name     section ${cat.id}: ${why}`);
}

/* ------------------------------------------------- the food photo contract */

/*
 * A dish photograph, and the one rule that governs it.
 *
 * This is a white-label product, and brand.logo.src already proved the point:
 * config/ is the file that travels from one client to the next, and a value in
 * it is not something this project can assume was written carefully. So the
 * photo field is held to a contract rather than merely type-checked, and it is
 * enforced here, at the point the venue edits the file, instead of being left
 * for server.js to defuse at serving time.
 *
 * The contract is one line, documented in data/menu.json and README.md:
 *
 *     photo = "/assets/photos/<versioned-filename>.webp"
 *
 * Everything the contract forbids falls out of it, which is why it is written
 * as a prefix rather than as a list of bad schemes:
 *
 *   - http:// and https:// and //cdn.example/ - all fail the prefix, so the
 *     "no external hosts" rule that already covers the fifteen served files
 *     (see below) also holds for the menu data. A guest on venue wifi must not
 *     have the menu call a third party to draw a dish, and a hosted image that
 *     later 404s takes a dish off the menu with it.
 *   - data: - never served from disk at all, so it bypasses every check the
 *     server and the cache make. It is also the only way an image nobody has
 *     rights to could reach a guest without touching public/assets.
 *   - javascript: - inert in an <img src>, and still not a value a venue's own
 *     data file should be carrying.
 *   - /etc/passwd, C:\... - a filesystem path, not a URL, and the prefix
 *     rejects it.
 *   - ../ and /assets/photos/../../css/base.css - the prefix alone does NOT
 *     stop these, which is exactly why they are checked separately below rather
 *     than assumed away.
 *   - anything in .jpg or .png - server.js serves those, but the contract says
 *     webp, so accepting them here would let the documented convention drift.
 *
 * The version suffix is not decoration. Everything under /assets/ is served
 * `immutable` for a year, so a re-shoot published under the name a device
 * already cached is a photograph the venue cannot replace for a year - and
 * nothing in the app would report it. The pattern is deliberately loose about
 * how the version is written (`-v1`, `-1`, `_v2`, `.2` all pass) because this
 * is a convenience guard for the venue, not a naming standard to enforce on a
 * client: what matters is that a version marker is present at all.
 */
const PHOTO_PREFIX = '/assets/photos/';
const PHOTO_RE = /^\/assets\/photos\/[A-Za-z0-9][A-Za-z0-9._-]*\.webp$/;
const PHOTO_VERSION_RE = /[._-]v?\d+$/i;

/*
 * Pure: takes whatever is in the file, returns a reason string or null. No
 * filesystem, no server, nothing memoised - which is what lets the table at the
 * bottom of this file drive it without a photograph existing anywhere.
 */
function photoProblem(value) {
  /*
   * Absence is the answer for most dishes in most venues, and it is a valid
   * answer, so it is decided here rather than by every caller: undefined and
   * null mean "no photograph", and the item renders as a clean text row. Every
   * other non-string is a mistake someone made, not a decision.
   */
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return 'photo must be a path string';
  if (!value.trim()) return 'photo is an empty string - remove the key, or give it the file it names';
  if (/%/.test(value)) {
    return 'photo is percent-encoded - write the path plainly, e.g. "/assets/photos/doro-wat-v1.webp"';
  }
  if (!value.startsWith(PHOTO_PREFIX)) {
    /*
     * One rule, every scheme. Saying which one it was would help whoever typed
     * it, but the fix is the same in all of them - a local file under
     * public/assets/photos/ - so the message names the fix, not the sin.
     */
    return `photo must be a local path under ${PHOTO_PREFIX} - remote URLs, data: and filesystem paths are not accepted`;
  }
  const segments = value.split('/');
  if (segments.includes('..')) {
    return 'photo must not walk out of /assets/photos/ with ..';
  }
  if (!PHOTO_RE.test(value)) {
    const ext = value.slice(value.lastIndexOf('.') + 1);
    return `photo must be "${PHOTO_PREFIX}name.webp" - ${ext && ext !== value ? `"${ext}" is not the documented format` : 'the filename is not usable'}`;
  }
  const base = value.slice(PHOTO_PREFIX.length, -'.webp'.length);
  if (!PHOTO_VERSION_RE.test(base)) {
    return `photo "${value}" carries no version marker - files under /assets/ are cached for a year, so a re-shoot needs a new name (doro-wat-v1.webp)`;
  }
  return null;
}

/**
 * Does the named file actually exist under the project's public asset tree?
 *
 * This is the check that enforces "no photo means a clean text row". A path that
 * resolves to nothing renders a broken frame in front of a paying guest, and
 * that is the one outcome the design rules forbid outright - so it is a lint
 * failure, found before the photograph is referenced, rather than something the
 * venue discovers on a phone.
 *
 * The path has already been proven to be a contained /assets/photos/... string
 * by photoProblem(); the extra check here is only that the joined path is still
 * inside PUBLIC_DIR, so the containment does not rest on the caller's ordering.
 */
function photoFileMissing(value) {
  /* Only ever called with a value photoProblem() has already accepted, which is
     always a non-empty string. The guard is here so a future caller cannot turn
     this into a crash on the venue's data. */
  if (typeof value !== 'string' || !value) return true;
  const rel = value.slice(PHOTO_PREFIX.length);
  const full = join(PUBLIC_DIR, 'assets', 'photos', rel);
  const inside = normalize(full).startsWith(normalize(join(PUBLIC_DIR, 'assets', 'photos')) + sep);
  if (!inside) return true;
  try {
    return !statSync(full).isFile();
  } catch {
    return true;
  }
}

/**
 * The weight rule, on a byte count it has been handed. Pure.
 *
 * Split out from the file-reading below for the same reason webpDimensions() is
 * split out from photoBytesProblem(): so the rule can be driven by a number in a
 * table without a real photograph having to exist. This repository holds no meal
 * photograph and is not going to grow one, and a 130 KB fixture in
 * public/assets/photos/ would be a fake asset in the one directory whose contents
 * must be rights-cleared - and would trip the unreferenced check below besides.
 *
 * `label` is only what the reason is worded against; it changes no decision.
 */
function photoWeightProblem(bytes, label) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return `the file reported an impossible size (${bytes} bytes)`;
  }
  if (bytes <= PHOTO_MAX_BYTES) return null;
  return (
    `it is ${(bytes / 1024).toFixed(1)} KB, and the ceiling is ${PHOTO_MAX_BYTES / 1024} KB - a 256x192 ` +
    'WebP is normally well under that, so this is usually a file that was renamed to .webp rather than ' +
    're-encoded, or one with an alpha channel where the dish needs none. Re-export it, or drop the key so ' +
    'the dish renders as a text row'
  );
}

/**
 * Is the named file heavier than a 64px frame has any business being?
 *
 * A separate function from photoFileMissing() rather than a second question
 * asked of it, because the two answer different things and are wanted at
 * different times: this one is only reached once photoProblem() has accepted the
 * value AND the file is known to exist, so it can assume a real path and read a
 * real size. It returns a reason string or null, never throws, and re-derives
 * the join and the containment check from the same constants the rest of the file
 * uses - so a path that somehow reached here unvetted is rejected rather than
 * measured.
 */
function photoTooHeavy(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.startsWith(PHOTO_PREFIX)) return 'photo must be a path string';
  const full = join(PHOTO_DIR, value.slice(PHOTO_PREFIX.length));
  if (!normalize(full).startsWith(normalize(PHOTO_DIR) + sep)) {
    return 'photo must not walk out of /assets/photos/ with ..';
  }
  try {
    return photoWeightProblem(statSync(full).size, value);
  } catch (err) {
    return `it could not be read (${err?.code ?? 'unknown error'}) - it must be a readable file on disk`;
  }
}

/*
 * The third layer: is the file the shape the frame needs?
 *
 * The two checks above answer "is this a path we can serve" and "is there a file
 * behind it". Neither of them says anything about the file's pixels, and that is
 * the one thing that decides what a guest's phone actually downloads: the menu
 * frame is 64 x 48 CSS px, so a photograph exported at the size a camera or a
 * phone produces is many times larger than the box it is cropped into, and
 * object-fit: cover crops it on the way in. The bytes are paid for in full and
 * then thrown away.
 *
 * So the venue is asked for one file per size - the card photograph at
 * 480x360 and the large photograph at 1024x768, both 4:3 - rather than for a
 * ladder of sizes the browser would choose between. That is the deliberate
 * alternative to srcset and to derivatives, and
 * it is a product decision rather than a technical limit: three files per dish
 * for a 64px box is a filing system every white-label client has to maintain by
 * hand forever, and every one of those files would need its own existence check,
 * which is a second validator that can disagree with this one. One correctly
 * sized source needs no naming convention, no extra field and no second
 * validator, and it cannot be out of step with the frame because the frame is
 * what the rule is written against.
 *
 * Reading the size is arithmetic on a fixed offset, not image processing: no
 * decoder, no dependency, and no bytes beyond the header are read at all. A WebP
 * states its canvas in one of three forms depending on whether it has an alpha
 * channel, an animation, or simply a lossy frame, and all three are handled
 * below because all three turn up in practice.
 *
 * This is a data failure, found while the venue edits the file, in exactly the
 * way the other two layers are - so it lands in the same problems array and
 * exits the same gate. A file whose header cannot be read is reported as such
 * rather than passed over: only a browser can see a file this accepts as broken,
 * and it sees it in front of a paying guest.
 */
const PHOTO_DIR = join(PUBLIC_DIR, 'assets', 'photos');

/*
 * The frame .dish__figure reserves is 64 x 48 CSS px, so 4:3. At the 3x pixel
 * density of a current phone that is 192 x 144 real pixels, which makes 256 a
 * ceiling with room to spare and more than any photograph in a 64px box needs.
 *
 * The aspect tolerance is deliberate rather than loose: a venue exporting from
 * whatever tool they happen to own will be a pixel or two out, and a photograph
 * within 2% of 4:3 is cropped to the same frame as an exact one - object-fit:
 * cover hides the difference completely. Beyond that the venue has picked a
 * different shape and should hear about it before the first guest does.
 */
/*
 * The two photograph sizes the menu ships, and which frame each fills.
 *
 * The card photograph (480 x 360) is what dish cards show. The large photograph
 * (1024 x 768) fills the hero and the dish sheet. Both are 4:3, so
 * object-fit: cover has almost nothing to cut, and both are derived from the
 * same original so they stay in step. A venue export may be a pixel or two off
 * either dimension, which the slack below absorbs.
 */
const PHOTO_CARD = { width: 480, height: 360, label: 'card photograph' };
const PHOTO_LARGE = { width: 1024, height: 768, label: 'large photograph' };
const PHOTO_SIZES = [PHOTO_CARD, PHOTO_LARGE];

const PHOTO_ASPECT = 4 / 3;
const PHOTO_ASPECT_SLACK = 0.02;

/*
 * Derive the large (hero / dish sheet) photograph path from the card photograph
 * path: /assets/photos/shiro-v3.webp -> /assets/photos/shiro-v3-lg.webp.
 * Both are versioned under /assets/ and immutable for a year, so they share the
 * version marker. Returns null when there is no card photograph.
 */
function largePhotoPath(small) {
  if (typeof small !== 'string' || !small.startsWith(PHOTO_PREFIX)) return null;
  return small.replace(/\.webp$/, '-lg.webp');
}

/*
 * The size ceiling in BYTES, applied to each photograph independently.
 *
 * The dimension rule above catches a photograph exported at camera resolution;
 * this one catches the photograph that is correctly shaped but expensive - and
 * it exists because a shape check cannot see it. A real 480x360 WebP is
 * normally well under this, so the ceiling sits an order of magnitude above
 * anything a card can legitimately cost. That headroom is deliberate: the
 * number is not trying to tune the encoder, it is a cliff. A file under 120 KB
 * is one a venue's own camera, phone or export tool produced; a file over it is
 * usually a JPEG that was renamed to .webp without being re-encoded, or a
 * photograph with an alpha channel where none was needed, and both of those are
 * a guest's data allowance spent on a box no larger than the card frame.
 *
 * 120 * 1024 rather than the round 120000, so the message and the arithmetic
 * agree on what "120 KB" means.
 */
const PHOTO_MAX_BYTES = 120 * 1024;

/*
 * The longest header any of the three forms needs: VP8X keeps the canvas in
 * bytes 24-29, the lossy VP8 frame header ends at byte 29, and VP8L's four-byte
 * bitfield ends at byte 24. Thirty bytes covers all three, and thirty bytes is
 * all this file ever reads from a photograph.
 */
const WEBP_HEADER_BYTES = 30;

/** The canvas a WebP header claims, or the reason it cannot be read. */
function webpDimensions(buf) {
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
      /*
       * Extended format: the file has alpha, colour information or animation, so
       * the canvas cannot be inferred from a frame and is stated directly, as
       * three little-endian bytes per side holding the size minus one.
       */
      const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
      if (width > 0xffffff || height > 0xffffff) {
        return { why: `the VP8X header carries an impossible canvas (${width}x${height})` };
      }
      return { width, height };
    }

    if (form === 'VP8 ') {
      /*
       * Lossy with no alpha - what "cwebp -q" writes by default, and therefore
       * the form nearly every real dish photograph will arrive in. Three bytes
       * of frame tag, the three-byte start code, then 14 bits of width and 14
       * of height. The top two bits of each are flags and are cleared on a key
       * frame; set, they mean the header is describing something else.
       */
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
      /*
       * Lossless, or lossy with alpha. One 32-bit little-endian bitfield: 14
       * bits of width minus one, 14 of height minus one, one alpha flag, and
       * three version bits that are zero in every version that exists.
       */
      if (buf[20] !== 0x2f) return { why: 'the VP8L header has no lossless signature byte' };
      const bits = buf.readUInt32LE(21);
      if (((bits >>> 29) & 0x07) !== 0) {
        return { why: 'the VP8L header declares a bitstream version this cannot read' };
      }
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }

    /*
     * Not silently accepted. A chunk this parser has not been taught to read is
     * a file whose dimensions are unknown, and unknown is reported rather than
     * passed - "it looked like a webp" is not the same answer as "it is a webp
     * of the right size", and only the browser gets to find out otherwise.
     */
    const label = /^[\x20-\x7e]{1,4}$/.test(form) ? form : 'an unreadable chunk name';
    return { why: `unrecognised WebP chunk "${label}" - only VP8X, VP8 and VP8L carry a readable canvas` };
  } catch (err) {
    return { why: `the header could not be read (${err?.message ?? 'unknown error'})` };
  }
}

/** The size rule itself, on a canvas it has been handed, against one expected size. Pure. */
function photoSizeProblem({ width, height }, expected) {
  if (!(width > 0) || !(height > 0)) {
    return `the header claims a ${width}x${height} image, which is not one`;
  }
  const dimOff = Math.abs(width - expected.width) > 2 || Math.abs(height - expected.height) > 2;
  const aspectOff = Math.abs(width / height - PHOTO_ASPECT) > PHOTO_ASPECT * PHOTO_ASPECT_SLACK;
  if (dimOff || aspectOff) {
    return (
      `it is ${width}x${height} (${(width / height).toFixed(2)}:1), but the ${expected.label} should be ` +
      `${expected.width}x${expected.height} (4:3)`
    );
  }
  return null;
}

/**
 * The whole rule, on bytes: read the canvas, then hold it to one expected size.
 *
 * Kept separate from the file-reading below so the rule can be driven by a
 * hand-built buffer - this repository holds no photograph and is not going to
 * grow a fake one to satisfy a test.
 */
function photoBytesProblem(buf, expected = PHOTO_CARD) {
  const canvas = webpDimensions(buf);
  if (canvas.why) return canvas.why;
  return photoSizeProblem(canvas, expected);
}

/**
 * Does the referenced photograph actually fit the frame it will be cropped into?
 *
 * Absence is answered here exactly as photoProblem() answers it - undefined and
 * null mean "no photograph", and the dish is a clean text row - so this can be
 * called unconditionally without the caller having to decide absence first. It
 * never throws: every failure, including a file that cannot be opened or a header
 * that cannot be believed, comes back as a reason string, because a linter that
 * crashes on the venue's data is a linter nobody runs.
 */
function photoDimensionsProblem(value, expected = PHOTO_CARD) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return 'photo must be a path string';
  if (!value.trim()) return 'photo is an empty string - remove the key, or give it the file it names';
  if (!value.startsWith(PHOTO_PREFIX)) {
    return `photo must be a local path under ${PHOTO_PREFIX}`;
  }

  /*
   * The containment re-check is the same one photoFileMissing() makes, and for
   * the same reason: photoProblem() has already proven this is a
   * /assets/photos/... string, and nothing else guarantees the joined path is
   * still inside that directory.
   */
  const full = join(PHOTO_DIR, value.slice(PHOTO_PREFIX.length));
  if (!normalize(full).startsWith(normalize(PHOTO_DIR) + sep)) {
    return 'photo must not walk out of /assets/photos/ with ..';
  }

  let buf;
  try {
    const fd = openSync(full, 'r');
    try {
      buf = Buffer.alloc(WEBP_HEADER_BYTES);
      const read = readSync(fd, buf, 0, WEBP_HEADER_BYTES, 0);
      /*
       * Keep only what was actually read, so a file smaller than a header is
       * reported as the truncated file it is rather than as a header of zeroes.
       */
      buf = buf.subarray(0, read);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    return `it could not be read (${err?.code ?? 'unknown error'}) - it must be a readable file on disk`;
  }

  const why = photoBytesProblem(buf, expected);
  return why ? `${value}: ${why}` : null;
}

for (const item of menu.items ?? []) {
  requireLangs(item.name, `item ${item.id} name`, nameLangs);
  // Optional: an unwritten description is fine. The app hides the line, so an
  // empty string is a legitimate answer and demanding prose only makes filler.
  requireLangsOptional(item.description, `item ${item.id} description`, descLangs);
  if (!Number.isFinite(item.price) || item.price < 0) {
    problems.push(`bad price       item ${item.id}: ${item.price}`);
  }
  if (!item.category) problems.push(`no category     item ${item.id}`);

  /*
   * What the Amharic name is made of. requireLangs() above has already proved
   * the string is there and is not empty, so the only thing left to ask is
   * whether it can be rendered - and the U+1A39 in item 46 is what that means.
   */
  const amWhy = amNameProblem(item.name?.am);
  if (amWhy) problems.push(`bad am name     item ${item.id} (${item.name?.en}): ${amWhy}`);

  /*
   * `featured` promotes one dish above the menu. A string, a number or a typo
   * such as "yes" is silently false in JavaScript, so the card would simply
   * never appear and the venue would have no way of telling that from the app
   * being broken. Absence is fine - almost every menu has none.
   */
  if ('featured' in item && typeof item.featured !== 'boolean') {
    problems.push(`bad featured    item ${item.id}: featured must be true or false`);
  }

  const cats = (menu.categories ?? []).map((c) => c.id);
  if (item.category && !cats.includes(item.category)) {
    problems.push(`unknown category item ${item.id} -> "${item.category}"`);
  }

  /*
   * A photograph is optional, and its absence is never a problem. An item with
   * no photo renders as a clean text row, which is the documented behaviour and
   * the one the design rules require - so this only looks at the field when it is
   * actually there. Most venues will photograph a handful of dishes and leave
   * the rest, and neither half of that mixture is an error.
   */
  /*
   * photoProblem() answers "is absence acceptable?" as well as "is this value
   * valid?", so it is called unconditionally rather than behind a `'photo' in
   * item` guard. That guard looks equivalent and is not: a JSON file can carry
   * `"photo": null` explicitly, which would pass the guard and then hand null to
   * the filesystem check. Deciding absence in one place is what keeps the two
   * halves from disagreeing.
   */
  const photoWhy = photoProblem(item.photo);
  if (photoWhy) {
    problems.push(`bad photo       item ${item.id} (${item.name?.en}): ${photoWhy}`);
  } else if (item.photo && photoFileMissing(item.photo)) {
    problems.push(
      `missing photo   item ${item.id} (${item.name?.en}): ${item.photo} - no such file under public/assets/photos/. ` +
        'Photograph the dish and drop it in, or remove the key so the dish renders as a text row.'
    );
  } else if (item.photo) {
    /*
     * Only reached once the path is known to be a local /assets/photos/ path that
     * names a file which exists. Running any earlier, a photograph already
     * reported above would be measured twice and produce a second, meaningless
     * complaint about a file nobody can read - and a dish with no photo never
     * arrives here at all, which is the answer most venues will give.
     */

    /* The card photograph: must be the card size (480x360, 4:3) and under the ceiling. */
    const sizeWhy = photoDimensionsProblem(item.photo);
    if (sizeWhy) {
      problems.push(
        `photo size      item ${item.id} (${item.name?.en}): ${sizeWhy}. ` +
          'Card photographs are exported at 480x360, 4:3.'
      );
    }
    const heavyWhy = photoTooHeavy(item.photo);
    if (heavyWhy) {
      problems.push(
        `photo weight    item ${item.id} (${item.name?.en}): ${item.photo}: ${heavyWhy}`
      );
    }

    /*
     * The large photograph (hero and dish sheet) is derived from the card path:
     * /assets/photos/shiro-v3.webp -> /assets/photos/shiro-v3-lg.webp. It is
     * optional: when the file is missing the card photograph is the fallback,
     * so a missing large photograph is not an error. When it is present it must
     * be the large size (1024x768, 4:3) and under the ceiling.
     */
    const large = largePhotoPath(item.photo);
    if (large) {
      const full = join(PHOTO_DIR, large.slice(PHOTO_PREFIX.length));
      let largeExists = false;
      try { largeExists = statSync(full).isFile(); } catch { /* not on disk */ }
      if (largeExists) {
        const largeSizeWhy = photoDimensionsProblem(large, PHOTO_LARGE);
        if (largeSizeWhy) {
          problems.push(
            `photo size      item ${item.id} (${item.name?.en}) [large]: ${largeSizeWhy}. ` +
              'Large photographs are exported at 1024x768, 4:3.'
          );
        }
        const largeHeavyWhy = photoTooHeavy(large);
        if (largeHeavyWhy) {
          problems.push(
            `photo weight    item ${item.id} (${item.name?.en}) [large]: ${large}: ${largeHeavyWhy}`
          );
        }
      }
    }
  }
  if (item.photoNote != null && typeof item.photoNote !== 'string') {
    problems.push(`bad photoNote   item ${item.id}: photoNote must be a string`);
  }
  if (item.photo && item.photoNote) {
    problems.push(`photo and note  item ${item.id} - the shoot list is only used while there is no photo`);
  }
  if ('art' in item) {
    problems.push(`art descriptor  item ${item.id} - the illustration system was removed`);
  }
  if (item.diet) {
    problems.push(`diet tag        item ${item.id} (${item.name?.en}) = "${item.diet}" - remove it or confirm it is wanted`);
  }
}

const ids = new Set();
for (const item of menu.items ?? []) {
  if (ids.has(item.id)) problems.push(`duplicate id    ${item.id}`);
  ids.add(item.id);
}

/*
 * The other direction: every file in the photo directory must be named by a dish.
 *
 * Every check above runs from the menu downwards - it asks whether the path in
 * menu.json resolves to a file. This one runs from the directory upwards, and it
 * is not the same question. A file nothing references is invisible to a
 * reference-first lint: the dish that used to point at it has been renamed, or a
 * photo was hand-dropped into the folder and the `photo` key was never added, and
 * in both cases the menu is complete, valid, and quietly carrying a photograph
 * the venue believes is on their menu.
 *
 * That matters here more than it would in a static site, because these files are
 * served `immutable` for a year and shipped in the deploy. An orphaned 20 KB
 * WebP is small; a venue that photographs a season of dishes and never notices
 * the ones that did not make it onto the menu is a photo library with no index,
 * and the next person to open this folder cannot tell an orphan from a file that
 * is merely waiting for its dish to be added.
 *
 * So it is reported, and the message says which way round the mistake is, since
 * the fix is "reference it" or "delete it" and the venue has to know which one it
 * is. Every file is checked, not just .webp: a .jpg or a .png sitting here is
 * both unreferenced and outside the one-file-per-dish contract, and saying only
 * the first thing would send the person to add a `photo` key that lint will then
 * refuse.
 */
const referencedPhotos = new Set();
for (const i of menu.items ?? []) {
  const p = i.photo;
  if (typeof p === 'string' && p.startsWith(PHOTO_PREFIX)) {
    const rel = p.slice(PHOTO_PREFIX.length);
    referencedPhotos.add(rel);                       // the card photograph
    const large = largePhotoPath(p);                 // the large (hero / sheet) derivative
    if (large) referencedPhotos.add(large.slice(PHOTO_PREFIX.length));
  }
}

let photoFilesOnDisk = [];
try {
  photoFilesOnDisk = readdirSync(PHOTO_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
} catch {
  problems.push('no photo dir    public/assets/photos/ does not exist - no dish can carry a photograph');
}

/* A pack references none of the application's own photographs, so the sweep is
   skipped only for --pack. The sweep line below is deliberately left untouched:
   its own self-check pins that exact source text. */
if (pack) photoFilesOnDisk = [];
const orphaned = photoFilesOnDisk.filter((f) => !referencedPhotos.has(f)).sort();
for (const file of orphaned) {
  problems.push(
    `unreferenced    public/assets/photos/${file} - no dish names this file. ` +
      'Either add "photo": "/assets/photos/' + file + '" to the dish it belongs to, or delete it.'
  );
}

for (const [key, value] of Object.entries(config.colours ?? {})) {
  if (key.startsWith('_')) continue;
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) problems.push(`bad colour      colours.${key} = ${value}`);
}

/*
 * The hero. If there is no photograph there must at least be a brief on file, and
 * it has to be a real sentence: this is what the owner shoots from. It is never
 * rendered for a guest.
 */
if (!config.brand?.heroPhotoSrc) {
  const brief = config.brand?.heroPhoto;
  if (typeof brief !== 'string' || brief.trim().length < 60) {
    problems.push('no hero         brand.heroPhotoSrc is empty and brand.heroPhoto is missing or too short');
  }
}

/*
 * The hero photograph is the second place a venue can name a remote image, and
 * the external-host scan further down cannot see it: that scan reads the fifteen
 * served files under public/, and config.json is not one of them. So the rule
 * that keeps a guest's menu self-contained would hold for every dish and quietly
 * not hold for the brand, which is the sort of gap that only shows up once a
 * second client has put their CDN in the wrong field.
 *
 * Deliberately looser than the dish contract, because the hero is not a dish: it
 * is not cropped into a 64px frame, it is not in the year-long immutable cache
 * under /assets/photos/, and no page renders it yet. So this asks only what has
 * to be true of any image the product serves - local, under /assets/, no
 * traversal - and does not impose a filename convention that no screen enforces.
 * brand.logo.src is the same shape of value and gets the same answer.
 */
for (const [field, value] of [
  ['brand.heroPhotoSrc', config.brand?.heroPhotoSrc],
  ['brand.logo.src', config.brand?.logo?.src]
]) {
  if (value == null || value === '') continue;
  if (config.brand?.logo?.type === 'svg' && field === 'brand.logo.src') continue;
  if (typeof value !== 'string') {
    problems.push(`remote image    ${field} must be a string`);
  } else if (!value.startsWith('/assets/')) {
    problems.push(`remote image    ${field} = ${value} - images must be self-hosted files under /assets/, not a URL`);
  } else if (/%/.test(value) || value.split('/').includes('..')) {
    problems.push(`bad image path  ${field} = ${value} - no percent-encoding and no ".." in a served path`);
  }
}

/*
 * A language can be fully written and still not offered to guests. The two things
 * that must agree are: the switcher, and the list of languages the menu must
 * cover. A mismatch means either a guest sees a language with no menu in it, or
 * the linter is demanding work nobody asked for.
 */
const offered = (config.copy?.languages ?? []).filter((l) => l.visible !== false).map((l) => l.code);
for (const code of nameLangs) {
  if (!offered.includes(code)) {
    problems.push(`language policy  itemNameLanguages requires "${code}" but it is hidden from the switcher`);
  }
}
for (const code of offered) {
  if (!nameLangs.includes(code)) {
    problems.push(`language policy  "${code}" is offered to guests but not required in itemNameLanguages`);
  }
}

for (const [key, group] of Object.entries(config.locations ?? {})) {
  if (key.startsWith('_')) continue;
  for (const loc of group ?? []) {
    for (const field of ['id', 'label', 'number']) {
      if (!loc[field]) problems.push(`location ${key} ${loc.id ?? '?'} has no ${field}`);
    }
  }
}

/*
 * Locations, checked as a set rather than one file at a time.
 *
 * These are the mistakes that only appear once there are twenty of something
 * instead of four. A duplicated id is the nasty one: resolveLocation searches
 * tables before rooms, so a room that shares an id with a table becomes
 * unreachable and is labelled "Table" on the guest header and the staff board -
 * and nothing anywhere throws an error, so the venue finds out from a guest.
 */
const locationIds = new Map();
for (const [key, group] of Object.entries(config.locations ?? {})) {
  if (key.startsWith('_')) continue;
  for (const loc of group ?? []) {
    const id = String(loc.id ?? '').toLowerCase();
    if (!id) continue;
    if (locationIds.has(id)) {
      problems.push(`duplicate id     ${key} ${loc.id} is already used by ${locationIds.get(id)}`);
    } else {
      locationIds.set(id, `${key} ${loc.id}`);
    }
  }
}

/*
 * The address printed inside every code.
 *
 * A card whose URL points at the machine that generated the sheet scans to
 * nothing on a guest's phone, and the sheet looks perfectly fine while it is
 * being printed - so the two ways of getting it wrong are both failures here: no
 * address at all, and an address that only resolves on the laptop.
 */
// Read straight off disk, like verify-qr.js, so QR_BASE_URL cannot stand in for
// a data file that is wrong everywhere else. The variable overrides what one
// server prints; the data is still held to account.
const baseUrl = String(config.qr?.baseUrl ?? '').trim();
if (!baseUrl) {
  problems.push('no qr.baseUrl    /print would refuse to draw any codes');
} else {
  let parsed = null;
  try {
    parsed = new URL(baseUrl);
  } catch {
    problems.push(`bad qr.baseUrl   ${baseUrl} is not a URL`);
  }
  if (parsed) {
    if (!/^https?:$/.test(parsed.protocol)) {
      problems.push(`bad qr.baseUrl   ${baseUrl} must be http or https`);
    }
    /*
     * Brackets included: URL keeps them on an IPv6 hostname, so "[::1]" has to be
     * matched as written rather than as "::1" - the check in
     * public/assets/js/print.js strips them for the same reason, and the two must
     * agree on exactly which addresses are unusable.
     */
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host === '::1' || /^127\./.test(host) || /^10\./.test(host) ||
      /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      problems.push(`local qr.baseUrl ${baseUrl} - printed codes would only open on this machine`);
    }
  }
}

/*
 * Two rules that have both been violated by accident, so both are enforced here
 * rather than left to review.
 *
 * Emoji render per device. The Ethiopian flag is a pair of regional indicator
 * letters, and Windows has no flag glyphs, so it drew the characters "ET" in the
 * section list. Nothing in the data may carry one.
 *
 * External hosts. An earlier version loaded two webfonts from Google's CDN,
 * which put a third party between a guest on mobile data and the menu. No page
 * may reference another origin.
 */
const EMOJI_G = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{1F1E6}-\u{1F1FF}]/gu;

function scanEmoji(node, where) {
  if (typeof node === 'string') {
    const hits = node.match(EMOJI_G);
    if (hits) {
      problems.push(`emoji            ${where}: ${hits.join(' ')} - these render per device and a flag shows as "ET" on Windows`);
    }
    return;
  }
  if (Array.isArray(node)) return node.forEach((v, i) => scanEmoji(v, `${where}[${i}]`));
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'emoji') {
      problems.push(`emoji field      ${where}.${k} - the column is removed; delete the key`);
      continue;
    }
    scanEmoji(v, `${where}.${k}`);
  }
}

for (const [name, doc] of [['config.json', config], ['menu.json', menu]]) {
  scanEmoji(doc, name);
}

/* Any http(s) reference in a served file is a request leaving this server. */
let served = 0;
for (const rel of [
  'index.html', 'staff.html', 'print.html', 'history.html', 'receipt.html',
  'assets/css/theme.css', 'assets/css/base.css', 'assets/css/guest.css', 'assets/css/staff.css', 'assets/css/print.css',
  'assets/css/history.css', 'assets/css/receipt.css',
  'assets/js/theme.js', 'assets/js/i18n.js', 'assets/js/guest.js', 'assets/js/staff.js',
  'assets/js/print.js', 'assets/js/history.js', 'assets/js/receipt.js'
]) {
  const full = join(PUBLIC_DIR, rel);
  let src;
  try {
    src = readFileSync(full, 'utf8');
  } catch {
    continue;
  }
  served++;
  const ext = src.match(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+["']/i);
  if (ext) problems.push(`external request ${rel}: ${ext[0]}`);
  const host = src.match(/@import\s+(?:url\()?["']https?:/i);
  if (host) problems.push(`external import  ${rel}: ${host[0]}`);
}

if (served === 0) problems.push('no served files were found to scan');

/*
 * Fonts. Nothing may come from a CDN, and only the named local files may be
 * served. Archivo and Karla are SIL OFL 1.1, so the licence has to travel with
 * them; that is checked here rather than trusted to a README.
 *
 * The binaries are not in the repository - this build could not obtain them. A
 * missing file is a warning, not a failure: the site falls through to the
 * device's own fonts and stays correct. A stray font that is NOT on the list,
 * or a missing licence once fonts have been installed, is a failure.
 *
 * The directory is beside public/, in the application itself: server.js serves
 * fonts/ from ROOT. DATA_DIR can point at a mounted volume somewhere else, so
 * looking next to it would report a missing fonts/ directory on a healthy app.
 */
const ALLOWED_FONTS = new Set([
  'archivo-latin-variable.woff2',
  'karla-latin-variable.woff2',
  'karla-latin-variable-italic.woff2'
]);
const FONTS_DIR = join(ROOT, 'fonts');

let fontFiles = [];
try {
  fontFiles = readdirSync(FONTS_DIR).filter((f) => /\.(woff2|woff|ttf|otf|eot)$/i.test(f));
} catch {
  problems.push('no fonts/ directory');
}

for (const f of fontFiles) {
  if (!ALLOWED_FONTS.has(f)) {
    problems.push(`font not allowed fonts/${f} - add it to the list in server.js and scripts/lint-data.js, or remove it`);
  }
}

const installed = fontFiles.filter((f) => ALLOWED_FONTS.has(f));
if (installed.length === 0) {
  console.log('  note: no font files installed yet - the device fonts are being used.');
  console.log('        See fonts/README.md for the three files to drop in.');
} else {
  if (installed.length !== ALLOWED_FONTS.size) {
    const missing = [...ALLOWED_FONTS].filter((f) => !installed.includes(f));
    console.log(`  note: ${missing.length} font file(s) still missing: ${missing.join(', ')}`);
  }
  try {
    const licence = readFileSync(join(FONTS_DIR, 'OFL.txt'), 'utf8');
    if (!/SIL OPEN FONT LICENSE/i.test(licence)) {
      problems.push('fonts/OFL.txt does not look like the SIL Open Font Licence text');
    }
  } catch {
    problems.push('fonts/OFL.txt is missing - the SIL OFL licence must travel with the font files');
  }
}

/* Every @font-face src must be one of the allowed local files, or a data: URI.
   Anything with a host in it is a CDN. */
for (const rel of [
  'assets/css/theme.css', 'assets/css/base.css', 'assets/css/guest.css', 'assets/css/staff.css',
  'assets/css/print.css', 'assets/css/history.css'
]) {
  let css;
  try {
    css = readFileSync(join(PUBLIC_DIR, rel), 'utf8');
  } catch {
    continue;
  }
  for (const m of css.matchAll(/@font-face\s*{[^}]*}/g)) {
    const block = m[0];
    for (const s of block.matchAll(/url\((['"]?)([^)'"]+)\1\)/g)) {
      const url = s[2];
      if (url.startsWith('data:')) continue;
      if (/^https?:/i.test(url)) {
        problems.push(`cdn font        ${rel}: ${url}`);
        continue;
      }
      const file = url.split('/').pop();
      if (!ALLOWED_FONTS.has(file)) {
        problems.push(`font not allowed ${rel}: ${url} is not in the allow-list`);
      }
    }
    if (!/font-display:\s*swap/.test(block)) {
      problems.push(`no font-display  ${rel}: an @font-face without font-display: swap can hide text`);
    }
  }
}

/*
 * The photo contract, tested against itself.
 *
 * Every input here is a string, and the repository holds no meal photograph and
 * is not going to grow one to satisfy a test - a fixture image would be a fake
 * asset sitting in the one directory whose contents must be rights-cleared, and
 * it would be indistinguishable from a real dish a client photographs later. So
 * the rules are driven directly instead, which tests more than a fixture would:
 * it proves the contract rejects the values, not that a particular file happens
 * to be there.
 *
 * A failure here is a failure of the product, not of the venue's data, so it is
 * pushed onto the same problems array and exits the gate the same way. The point
 * is that photoProblem() cannot be quietly weakened in a later edit: the exact
 * strings that motivated each rule are written down here.
 */
const PHOTO_CASES = [
  // [value, should be rejected, why this case is in the table]
  [undefined, false, 'no photo at all - a text-only dish, the common case'],
  [null, false, 'an explicit null is the same as leaving it out, and must not reach the filesystem check'],
  ['', true, 'an empty string is a half-finished edit, not a decision'],
  ['   ', true, 'whitespace is not a path'],

  ['/assets/photos/doro-wat-v1.webp', false, 'the documented shape'],
  ['/assets/photos/shiro-wat-01.webp', false, 'a numeric version marker is still a version'],
  ['/assets/photos/ambasha_v2.webp', false, 'so is an underscore one'],
  ['/assets/photos/Mango-Juice-v3.webp', false, 'a name may carry capitals'],

  ['https://cdn.example.com/doro.webp', true, 'a guest must not have the menu call a third party'],
  ['http://cdn.example.com/doro.webp', true, 'and not over plain http either'],
  ['//cdn.example.com/doro.webp', true, 'protocol-relative fetches another origin'],
  ['data:image/webp;base64,UklGRg==', true, 'bypasses the server and the cache entirely'],
  ['javascript:alert(1)', true, 'inert in an img src, and still not venue data'],
  ['file:///etc/passwd', true, 'a filesystem path is not a URL'],
  ['C:\\\\photos\\\\doro.webp', true, 'nor is a Windows one'],

  ['/assets/photos/../css/base.css', true, 'the prefix alone does not stop this one'],
  ['/assets/photos/../../config.json', true, 'and this reaches a file that is not an image'],
  ['/assets/../index.html', true, 'traversal out of /assets/ entirely'],
  ['/assets/photos/%2e%2e/%2e%2e/x.webp', true, 'encoded traversal, which server.js:161 does not catch'],

  ['/assets/css/base.css', true, 'an asset outside the photo directory'],
  ['/assets/photos-v2/doro.webp', true, 'a directory that merely looks similar'],
  ['/etc/passwd', true, 'outside the asset tree entirely'],

  ['/assets/photos/doro-wat.jpg', true, 'the documented format is webp'],
  ['/assets/photos/doro-wat.png', true, 'and a png is not it either'],
  ['/assets/photos/doro-wat.webp.txt', true, 'the extension is what counts, not the stem'],
  ['/assets/photos/doro wat.webp', true, 'a space is not a filename we can serve cleanly'],

  ['/assets/photos/doro-wat.webp', true, 'correct directory and format, but no version marker to defeat the year-long cache'],

  [42, true, 'a number is not a path'],
  [{ src: 'x.webp' }, true, 'nor is an object']
];

let photoCaseFailures = 0;
for (const [value, shouldReject, why] of PHOTO_CASES) {
  const rejected = photoProblem(value) !== null;
  if (rejected === shouldReject) continue;
  photoCaseFailures++;
  problems.push(
    `photo contract   ${shouldReject ? 'accepted' : 'rejected'} ${JSON.stringify(value) ?? String(value)} - ${why}`
  );
}

/*
 * Existence, against the one thing that is known to be on disk.
 *
 * photoFileMissing() is the only part of the contract that touches the
 * filesystem, so it gets its own case: a name this repository does not contain
 * must be reported missing rather than accepted on the strength of its syntax
 * alone, and the lookup must stay inside public/assets/photos/ to get there.
 */
for (const absent of [
  /*
   * Names that cannot plausibly become real dishes. An earlier version of this
   * table asserted on doro-wat-v1.webp, which is a name a venue really would
   * choose - so the day somebody photographed that dish the linter started
   * failing on its own test. A name no menu will ever carry cannot do that.
   */
  '/assets/photos/lint-self-test-absent-v1.webp',
  '/assets/photos/lint-self-test-also-absent-01.webp',
  '/assets/photos/../css/base.css',
  '/assets/photos/lint-self-test/deep/absent-v1.webp'
]) {
  if (photoFileMissing(absent)) continue;
  photoCaseFailures++;
  problems.push(`photo contract   ${absent} was reported as present, but no such file exists`);
}

/*
 * The size rule, driven by hand-built headers.
 *
 * No photograph exists in this repository and none is going to be created to
 * satisfy a test: a fixture image would be a fake asset sitting in the one
 * directory whose contents have to be rights-cleared, and it would be
 * indistinguishable from a real dish a client photographs next year. So the bytes
 * are built in memory instead - thirty bytes claiming to be a WebP of a given
 * size, which is the whole of what this layer ever reads from a file.
 *
 * All three header forms are covered because all three turn up: VP8X for alpha,
 * colour or animation, VP8 for the ordinary lossy file "cwebp -q" writes, VP8L
 * for lossless or lossy-with-alpha. Every rejection below is a case where a
 * real venue file would look wrong rather than be wrong - a square export, a
 * screenshot at 16:9, a camera file at 1600 px, a truncated download - so the
 * rule earns its place by catching those, not by being strict.
 *
 * And the other half of the contract of this contract: a header that cannot be
 * read is never quietly passed. Only a browser can see a file this accepts as
 * broken, and it sees it in front of a paying guest, so "I could not determine
 * the dimensions" is a finding and not a pass.
 */
const webpHeader = (form, fill) => {
  const b = Buffer.alloc(WEBP_HEADER_BYTES);
  b.write('RIFF', 0, 4, 'latin1');
  b.writeUInt32LE(WEBP_HEADER_BYTES, 4);
  b.write('WEBP', 8, 4, 'latin1');
  b.write(form, 12, 4, 'latin1');
  b.writeUInt32LE(10, 16);
  fill(b);
  return b;
};

/* A RIFF container that is not WebP at all - an .avi renamed to .webp. */
const riffNotWebp = () => {
  const b = Buffer.alloc(WEBP_HEADER_BYTES);
  b.write('RIFF', 0, 4, 'latin1');
  b.writeUInt32LE(WEBP_HEADER_BYTES, 4);
  b.write('AVI ', 8, 4, 'latin1');
  b.write('VP8X', 12, 4, 'latin1');
  return b;
};

/* 4:3 in each of the three forms, as a venue would actually export it. */
const vp8x = (w, h) => webpHeader('VP8X', (b) => {
  b[20] = 0x10;
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
});
const vp8 = (w, h) => webpHeader('VP8 ', (b) => {
  b[23] = 0x9d;
  b[24] = 0x01;
  b[25] = 0x2a;
  b.writeUInt16LE(w, 26);
  b.writeUInt16LE(h, 28);
});
const vp8l = (w, h) => webpHeader('VP8L', (b) => {
  b[20] = 0x2f;
  b.writeUInt32LE(((h - 1) & 0x3fff) << 14 | ((w - 1) & 0x3fff), 21);
});

const SIZE_CASES = [
  // [label, bytes, expected size, should the rule accept them, a phrase the reason must contain]
  ['VP8X 480x360 - card photograph at the intended size', vp8x(480, 360), PHOTO_CARD, true],
  ['VP8X 1024x768 - large photograph for the hero and sheet', vp8x(1024, 768), PHOTO_LARGE, true],
  ['VP8 480x360 - the lossy form cwebp writes by default, card size', vp8(480, 360), PHOTO_CARD, true],
  ['VP8L 1024x768 - lossless, or lossy with alpha, large size', vp8l(1024, 768), PHOTO_LARGE, true],
  ['VP8X 478x358 - within the pixel slack of the card size', vp8x(478, 358), PHOTO_CARD, true],
  ['VP8X 1026x770 - within the pixel slack of the large size', vp8x(1026, 770), PHOTO_LARGE, true],

  ['VP8X 483x360 - three pixels over the card width', vp8x(483, 360), PHOTO_CARD, false, 'card photograph'],
  ['VP8X 1028x768 - four pixels over the large width', vp8x(1028, 768), PHOTO_LARGE, false, 'large photograph'],
  ['VP8X 1600x1200 - straight off a camera, 4:3 but neither shipped size', vp8x(1600, 1200), PHOTO_CARD, false, 'card photograph'],
  ['VP8X 256x192 - the old card size, superseded by 480x360', vp8x(256, 192), PHOTO_CARD, false, 'card photograph'],
  ['VP8X 480x270 - 16:9, the shape every screenshot arrives in, card size', vp8x(480, 270), PHOTO_CARD, false, '4:3'],
  ['VP8X 1024x576 - 16:9 at the large size', vp8x(1024, 576), PHOTO_LARGE, false, '4:3'],
  ['VP8X 480x480 - square at the card size', vp8x(480, 480), PHOTO_CARD, false, '4:3'],
  ['VP8X 1024x1024 - square at the large size', vp8x(1024, 1024), PHOTO_LARGE, false, '4:3'],

  ['an empty file', Buffer.alloc(0), PHOTO_CARD, false, 'truncated'],
  ['a header cut off after the signature', vp8x(192, 144).subarray(0, 20), PHOTO_CARD, false, 'truncated'],
  ['a header cut off inside the canvas fields', vp8x(192, 144).subarray(0, 27), PHOTO_CARD, false, 'truncated'],
  ['a file of zeroes - right length, nothing in it', Buffer.alloc(WEBP_HEADER_BYTES), PHOTO_CARD, false, 'signature'],
  ['a RIFF container that is not WebP - an .avi renamed to .webp', riffNotWebp(), PHOTO_CARD, false, 'signature'],
  ['a WebP whose first chunk is neither VP8X, VP8 nor VP8L', webpHeader('JUNK', () => {}), PHOTO_CARD, false, 'unrecognised'],
  ['a VP8 frame with no start code', webpHeader('VP8 ', (b) => {
    b.writeUInt16LE(192, 26);
    b.writeUInt16LE(144, 28);
  }), PHOTO_CARD, false, 'start code'],
  ['a VP8 frame flagged as a non-key frame', webpHeader('VP8 ', (b) => {
    b[23] = 0x9d;
    b[24] = 0x01;
    b[25] = 0x2a;
    b.writeUInt16LE(0xc000 | 192, 26);
    b.writeUInt16LE(144, 28);
  }), PHOTO_CARD, false, 'non-key'],
  ['a VP8L bitstream with the wrong signature byte', webpHeader('VP8L', (b) => {
    b[20] = 0x2e;
    b.writeUInt32LE(((144 - 1) & 0x3fff) << 14 | ((192 - 1) & 0x3fff), 21);
  }), PHOTO_CARD, false, 'signature byte'],
  ['a VP8L bitstream declaring an unknown version', webpHeader('VP8L', (b) => {
    b[20] = 0x2f;
    b.writeUInt32LE(((((0x1c << 28) >>> 0) | ((144 - 1) & 0x3fff) << 14 | ((192 - 1) & 0x3fff)) >>> 0), 21);
  }), PHOTO_CARD, false, 'version'],
  ['a VP8X header claiming an impossible canvas', webpHeader('VP8X', (b) => {
    b[20] = 0x10;
    b.writeUIntLE(0xffffff, 24, 3);
    b.writeUIntLE(0xffffff, 27, 3);
  }), PHOTO_CARD, false, 'impossible'],
  /*
   * A zero dimension is the one case arithmetic alone would wave through: 0/0 is
   * NaN, and every comparison against NaN is false, so a header claiming a 0x0
   * image passes both the width and the aspect rule without the check below.
   */
  ['a VP8 header claiming a 0x0 image', webpHeader('VP8 ', (b) => {
    b[23] = 0x9d;
    b[24] = 0x01;
    b[25] = 0x2a;
    b.writeUInt16LE(0, 26);
    b.writeUInt16LE(0, 28);
  }), PHOTO_CARD, false, 'not one']
];

for (const [label, bytes, expected, shouldPass, mustMention] of SIZE_CASES) {
  let verdict;
  try {
    verdict = photoBytesProblem(bytes, expected);
  } catch (err) {
    photoCaseFailures++;
    problems.push(`photo size       ${label}: the check threw (${err?.message ?? 'unknown error'}) - it must never throw`);
    continue;
  }
  if (shouldPass) {
    if (verdict === null) continue;
    photoCaseFailures++;
    problems.push(`photo size       rejected ${label}: ${verdict}`);
    continue;
  }
  /*
   * A rejection has to be a reason, not merely a non-null: a rule that reports
   * "bad file" for a file it did not read, or a different complaint for the same
   * mistake, tells the venue nothing about what to change. So the reason is held
   * to saying what was wrong, which is also what makes each guard below it
   * impossible to delete quietly.
   */
  if (typeof verdict !== 'string' || !verdict.trim()) {
    photoCaseFailures++;
    problems.push(`photo size       accepted ${label} - a file this rule cannot measure is a finding, not a pass`);
    continue;
  }
  if (mustMention && !verdict.includes(mustMention)) {
    photoCaseFailures++;
    problems.push(`photo size       ${label} was rejected, but not for the right reason: ${verdict}`);
  }
}

/*
 * The weight rule, driven by byte counts.
 *
 * Same argument as the table above, and the reason it is even possible: a 130 KB
 * file in public/assets/photos/ would be both a rights-cleared-asset problem and
 * an unreferenced-file problem, so a fixture there would break the very check
 * this batch adds. Numbers it is.
 *
 * The boundary cases carry the weight here. PHOTO_MAX_BYTES is compared with
 * `<=`, so 120 KB exactly is inside the rule and 120 KB plus one byte is not -
 * and a ceiling written as `<` would let a file that is exactly the limit fail
 * for no reason anyone could act on, which is how a linter teaches people to
 * ignore it.
 */
const WEIGHT_CASES = [
  // [bytes, should pass, a phrase the reason must contain]
  [0, true],
  [8 * 1024, true, null],
  [60000, true, null],
  [PHOTO_MAX_BYTES - 1, true, null],
  [PHOTO_MAX_BYTES, true, 'must pass - exactly at the ceiling'],

  [PHOTO_MAX_BYTES + 1, false, 'KB'],
  [130 * 1024, false, 'KB'],
  [5 * 1024 * 1024, false, 'KB'],

  [NaN, false, 'impossible size'],
  [-1, false, 'impossible size'],
  [Infinity, false, 'impossible size']
];

for (const [bytes, shouldPass, why] of WEIGHT_CASES) {
  let verdict;
  try {
    verdict = photoWeightProblem(bytes, 'sample');
  } catch (err) {
    photoCaseFailures++;
    problems.push(`photo weight     ${why ?? bytes}: the check threw (${err?.message ?? 'unknown error'}) - it must never throw`);
    continue;
  }
  if (shouldPass) {
    if (verdict === null) continue;
    photoCaseFailures++;
    problems.push(`photo weight     rejected ${bytes} bytes: ${verdict}`);
    continue;
  }
  if (typeof verdict !== 'string' || !verdict.trim()) {
    photoCaseFailures++;
    problems.push(`photo weight     accepted ${bytes} bytes - a file this rule cannot weigh is a finding, not a pass`);
    continue;
  }
  if (why && !verdict.includes(why.split(' - ')[0])) {
    photoCaseFailures++;
    problems.push(`photo weight     ${why}: rejected, but not for the right reason: ${verdict}`);
  }
}

/*
 * The file-reading half, on the two paths that can reach it without a photograph
 * being on disk. Both are rejected before any stat, which is what proves the
 * containment check is load-bearing and not decorative: the weight rule must not
 * become a way to read a file outside public/assets/photos/.
 */
for (const [label, value, mustMention] of [
  ['a path that walks out of the photo directory', '/assets/photos/../css/base.css', 'walk out'],
  ['a value that is not a path', 42, 'path string'],
  ['a path outside the photo directory entirely', '/assets/css/base.css', 'path string']
]) {
  const verdict = photoTooHeavy(value);
  if (typeof verdict === 'string' && verdict.includes(mustMention)) continue;
  photoCaseFailures++;
  problems.push(`photo weight     ${label} was not refused: ${verdict ?? 'accepted'}`);
}

/*
 * The cases that are about the reference rather than the pixels: absence, a file
 * that is not there, and a path that leaves the photo directory. All three go
 * through photoDimensionsProblem() itself, because that is the only function a
 * menu item actually travels through - and the second and third prove the
 * file-reading half reports rather than passes, without a file ever being
 * created. photoProblem() has already turned both bad paths away before a menu
 * item gets this far; they are here because this function is a layer of its own
 * and a layer that only behaves when something in front of it behaves is not a
 * layer.
 */
for (const [label, value, shouldPass, mustMention] of [
  ['no photo key at all', undefined, true],
  ['an explicit null', null, true],
  ['a photo path this repository does not contain', '/assets/photos/lint-self-test-absent-v1.webp', false, 'could not be read'],
  ['a path that walks out of the photo directory', '/assets/photos/../css/base.css', false, 'walk out'],
  ['a path outside the photo directory entirely', '/assets/css/base.css', false, 'under /assets/photos/'],
  ['a value that is not a path', 42, false, 'path string'],
  ['an empty string', '', false, 'empty string']
]) {
  let verdict;
  try {
    verdict = photoDimensionsProblem(value);
  } catch (err) {
    photoCaseFailures++;
    problems.push(`photo size       ${label}: the check threw (${err?.message ?? 'unknown error'}) - it must never throw`);
    continue;
  }
  if (shouldPass === (verdict === null) && (!mustMention || (verdict ?? '').includes(mustMention))) continue;
  photoCaseFailures++;
  problems.push(
    `photo size       ${shouldPass ? 'rejected' : 'accepted'} ${label}` +
      (verdict ? ` - ${verdict}` : '')
  );
}

/*
 * The table above drives the pure half of the rule. The half a menu item goes
 * through has to be the one reading those bytes, or the size rule could stay in
 * the file while the check that applies it was quietly unwired - and then every
 * photograph this product ever serves would go unmeasured. One line of this
 * file's own source is the honest way to hold that, and it is the same technique
 * scripts/e2e.js uses when it lifts itemFigure() out of the served guest.js.
 */
const lintSource = readFileSync(fileURLToPath(import.meta.url), 'utf8');
if (!/const why = photoBytesProblem\(buf,/.test(lintSource)) {
  photoCaseFailures++;
  problems.push(
    'photo size       photoDimensionsProblem() no longer reads the header bytes it validates - the size rule is not wired to the menu'
  );
}

/*
 * The same trick for the two rules this batch added, because a rule that sits in
 * the file and is never called is the quietest way to ship one: it reads as
 * coverage in review and checks nothing at all. One line of the source is the
 * honest way to hold it, and the reference has to be a call the item loop makes,
 * not merely a definition.
 */
for (const [label, needle] of [
  ['the byte ceiling', /const heavyWhy = photoTooHeavy\(item\.photo\);/],
  ['the unreferenced-file sweep', /const orphaned = photoFilesOnDisk\.filter\(\(f\) => !referencedPhotos\.has\(f\)\)/]
]) {
  if (lintSource.includes(needle.source)) continue;
  photoCaseFailures++;
  problems.push(
    `photo lint       ${label} is defined but nothing in the menu path calls it - the rule is not wired to the data`
  );
}

/*
 * The positive half of the existence check cannot be proven here, and that is
 * stated rather than faked: this repository has no meal photograph, so there is
 * no file that /assets/photos/ resolves to. The first real photograph lands with
 * that photo_stage first; until then the "missing photo" branch has only ever run
 * against paths that do not exist, which is why its failure message says what to
 * do rather than merely reporting the gap.
 */
const photosOnFile = (() => {
  try {
    return readdirSync(join(PUBLIC_DIR, 'assets', 'photos')).filter((f) => f.endsWith('.webp')).length;
  } catch {
    return 0;
  }
})();
const photoRefs = (menu.items ?? []).filter((i) => 'photo' in i && i.photo != null).length;

/*
 * The Amharic character rule, driven by its own table.
 *
 * The whole point of amNameProblem() is that it rejects one specific string that
 * was really in this repository's data, so the honest way to hold it is to write
 * that string down here and require it to still be refused. A character class
 * that quietly widens - a `.*` typed into the allowed set, a `\uXXXX` range that
 * swallowed its own terminator - fails here rather than in front of a guest.
 *
 * The rejected values are the ones a transliteration or a bad conversion actually
 * produces: a codepoint from a neighbouring script, a Latin letter left in by a
 * copy-paste, a zero-width joiner, a control character, and a lone replacement
 * character standing where a lost byte was. The accepted values are the real
 * inventory of this venue's names: Ethiopic syllables and numerals, digits,
 * spaces, and the punctuation an Amharic name actually uses.
 */
const AM_NAME_CASES = [
  // [value, should be accepted, why this case is in the table]
  ['\u1235\u1273\u12ED\u120D \u1353\u12DD\u12DB', true, 'item 46 as it now reads: Ethiopic throughout'],
  ['\u1353\u12DD\u12DB\u1293 \u135D\u1235\u1274', true, 'the same word for pizza beside another Ethiopic word'],
  ['\u1361\u1362\u1363\u1364\u1365 \u1219\u1325', true, 'Ethiopic numerals and the Ethiopic question mark'],
  ['\u1382\u1385\u1395\u1397', true, 'Ethiopic Supplement, a real block a name may use'],
  ['\u2D80\u2D8E\u2DA0\u2DA1', true, 'Ethiopic Extended, likewise'],
  ['\uAB01\uAB04\uAB11\uAB13', true, 'Ethiopic Extended-A, likewise'],
  ['\u1353\u12DD\u12DB 1/2', true, 'digits and a slash, which a name may carry'],
  ['\u1353\u12DD\u12DB - 500', true, 'a hyphen and digits beside Ethiopic'],
  ['\u1353\u12DD\u12DB\u00A0\u2009\u1235', true, 'no-break and thin spaces, which a line break is not'],
  ['\u12A0\u1265\u122D\u122D', true, 'lone Ethiopic, no space needed'],

  ['\u1A39\u1355\u134D \u1235\u1273\u12ED\u120D', false, 'the real one: U+1A39 is not Ethiopic and is in no Ethiopic font'],
  ['Pizza', false, 'a Latin word left in the Amharic field by a copy-paste'],
  ['\u1353\u12DD\u12DB\u200B', false, 'a zero-width space, which renders as nothing and breaks nothing'],
  ['\u1353\u12DD\u12DB\t', false, 'a tab'],
  ['\u1353\u12DD\u12DB\u200D', false, 'a zero-width joiner with nothing to join'],
  ['\u1353\u12DD\u12DB\ufffd', false, 'a replacement character standing where a lost byte was'],
  ['\u1353\u12DD\u12DB\u0007', false, 'a control character'],
  ['\u1353\u12DD\u12DB\u0416', false, 'a Cyrillic letter: a homoglyph that looks like Ethiopic'],
  ['\u4E2D\u5348', false, 'a dish name typed in Chinese by an IME in the wrong field'],
  ['\u1353\u12DD\u12DB\n', false, 'a newline in the middle of a name'],

  [undefined, true, 'no name at all is missing-language territory, not this rule'],
  [null, true, 'and so is an explicit null'],
  [42, true, 'and so is a non-string, which requireLangs() reports in its own words']
];

let amCaseFailures = 0;
for (const [value, shouldPass, why] of AM_NAME_CASES) {
  const why2 = amNameProblem(value);
  if ((why2 === null) === shouldPass) continue;
  amCaseFailures++;
  problems.push(
    `am name rule     ${shouldPass ? 'rejected' : 'accepted'} ${JSON.stringify(value) ?? String(value)} - ${why}`
  );
}

const featuredOnes = (menu.items ?? []).filter((i) => i.featured === true);
console.log(`\n  Languages: ${langs.join(', ')}`);
console.log(`  Scanned ${served} served files for external hosts`);
console.log(`  Item names required in: ${nameLangs.join(', ')}`);
console.log(`  Descriptions required in: ${descLangs.join(', ')} (others fall back)`);
console.log(`  Menu: ${(menu.items ?? []).length} items, ${(menu.categories ?? []).length} categories`);
console.log(
  `  Photograph contract: ${photoRefs} item(s) reference a photo, ${photosOnFile} file(s) in public/assets/photos/`
);
const measured =
  `    every referenced photograph is measured: card 480x360 and large 1024x768, both 4:3, ` +
  `at most ${PHOTO_MAX_BYTES / 1024} KB each; the large photograph is derived from the card path ` +
  `(-lg.webp) and is not orphaned when its card photograph is referenced; `;
console.log(pack
  ? `${measured}the unreferenced-file sweep is skipped for this demo pack (--pack)`
  : `${measured}every file in the directory is checked against the ${orphaned.length === 0 ? 'menu' : `${orphaned.length} unreferenced file(s) found in`}`
);
console.log(`  Amharic names: checked against the Ethiopic blocks, digits, spaces and punctuation`);
console.log(`  Featured dishes: ${featuredOnes.length === 0
    ? 'none - the menu shows no hero card, which is valid'
    : featuredOnes.map((i) => `${i.id} (${i.name?.en})${i.photo ? '' : ' - no photo, so it is not drawn'}`).join(', ')}`);
if (photoRefs === 0 && photosOnFile === 0) {
  console.log('    no photographs yet, so every dish renders as a clean text row - that is');
  console.log('    valid, not a gap. Real photographs are still to come.');
} else if (photoRefs > 0) {
  /*
   * Only claim what was actually established. This line sits above the problem
   * list, so a run that has already found orphans would otherwise print
   * "nothing in the directory is unreferenced" directly above the complaint that
   * says otherwise - and a summary that contradicts the findings under it is worse
   * than no summary, because it is the line a person skims.
   */
  console.log(
    orphaned.length === 0
      ? `    one file per dish, and nothing in the directory is unreferenced.`
      : `    ${orphaned.length} file(s) in the directory are referenced by no dish - listed below.`
  );
}

if (missing.length === 0 && problems.length === 0) {
  if (pack) {
    console.log('\n  Pack is clean: every string present, no repeated words, every item priced\n');
    console.log('  and categorised, and every referenced photograph is a real local file.\n');
    console.log('  The unreferenced-file sweep was skipped for this demo pack (--pack).\n');
  } else {
    console.log('\n  data/ is clean: every string present in all four languages, no repeated\n');
    console.log('  words, no stray separators, every item priced and categorised, and every\n');
    console.log('  photograph that is referenced is a real local WebP file on disk, shaped for\n');
    console.log('  its frame, within the byte ceiling, with nothing unreferenced alongside.\n');
  }
  process.exit(0);
}

if (missing.length) {
  console.log(`\n  ${missing.length} missing translation(s):`);
  for (const p of missing) console.log(`    ${p}`);
}
if (problems.length) {
  console.log(`\n  ${problems.length} problem(s):`);
  for (const p of problems) console.log(`    ${p}`);
}
console.log('');
process.exit(1);
