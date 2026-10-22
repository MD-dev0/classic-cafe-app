/*
 * Point the menu at a folder of dish photographs.
 *
 *   node scripts/import-photos.js [folder] [--dry-run]
 *
 * The venue photographs a season of dishes, drops the JPGs in one folder, and
 * runs this. Each file is matched to a dish by name, converted to the one shape
 * public/assets/photos/ is contracted to hold, written under a versioned name,
 * and wired into data/menu.json. Anything the menu used to point at is deleted
 * afterwards if - and only if - nothing else still uses it.
 *
 * It is meant to be run again and again. The whole point is that a venue does
 * this monthly: next month there are eleven new files and the other eleven dishes
 * must come out of this untouched. So nothing here is a bulk operation. There is
 * no "regenerate every photo" switch, because the one time somebody wants that
 * they want a version bump on every photograph in the venue's menu at once, which
 * invalidates a year of guest caches and gets a new copy of every file pushed to
 * every phone that has ever opened the menu. Per-file, always.
 *
 * ---------------------------------------------------------------- matching
 *
 * The match is deliberately the simplest thing that could work and deliberately
 * nothing else: the filename with underscores read as spaces, compared to
 * name.en case-insensitively. "Beef_Burger.jpg" is "Beef Burger". Nothing is
 * fuzzy-matched, nothing is stemmed, nothing is scored, and there is no second
 * attempt with a different rule if the first one fails.
 *
 * That is a product decision, not a limitation. This script edits the file that
 * decides what a guest is shown, and every fuzzy matcher ever written has a
 * failure mode where two plausible candidates exist and it picks one. Picking
 * Sudan Full's photograph for Beef Tibs is not a bug a user reports and a venue
 * notices - it is a wrong dish photographed correctly, published silently, and
 * discovered by somebody eating it. So a file that does not match exactly one
 * dish stops the entire run, and nothing is written.
 *
 * A handful of names will not match by the rule - a dish called
 * "Spaghetti with Bolognese" is never going to be photographed as a file called
 * "Spaghetti Bolognese.jpg". Those are listed in ALIASES below rather than being
 * guessed at, so each one is a visible, reviewable statement about which
 * photograph belongs to which dish, made by a person and not by a heuristic.
 *
 * ---------------------------------------------------------------- output
 *
 * 256x192 4:3 lossy WebP at quality 78, centre cover crop. 256 px is the ceiling
 * scripts/lint-data.js enforces, and it is not arbitrary: the frame a dish
 * photograph lands in is 64x48 CSS px, and 192x144 is what a phone at 3x needs.
 * Everything larger is bytes a guest pays for in full and then loses to
 * object-fit: cover. The same reasoning is why there is one file per dish and no
 * srcset - a ladder of sizes is a filing system every venue maintains by hand
 * forever, for a 64px box.
 *
 * New photographs get a new version marker rather than overwriting the old name,
 * because everything under /assets/ is served `immutable` for a year. A re-shoot
 * published under the name a device already cached is a photograph the venue
 * cannot replace for a year, and nothing in the app would report it. So
 * shiro-v1.webp becomes shiro-v2.webp, and v1 goes away once the menu has let go
 * of it.
 *
 * Re-running with the same file and the same bytes is a no-op: the new encode is
 * compared against the one already on disk and, if they are identical, the dish is
 * left exactly as it is. That is what makes the script safe to run twice, or to
 * run when nothing changed, without filling the photo directory with v2, v3 and
 * v4 copies of the same picture.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync, unlinkSync, renameSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { DATA_DIR, ROOT, PUBLIC_DIR } from '../src/config.js';

/* The frame contract in scripts/lint-data.js, kept in step by hand rather than by
   import: that file's whole job is to be the place a venue looks to find out what
   a photograph is allowed to be, and having to read this file to understand that
   would make the rule less discoverable, not more. `npm run lint:data` is what
   catches the two ever drifting apart - it measures every file this writes. */
const PHOTO_DIR = join(PUBLIC_DIR, 'assets', 'photos');
const PHOTO_PREFIX = '/assets/photos/';
const PHOTO_WIDTH = 256;
const PHOTO_HEIGHT = 192;
const PHOTO_QUALITY = 78;

/* A photograph worth flagging in the summary even though the ceiling is far
   higher. At 256x192 this should never fire; if it does, the source was probably
   something with an alpha channel or an enormous flat area, and the venue wants to
   know before it ships rather than after. */
const REPORT_OVER_KB = 100;

/*
 * Filenames that do not reach their dish by the plain rule.
 *
 * Every entry here is a statement a person made about which photograph belongs to
 * which dish. Keys are the filename stem after underscores are read as spaces,
 * lowercased; values are the exact name.en they are meant to reach. If a value
 * here ever stops matching a real dish, the run stops and says so - an alias
 * pointing at a renamed dish is a mapping that needs a human, not a fallback.
 */
const ALIASES = new Map([
  /* Spelled "ful" in the shoot folder; the menu has always said "Full". */
  ['sudan ful', 'Sudan Full'],
  /* The dish is "Spaghetti with Bolognese" and the shoot file drops the "with". */
  ['spaghetti bolognese', 'Spaghetti with Bolognese'],
  /* The shoot file has the two halves the other way round from the dish name,
     which begins with its quantity: "1 Whole Chicken Roasted". */
  ['whole roasted chicken', '1 Whole Chicken Roasted']
]);

/* ------------------------------------------------- where the photographs are */

/*
 * The input folder, in the order a venue would expect to find it.
 *
 * An explicit argument always wins. Otherwise the folder inside the project is
 * tried first, and a sibling folder is the fallback - venues keep a shoot folder
 * next to the project far more often than inside it, because inside it would end
 * up in the deploy and the photo directory is the one place in this project with
 * a rights obligation attached.
 */
function resolveInputDir(argv) {
  const given = argv.find((a) => !a.startsWith('--'));
  if (given) return { dir: given, source: 'the command line' };
  const inside = join(ROOT, 'incoming-photos');
  if (existsSync(inside)) return { dir: inside, source: 'the project folder' };
  const sibling = join(ROOT, '..', 'incoming-photos');
  if (existsSync(sibling)) return { dir: sibling, source: 'the folder beside the project' };
  return { dir: inside, source: 'the project folder (which does not exist)' };
}

/** "Beef_Burger.jpg" -> "beef burger". The only normalisation the match rule has. */
function normaliseStem(filename) {
  return basename(filename, extname(filename))
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * The filename every dish's photograph is written under, minus the version.
 *
 * "1 Whole Chicken Roasted" has to become "whole-chicken-roasted-v2.webp" and not
 * "1-whole-chicken-roasted-v2.webp", because that is the name the dish has always
 * had - the leading quantity is part of how the guest orders it, not part of what
 * the photograph is called. So a leading numeric token is dropped, and only a
 * leading one: "7 Spice Coffee" files as "spice-coffee" and "Chicken 2 Pieces"
 * keeps its number.
 */
function slugify(name) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^\d+-/, '');
}

/**
 * The highest version marker already on disk for a slug, or 0 if there is none.
 *
 * Scanned from the directory rather than taken from the dish's current photo,
 * because those are different questions: a venue may have published shiro-v1,
 * deleted the photo key, and then hand-corrected to v4 in an earlier import run
 * whose files were later cleaned up by hand. Taking the maximum rather than the
 * item's own reference is what stops that history being overwritten.
 */
function highestVersionOnDisk(slug) {
  let highest = 0;
  const re = new RegExp(`^${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-v(\\d+)\\.webp$`, 'i');
  let names;
  try {
    names = readdirSync(PHOTO_DIR);
  } catch {
    return 0;
  }
  for (const f of names) {
    const m = f.match(re);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return highest;
}

/* -------------------------------------------------------------- the match */

/**
 * Which dish, if exactly one, a filename means.
 *
 * Returns a result object rather than a name so that "no match" and "two
 * matches" can be told apart from the caller's side - they need different
 * sentences, and "matched nothing" printed for a genuine ambiguity is how a
 * person ends up guessing.
 */
function resolveDish(stem, items) {
  const wanted = (ALIASES.get(stem) ?? stem).toLowerCase();
  const matches = items.filter((i) => String(i.name?.en ?? '').trim().toLowerCase() === wanted);
  if (matches.length === 1) return { item: matches[0], via: ALIASES.has(stem) ? 'alias' : 'exact name' };
  if (matches.length > 1) {
    return {
      ambiguous: true,
      why: `matches ${matches.length} dishes: ${matches.map((i) => `${i.id} ${i.name.en}`).join(', ')}`
    };
  }
  return {
    unmatched: true,
    why: `matches no dish on the menu${ALIASES.has(stem) ? ` (via the alias "${ALIASES.get(stem)}")` : ''}`
  };
}

/* ----------------------------------------------------------------- the run */

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const { dir: inputDir, source } = resolveInputDir(argv);

console.log(`\n  Reading photographs from ${inputDir} (${source})`);

let candidates;
try {
  candidates = readdirSync(inputDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(jpe?g)$/i.test(e.name))
    .map((e) => e.name)
    .sort();
} catch (err) {
  console.error(`\n  Cannot read ${inputDir}: ${err?.code ?? err?.message}\n`);
  process.exit(1);
}

if (candidates.length === 0) {
  console.log('  No .jpg or .jpeg files there. Nothing to do.\n');
  process.exit(0);
}

const menuPath = join(DATA_DIR, 'menu.json');
const menuRaw = readFileSync(menuPath, 'utf8');
const menu = JSON.parse(menuRaw);
const items = menu.items ?? [];

if (!existsSync(PHOTO_DIR)) mkdirSync(PHOTO_DIR, { recursive: true });

/*
 * Everything is resolved before anything is written.
 *
 * This is the important ordering in the file. Matching every photograph up front
 * means a folder with one file a person cannot place stops the run before a
 * single byte is written, rather than leaving nineteen correct photographs in
 * place and one wrong one to be discovered later. The alternative - skip what does
 * not match and import the rest - is the behaviour that makes a photo library
 * quietly incomplete, and an incomplete one is worse than a rejected one because
 * nothing about it looks broken.
 */
const plans = [];
const failures = [];
const claimedBy = new Map();

for (const file of candidates) {
  const stem = normaliseStem(file);
  const resolved = resolveDish(stem, items);
  if (resolved.unmatched) {
    failures.push(`${file} - ${resolved.why}`);
    continue;
  }
  if (resolved.ambiguous) {
    failures.push(`${file} - ${resolved.why}`);
    continue;
  }
  const item = resolved.item;
  const key = String(item.id);
  if (claimedBy.has(key)) {
    failures.push(
      `${file} and ${claimedBy.get(key)} both match item ${key} (${item.name.en}) - ` +
        'two files for one dish means one of them is wrong, and this will not pick between them'
    );
    claimedBy.set(key, `${claimedBy.get(key)} and ${file}`);
    continue;
  }
  claimedBy.set(key, file);
  plans.push({ file, item, via: resolved.via });
}

/* An alias that has stopped pointing at a real dish is a mapping that needs a
   person. It is worth its own sentence rather than a bare "no match". */
for (const [stem, target] of ALIASES) {
  const stillThere = items.some((i) => String(i.name?.en ?? '').trim().toLowerCase() === target.toLowerCase());
  if (!stillThere && candidates.some((f) => normaliseStem(f) === stem)) {
    failures.push(`ALIASES maps "${stem}" to "${target}", and no dish is called that any more`);
  }
}

if (failures.length) {
  console.error(`\n  ${failures.length} photograph(s) could not be matched to exactly one dish:\n`);
  for (const f of failures) console.error(`    ${f}`);
  console.error(
    '\n  Nothing has been written. Rename the file to the dish name (underscores\n' +
      '  are fine), or add a line to ALIASES in scripts/import-photos.js if the dish\n' +
      '  is genuinely called something else on the menu.\n'
  );
  process.exit(1);
}

console.log(`  ${plans.length} file(s) matched to exactly one dish each.\n`);

/* ------------------------------------------------------------- convert */

const results = [];
for (const plan of plans) {
  const src = join(inputDir, plan.file);
  const slug = slugify(plan.item.name.en);
  const buf = await sharp(src)
    /* Without this a phone photograph whose EXIF says "rotate me" is stored
       sideways and comes out sideways, which looks like a bad photograph rather
       than a missed header. */
    .rotate()
    .resize(PHOTO_WIDTH, PHOTO_HEIGHT, {
      /* Centre cover, not a pad and not a shrink: a phone photograph is not
         4:3, so something has to go, and object-fit: cover crops it again on the
         way into the frame anyway. Cropping here means the bytes are paid for
         once and the file is already the shape it will be shown at. */
      fit: 'cover',
      position: 'centre'
    })
    .webp({ quality: PHOTO_QUALITY })
    .toBuffer();

  const current = typeof plan.item.photo === 'string' ? plan.item.photo : null;
  const currentBytes = current?.startsWith(PHOTO_PREFIX)
    ? (() => {
        try {
          return readFileSync(join(PHOTO_DIR, current.slice(PHOTO_PREFIX.length)));
        } catch {
          return null;
        }
      })()
    : null;

  /* Byte-identical to what is already published: leave the dish entirely alone.
     This is what makes a second run a no-op rather than a v3 of the same picture. */
  if (currentBytes && Buffer.compare(currentBytes, buf) === 0) {
    results.push({ plan, slug, buf, unchanged: true, photo: current, previous: null });
    continue;
  }

  const version = highestVersionOnDisk(slug) + 1;
  const filename = `${slug}-v${version}.webp`;
  results.push({
    plan,
    slug,
    buf,
    unchanged: false,
    photo: `${PHOTO_PREFIX}${filename}`,
    previous: current
  });
}

/* --------------------------------------------------------------- report */

const changed = results.filter((r) => !r.unchanged);
const unchanged = results.filter((r) => r.unchanged);

console.log(`  ${PHOTO_WIDTH}x${PHOTO_HEIGHT} 4:3 WebP, quality ${PHOTO_QUALITY}, centre cover crop\n`);
for (const r of results) {
  const kb = (r.buf.length / 1024).toFixed(1);
  const flag = r.buf.length > REPORT_OVER_KB * 1024 ? '  <-- over ' + REPORT_OVER_KB + ' KB' : '';
  const srcKb = (statSync(join(inputDir, r.plan.file)).size / 1024).toFixed(0);
  console.log(
    `    ${r.plan.item.name.en.padEnd(26)} ${basename(r.plan.file).padEnd(28)} ` +
      `${srcKb.padStart(5)} KB -> ${kb.padStart(5)} KB  ${r.unchanged ? 'unchanged' : basename(r.photo)}` +
      `${r.plan.via === 'alias' ? '  (matched via ALIASES, not by name)' : ''}${flag}`
  );
}

/* ------------------------------------------------------------- publishing */

if (dryRun) {
  console.log('\n  --dry-run: nothing was written.\n');
  process.exit(0);
}

/* Photographs first, the menu second. If this stops halfway the menu still
   describes the old world and the extra files are orphans, which
   `npm run lint:data` reports as unreferenced and a person deletes. The reverse
   order can point the menu at a file that was never written. */
for (const r of changed) {
  writeFileSync(join(PHOTO_DIR, basename(r.photo)), r.buf);
}

for (const r of changed) {
  r.plan.item.photo = r.photo;
}

const serialised = JSON.stringify(menu, null, 2) + '\n';
if (serialised === menuRaw) {
  console.log('\n  The menu already said all of this. Nothing written.');
} else {
  /* Written to a temporary file and renamed, so an interrupted write cannot leave
     the venue with a half-written menu - the one file in this project that has no
     backup other than the one this script's sibling script takes. */
  const tmp = join(DATA_DIR, '.menu.json.importing');
  writeFileSync(tmp, serialised);
  renameSync(tmp, menuPath);
}

const referencedNow = new Set(
  items.map((i) => i.photo).filter((p) => typeof p === 'string' && p.startsWith(PHOTO_PREFIX))
    .map((p) => p.slice(PHOTO_PREFIX.length))
);

const deleted = [];
const kept = [];
for (const r of changed) {
  if (!r.previous || !r.previous.startsWith(PHOTO_PREFIX)) continue;
  const rel = r.previous.slice(PHOTO_PREFIX.length);
  /* The condition the brief asks for, stated as code rather than assumed: an old
     photograph is only removed when the menu has genuinely let go of it. Two
     dishes sharing one file is legal - the app sends no srcset and builds no
     derivatives, so a shared file is not a duplicate - and deleting it here
     would leave both dishes with a broken frame. */
  if (referencedNow.has(rel)) {
    kept.push(`${rel} (still used by another dish)`);
    continue;
  }
  try {
    unlinkSync(join(PHOTO_DIR, rel));
    deleted.push(rel);
  } catch (err) {
    console.error(`  Could not delete ${rel}: ${err?.code ?? err?.message}`);
  }
}

/* Files in the directory that nothing references and that this run did not just
   orphan. Reported, never deleted: they may be a photograph somebody added by hand
   for a dish they have not written yet, and this script did not put them there. */
const preExisting = new Set([
  ...results.map((r) => basename(r.photo)),
  ...deleted
]);
const foreign = readdirSync(PHOTO_DIR)
  .filter((f) => !referencedNow.has(f) && !preExisting.has(f));

console.log(
  `\n  ${changed.length} dish(es) updated, ${unchanged.length} already current, ${deleted.length} old file(s) deleted.`
);
if (kept.length) {
  console.log('  Kept, still used by another dish:');
  for (const k of kept) console.log(`    ${k}`);
}
if (deleted.length) {
  console.log('  Deleted:');
  for (const d of deleted) console.log(`    ${d}`);
}
if (foreign.length) {
  console.log(`  Also in the folder and referenced by nothing (not deleted - not ours to remove):`);
  for (const f of foreign) console.log(`    ${f}`);
}

const heavy = results.filter((r) => r.buf.length > REPORT_OVER_KB * 1024);
if (heavy.length) {
  console.log(`\n  ${heavy.length} photograph(s) over ${REPORT_OVER_KB} KB:`);
  for (const r of heavy) console.log(`    ${basename(r.photo)} - ${(r.buf.length / 1024).toFixed(1)} KB`);
}

console.log('\n  Now run:  npm run reseed    (to put them in the database)');
console.log('  Then run: npm run lint:data\n');