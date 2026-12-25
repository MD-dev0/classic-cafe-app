import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runInNewContext } from 'node:vm';
import { PUBLIC_DIR } from './config.js';

/*
 * The staff Menu tab used to show placeholders for the Classic Café demo pack:
 * menu.json carries no `photo`/`image_url` fields, while the guest menu renders
 * the photos from public/guest-site/menu-data.js. This module reads that same
 * built mapping and exposes it through the existing staff menu payload, without
 * writing to DATA_DIR, menu.json or MENU_ITEMS.
 *
 * Matching is deliberately strict:
 *   1. exact canonical slug of the English dish name against the guest slug
 *   2. exact (trimmed, case-insensitive) English dish name
 *   3. one of the seven owner-approved spelling aliases below
 * Anything else is unmatched and returns null so the UI keeps the neutral
 * placeholder rather than guessing a photograph.
 */

/* Owner-approved spelling corrections from menu-source.txt -> menu-data.js. */
export const GUEST_IMAGE_ALIASES = Object.freeze({
  frrf: 'firfir',
  'tbs-frrf': 'tibs-firfir',
  'quanta-frrf': 'quanta-firfir',
  'spreec-juice': 'spris-juice',
  'water-1-litter': 'water-1-liter',
  'ambo-mineral-mater': 'ambo-mineral-water',
  'mozzarell-cheese': 'mozzarella-cheese'
});

const EMPTY_INDEX = Object.freeze({ bySlug: new Map(), byName: new Map(), items: [] });

/** The guest menu's slug rule, kept identical to api.js publicMenuSlug(). */
export function canonicalSlug(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Read the English dish name from the menu's language map or plain string. */
export function menuItemName(name) {
  if (typeof name === 'string') return name.trim();
  if (!name || typeof name !== 'object') return '';
  if (typeof name.en === 'string' && name.en.trim()) return name.en.trim();
  for (const value of Object.values(name)) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  if (rel === '') return true;
  const lower = rel.toLowerCase();
  return !isAbsolute(rel) && lower !== '..' && !lower.startsWith(`..${sep}`);
}

/**
 * Turn the guest menu's relative image path ("images/ai/pizza.jpg") into the
 * public URL this server already serves ("/images/ai/pizza.jpg"), but only
 * when the file is really there. A missing or malformed path stays null.
 */
export function guestImageUrl(rawImage, { publicDir = PUBLIC_DIR } = {}) {
  if (typeof rawImage !== 'string') return null;
  const raw = rawImage.trim().replace(/\\/g, '/');
  if (!raw || !raw.startsWith('images/') || raw.includes('..') || raw.includes('\0')) return null;
  const siteDir = resolve(publicDir, 'guest-site');
  const full = resolve(siteDir, raw);
  if (!isInside(siteDir, full)) return null;
  try {
    if (!existsSync(full) || !statSync(full).isFile()) return null;
  } catch {
    return null;
  }
  return `/${raw}`;
}

/** Parse the generated guest menu-data.js without giving it any globals. */
export function parseGuestMenuItems(text) {
  const data = runInNewContext(`${text}\n;menuData;`, {}, { timeout: 1000 });
  if (!data || !Array.isArray(data.items)) throw new Error('guest menu-data.js has no items array');
  return data.items;
}

/** Build lookup maps from guest items. Each entry keeps its raw and app URL. */
export function buildGuestImageIndex(guestItems, { publicDir = PUBLIC_DIR } = {}) {
  const bySlug = new Map();
  const byName = new Map();
  const items = [];
  for (const raw of guestItems ?? []) {
    const name = menuItemName(raw?.name);
    const slug = raw?.slug ? String(raw.slug) : canonicalSlug(name);
    if (!name || !slug) continue;
    const entry = {
      name,
      slug,
      image: typeof raw.image === 'string' ? raw.image : null,
      imageUrl: guestImageUrl(raw.image, { publicDir })
    };
    items.push(entry);
    if (!bySlug.has(slug)) bySlug.set(slug, entry);
    const nameKey = name.trim().toLowerCase();
    if (!byName.has(nameKey)) byName.set(nameKey, entry);
  }
  return { bySlug, byName, items };
}

let cachedIndex = { file: null, mtimeMs: 0, index: EMPTY_INDEX };

/** Load (and cache by mtime) the guest image index from the built site. */
export function loadGuestImageIndex({ publicDir = PUBLIC_DIR, file = join(publicDir, 'guest-site', 'menu-data.js') } = {}) {
  let mtimeMs;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return EMPTY_INDEX;
  }
  if (cachedIndex.file === file && cachedIndex.mtimeMs === mtimeMs && cachedIndex.index !== EMPTY_INDEX) {
    return cachedIndex.index;
  }
  try {
    const items = parseGuestMenuItems(readFileSync(file, 'utf8'));
    const index = buildGuestImageIndex(items, { publicDir });
    cachedIndex = { file, mtimeMs, index };
    return index;
  } catch {
    return EMPTY_INDEX;
  }
}

/**
 * Resolve one menu item name to a guest menu item. Returns null when there is
 * no exact slug/name/alias match; a matched guest item may still have no image.
 */
export function findGuestImage(index, name) {
  const text = menuItemName(name);
  if (!text || !index) return null;
  const slug = canonicalSlug(text);
  let entry = index.bySlug.get(slug);
  let via = 'slug';
  if (!entry) {
    entry = index.byName.get(text.toLowerCase());
    via = 'name';
  }
  if (!entry) {
    const alias = GUEST_IMAGE_ALIASES[slug];
    if (alias) {
      entry = index.bySlug.get(alias);
      via = 'alias';
    }
  }
  if (!entry) return null;
  return { ...entry, via };
}

/**
 * Return a copy of menu items with `image_url` filled from the guest mapping
 * only where the item has no explicit photo. An explicit menu photo / manager
 * upload always wins, and the source item is never mutated.
 */
export function withGuestMenuImages(items, index = loadGuestImageIndex()) {
  return (items ?? []).map((item) => {
    const explicit = typeof item.image_url === 'string' ? item.image_url.trim() : '';
    if (explicit) return { ...item, image_url: explicit };
    const guest = findGuestImage(index, item.name);
    return { ...item, image_url: guest?.imageUrl ?? null };
  });
}

/**
 * Report every menu item as matched to a guest photo or unmatched, for tests
 * and for the Phase 4 mapping audit. Unmatched includes both "guest menu has
 * no photo for this dish" and "no exact guest item".
 */
export function menuImageReport(items, index = loadGuestImageIndex()) {
  const matched = [];
  const unmatched = [];
  for (const item of items ?? []) {
    const name = menuItemName(item.name);
    const guest = findGuestImage(index, item.name);
    if (guest?.imageUrl) {
      matched.push({
        id: item.id,
        name,
        guestName: guest.name,
        guestSlug: guest.slug,
        imageUrl: guest.imageUrl,
        via: guest.via
      });
    } else {
      unmatched.push({
        id: item.id,
        name,
        reason: guest ? 'guest menu has no image' : 'no exact guest menu match',
        guestSlug: guest?.slug ?? null
      });
    }
  }
  return { total: (items ?? []).length, matched, unmatched };
}
