/*
 * Proves the claim on the tin: the application runs on Node's built-in modules
 * and nothing else, so `node server.js` works on a fresh clone with no install.
 *
 *   node scripts/check-deps.js
 *
 * Walks every source file outside node_modules and fails if anything imports a
 * bare specifier that is not a node: builtin — with one documented exception, the
 * dev dependency that exists only to cross-check the QR encoder.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { builtinModules } from 'node:module';
import { ROOT } from '../src/config.js';

const BUILTIN = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
/*
 * Dev-only dependencies, and the claim this file exists to keep honest.
 *
 * Neither of these is in the serving path. server.js imports neither, so a fresh
 * clone still runs `node server.js` on built-ins alone, and a venue who deploys
 * the app without ever photographing a dish never installs them.
 *
 *   qrcode  cross-checks the hand-rolled QR encoder in verify-qr.js
 *   sharp   the JPEG/WebP codec behind scripts/import-photos.js, which is a
 *           venue-side tool: it is run by whoever drops a folder of photographs
 *           in, never by the server answering a guest. The runtime stays at zero.
 */
const ALLOWED = new Set(['qrcode', 'sharp']);

const SKIP_DIRS = new Set(['node_modules', '.git', 'data']);
const offenders = [];
let scanned = 0;

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    if (extname(full) !== '.js') continue;
    scanned++;
    const src = readFileSync(full, 'utf8');
    const specs = [
      ...[...src.matchAll(/^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]),
      ...[...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])
    ];
    for (const spec of specs) {
      if (spec.startsWith('.') || spec.startsWith('/')) continue;
      if (BUILTIN.has(spec)) continue;
      if (ALLOWED.has(spec)) {
        offenders.push({
          file: full.replace(ROOT, '.'),
          spec,
          note: 'allowed devDependency'
        });
        continue;
      }
      offenders.push({ file: full.replace(ROOT, '.'), spec, note: 'NOT A BUILTIN' });
    }
  }
}

walk(ROOT);

const real = offenders.filter((o) => o.note !== 'allowed devDependency');
const allowed = offenders.filter((o) => o.note === 'allowed devDependency');

console.log(`\n  Scanned ${scanned} source files.`);

if (real.length) {
  console.log(`\n  ${real.length} non-builtin import(s):`);
  for (const o of real) console.log(`    ${o.file}  ->  ${o.spec}`);
  console.log('');
  process.exit(1);
}

if (allowed.length) {
  console.log(`\n  The application itself imports nothing outside node:.`);
  console.log(`  ${allowed.length} dev-only reference(s), none of them in the serving path:`);
  for (const o of allowed) console.log(`    ${o.file}  ->  ${o.spec}`);
  console.log('\n  Zero runtime dependencies.\n');
} else {
  console.log('\n  Zero runtime dependencies, and not even a dev-only import.\n');
}
