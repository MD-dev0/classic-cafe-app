/*
 * Regression check for Batch 11.1: staff narrow layout, Profile readability,
 * sound control. Proves the key fixes are present in source with no server,
 * no browser, and no new dependencies.
 *
 *   node scripts/check-staff-narrow.js
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const staffCss = readFileSync(join(ROOT, 'public', 'assets', 'css', 'staff.css'), 'utf8');
const staffJs = readFileSync(join(ROOT, 'public', 'assets', 'js', 'staff.js'), 'utf8');
const staffHtml = readFileSync(join(ROOT, 'public', 'staff.html'), 'utf8');

const fails = [];
function check(name, cond) {
  if (!cond) fails.push(name);
}

// 1. Bottom nav sits at the bottom on narrow: top: auto cancels the sticky top:0.
check('apptabs narrow rule uses top: auto', /position:\s*fixed;\s*\n\s*top:\s*auto/.test(staffCss));
check('lanes narrow padding uses safe-area max', /padding-bottom:\s*max\(78px,\s*env\(safe-area-inset-bottom,\s*0\)\)/.test(staffCss));

// 2. Speaker button in the header next to Profile.
check('speaker button markup present', staffHtml.includes('id="sheadSound"'));
check('speaker CSS keeps fixed size', staffCss.includes('#sheadSound { flex: 0 0 auto; }'));

// 3. Sound: localStorage-persisted, off by default, chime gated, chimed set.
check('soundLoad helper present', staffJs.includes('function soundLoad()'));
check('soundSave helper present', staffJs.includes('function soundSave('));
check('toggleSound helper present', staffJs.includes('function toggleSound(on)'));
check('soundOn loaded from localStorage', staffJs.includes('state.soundOn = soundLoad()'));
check('chime gated on soundOn', /state\.soundOn && state\.fresh/.test(staffJs));
check('chimed set prevents double announce', staffJs.includes('chimed: new Set()'));
check('chimed guards fresh chime', /state\.chimed\.has\(id\)/.test(staffJs));

// 4. Profile labels painted from copy.
check('paintProfile present', staffJs.includes('function paintProfile()'));
check('language label painted', staffJs.includes("i18n.t('staff.language')"));
check('chime label painted', staffJs.includes("i18n.t('staff.chime')"));
check('test sound painted', staffJs.includes("i18n.t('staff.testSound')"));
check('sign out painted', staffJs.includes("i18n.t('staff.signOut')"));

console.log(`\n  check-staff-narrow: ${fails.length === 0 ? 'ok' : fails.length + ' failure(s)'}`);
for (const f of fails) console.log(`    FAIL  ${f}`);
if (fails.length) process.exit(1);
