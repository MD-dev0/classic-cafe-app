/*
 * Rebuilds the database from data/menu.json.
 *
 *   npm run reseed
 *
 * Use this after editing prices, availability, translations, section order or
 * anything else in the menu. The three tables from the brief are recreated
 * exactly as specified.
 *
 * Items the file no longer lists are removed, so replacing the menu does not
 * leave the old dishes on it. Past orders are never touched: an order is a
 * record of what somebody was served, and one that referenced a dish since taken
 * off the menu is reported as "Removed from menu" rather than being deleted.
 */
import { db, seed, readMenu } from '../src/db.js';

console.log('\n  Reseeding the menu from data/menu.json…');
const result = seed();
const menu = readMenu();

const offMenu = menu.items.filter((i) => !menu.categories.some((c) => c.id === i.category));
const badPrice = menu.items.filter((i) => !Number.isFinite(i.price) || i.price <= 0);
const withPhoto = menu.items.filter((i) => i.image_url);
const withBrief = menu.items.filter((i) => i.photoNote);
const withDiet = menu.items.filter((i) => i.diet);

console.log(`  ${result.items} items across ${result.categories} sections.`);
console.log(`  Unavailable today      : ${menu.items.filter((i) => !i.available).length}`);
console.log(`  With a photograph     : ${withPhoto.length}`);
console.log(`  With a private brief  : ${withBrief.length}`);
console.log(`  With a diet tag       : ${withDiet.length}`);

if (withPhoto.length === 0) {
  console.log('\n  No photographs yet, so every dish renders as a clean text row. That is');
  console.log('  deliberate: a guest is never shown a placeholder for a dish the venue has');
  console.log('  not yet photographed. Add a `photo` path in data/menu.json to switch on.');
}

if (offMenu.length) {
  console.warn(`\n  Warning: ${offMenu.length} item(s) reference a section that does not exist:`);
  for (const i of offMenu) console.warn(`    ${i.id} ${i.name.en} -> "${i.category}"`);
}
if (badPrice.length) {
  console.warn(`\n  Warning: ${badPrice.length} item(s) have an invalid price.`);
}

db.close();
console.log('\n  Done.\n');
