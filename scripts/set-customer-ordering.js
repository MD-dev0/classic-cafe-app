/*
 * Turn customer ordering off in the live config.
 *
 *   node scripts/set-customer-ordering.js
 *
 * Slice 3A needs the live data/config.json to say false explicitly, not merely
 * omit the key. This script is the safe way to do that on a machine where the
 * file must never be printed: it reads the file, changes one value, writes it
 * back, and prints only a short confirmation.
 *
 * It deliberately cannot turn ordering on. There is no flag or argument for
 * that: opening the guest endpoint is a later slice's decision, made in the
 * file by hand and checked against AGENTS.md rules 17 and 21.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../src/config.js';

const arg = String(process.argv[2] ?? '').trim().toLowerCase();
if (arg && arg !== 'off') {
  console.error('This script only turns customer ordering off. It cannot turn it on.');
  process.exit(1);
}

const path = join(DATA_DIR, 'config.json');
let config;
try {
  config = JSON.parse(readFileSync(path, 'utf8'));
} catch (err) {
  console.error(`Could not read ${path}: ${err.message}`);
  process.exit(1);
}

if (!config || typeof config !== 'object' || Array.isArray(config)) {
  console.error(`${path} is not a JSON object, so nothing was changed.`);
  process.exit(1);
}

if (config.service === null || typeof config.service !== 'object' || Array.isArray(config.service)) {
  config.service = {};
}

if (config.service.customerOrdering === false) {
  console.log('Customer ordering is already off.');
  process.exit(0);
}

config.service.customerOrdering = false;
writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
console.log('Customer ordering is off. The guest page has no cart and POST /api/orders refuses every caller.');
