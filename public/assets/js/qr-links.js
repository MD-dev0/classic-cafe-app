/*
 * The exact URL a printed QR card encodes.
 *
 * A card is scanned by a guest's phone on the published public site, not on the
 * staff server that drew the sheet. It therefore carries the public site's own
 * query form, BASE/?t=T6, and never a staff-server route such as /t/T6.
 *
 * The server keeps /t/T6 as a redirect for cards printed before this change
 * (server.js), but a new card must not depend on that route existing.
 *
 * BASE is the venue's public origin from qr.baseUrl. A trailing slash is
 * removed so the result is exactly BASE/?t=ID, with no double slash.
 */
export function cardTarget(base, loc) {
  const origin = String(base ?? '').trim().replace(/\/+$/, '');
  const id = String(loc?.id ?? '').trim();
  if (!origin || !id) return '';
  const key = loc?.kind === 'room' ? 'room' : 't';
  return `${origin}/?${key}=${encodeURIComponent(id)}`;
}
