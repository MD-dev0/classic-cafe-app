/*
 * Rewrites data/REVIEW-am.txt: the Amharic names a native speaker should check.
 * Reads the menu, so the counts and reasons cannot drift from the data.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../src/config.js';

const menu = JSON.parse(readFileSync(join(DATA_DIR, 'menu.json'), 'utf8'));
const sectionName = Object.fromEntries(menu.categories.map((c) => [c.id, c.name.en]));

/* Why each one is uncertain. Being specific matters: a reviewer who is told
   "check this" will wave it through, and one told "I think this word does not
   exist" will actually look. */
const UNSURE = {
  20: 'Tegabino is a regional spelling I am not certain of. May be Tegabino / Tegabino, and the Amharic may be a transliteration rather than a word.',
  32: '"Mohid" is chickpea, but the usual Amharic spelling may be Mohid, Mojid or Mohid - and whether a salad should be named after the legume at all is your call.',
  48: 'CHANGED at Stage 2A: the English was corrected from "Margarita" to "Margherita", and the Amharic transliteration changed with it to ማርጌሪታ. Please confirm that is how you want Margherita written - ማርጋሪታ is also in use for it.',
  53: '"Africana" is not a word I can place. Possibly Africana, Americana or African. Left unchanged on the owner\u0027s instruction. Please confirm the intended name before it goes on a printed menu.',
  76: '"Shishu" may be Shishu, Shisho or a house name. I have kept it as given rather than guessing.',
  82: 'CHANGED at Stage 2B: "Man Special" became "House Special" and the Amharic became the words for "of the house" and "special". Two things to confirm: whether that is the right way to say "house" for a restaurant, and whether "House Special" is specific enough alone - the English does not say what is in it.',
  83: 'Goulash is a meat stew. For fish it may have a different local name entirely - goulash may be the wrong word in English too.',
  86: '"Finger Fish" is ambiguous: breaded fish fingers, or a local species. The Amharic I used is a descriptive guess.',
  101: 'The English name is itself odd - a mini fruit punch called watermelon. The Amharic follows the English, so if the English changes this needs revisiting.',
  114: '"Milk Shake Juice" is three nouns at once. Either it is a milkshake and "Juice" is a misprint, or a juice that happens to be a milkshake. I have flagged it rather than choosing.',
  121: '"Watermelon Fruit" has no "Juice" suffix while its neighbours do, and sits in a juice section. May be a typo for Watermelon Juice, which already exists at a different price.',
  128: '"Spire Tea" may be a typo for Spice Tea, or Spire may be a brand. I have not guessed.',
  146: 'The Amharic is long and possibly clumsy. "Soft drink" in a bottle is normally just the brand name in Amharic menus, so you may prefer to shorten it.',
  155: '"Takeaway Packaging" in Amharic is uncertain. The word for takeaway and the word for packaging are both in play and I am not confident in the combination.',
  156: 'As item 155, for hot drinks.',
  158: 'As item 155, for food generally.',
  161: 'As item 155, for a specific drink. Four packaging lines may also be worth collapsing into one if the charge is always the same.'
};

const flagged = menu.items.filter((i) => i.id in UNSURE).sort((a, b) => a.id - b.id);
const missing = flagged.length === Object.keys(UNSURE).length
  ? null
  : Object.keys(UNSURE).map(Number).filter((id) => !menu.items.some((i) => i.id === id));

const lines = [
  'Amharic names for a native speaker to check',
  '='.repeat(62),
  '',
  `The menu has ${menu.items.length} items. ${flagged.length} of them need a second pair of`,
  'eyes. Everything not listed here uses standard Amharic dish names and I am',
  'confident in it: buna, shiro, kitfo, doro wat, beg wat, siga wat, firfr, tibs,',
  'gomen, misir wat, tej, telba, ambasha, baklava, and so on.',
  '',
  'Three of these were typos in the English and were corrected at Stage 2A on the',
  'owner\'s instruction: Margarita to Margherita (48), Sudan Ful to Sudan Full (7),',
  'and the capitalised "With" in item 17. Africana (53) and Spire Tea (128) were',
  'deliberately left alone and still need a decision.',
  '',
  'How to read a line:  id | English | my Amharic | why I am unsure',
  '',
  '-'.repeat(62),
  ''
];

for (const it of flagged) {
  lines.push(`  ${it.id}  ${sectionName[it.category]}`);
  lines.push(`      English : ${it.name.en}`);
  lines.push(`      Amharic : ${it.name.am}`);
  lines.push(`      Unsure  : ${UNSURE[it.id]}`);
  lines.push('');
}

lines.push('-'.repeat(62));
lines.push(`${flagged.length} to check, out of ${menu.items.length} items.`);
lines.push('');
lines.push('To correct one, edit its "am" in data/menu.json and run `npm run reseed`.');
lines.push('Then delete its line here, so the next person does not re-check it.');
lines.push('');

if (missing?.length) console.warn('  note: no such item for id(s) ' + missing.join(', '));

writeFileSync(join(DATA_DIR, 'REVIEW-am.txt'), lines.join('\n'));
console.log(`  wrote data/REVIEW-am.txt: ${flagged.length} of ${menu.items.length} items flagged`);
