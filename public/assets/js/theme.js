/* Reads the venue's branding out of /api/config and applies it to the document.
 *
 * This is the whole re-skinning story in about forty lines: no colour, font or
 * logo is written into the stylesheets or the markup, so pointing the app at a
 * different config.json restyles the entire product — guest app, staff app and
 * printable QR sheet together.
 */

const FALLBACK = {
  chalk: '#eaede4', chalkDeep: '#dde2d6', paper: '#f6f7f2', ink: '#12242a',
  inkSoft: '#54676b', inkFaint: '#8a9a9c', line: '#cfd6c9', petrol: '#0b4a57',
  petrolDeep: '#06303a', petrolTint: '#e2edee', brass: '#b0802a', brassLight: '#ddbb6b',
  brassTint: '#f7efd9', jade: '#2c6b54', jadeTint: '#e3efe8', oxblood: '#7c1e2b',
  oxbloodTint: '#f6e6e7', onPetrol: '#f2f4ef', onBrass: '#241b08',
  /*
   * Two tokens the venue cannot override, on purpose: the legibility floors
   * for small text (--ink-mute) and for the boundary on controls
   * (--line-strong). They are absent from colours.* in config.json, so the
   * spread below keeps them whatever a venue's palette says - the same rule as
   * the fall-through below them, which is that a contrast floor is not brand.
   */
  inkMute: '#526568', lineStrong: '#6e8285'
};

const kebab = (s) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

export function applyTheme(config) {
  const colours = { ...FALLBACK, ...(config.colours ?? {}) };
  const root = document.documentElement;
  for (const [key, value] of Object.entries(colours)) {
    if (key.startsWith('_') || typeof value !== 'string') continue;
    root.style.setProperty(`--${kebab(key)}`, value);
  }
  if (config.type?.display) root.style.setProperty('--font-display', config.type.display);
  if (config.type?.body) root.style.setProperty('--font-body', config.type.body);

  // Relative luminance, so a venue can pick a light or dark palette and the
  // text on top of a filled plate stays readable without editing the CSS.
  const lum = (hex) => {
    const n = parseInt(hex.replace('#', ''), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const token of ['petrol', 'brass', 'jade', 'oxblood']) {
    if (!colours[token]) continue;
    const on = lum(colours[token]) > 0.42 ? '#241b08' : '#f2f4ef';
    root.style.setProperty(`--on-${kebab(token)}`, on);
  }

  document.title = config.brand?.name?.en ?? 'Menu';
  return colours;
}

/* ------------------------------------------------------------- logomark */

/**
 * The mark. config.brand.logo says which one to use; "mark" is the built-in
 * arch, and a venue with real artwork sets { type: 'image', src: '/assets/logo.svg' }
 * instead. Either way the choice is data.
 *
 * The arch is drawn from the building: the arched windows and doorways of the
 * old station, with the brass line of a painted name board across it.
 */
export function renderLogo(config, { size = 34, tone = 'petrol' } = {}) {
  const logo = config.brand?.logo ?? {};
  if (logo.type === 'image' && logo.src) {
    /*
     * Escaped like every other configured path in the app. A client replacing the
     * built-in mark with their own artwork file pastes this value straight out of
     * brand.logo.src in config.json, and a venue's config is not hardened input -
     * it is the one file that travels between clients. Interpolating it raw let a
     * stray quote break out of the attribute and inject markup into all four
     * pages, which is the same discipline item.image_url already gets.
     *
     * escapeHtml only touches & < > " ' and not a URL scheme, so a real path is
     * returned byte-for-byte unchanged and the logo behaves exactly as configured.
     */
    return `<img class="logo" src="${escapeHtml(logo.src)}" alt="${escapeHtml(config.brand?.name?.en ?? '')}" width="${size}" height="${size}">`;
  }
  const colour = `var(--${kebab(tone)})`;
  return `<svg class="logo" viewBox="0 0 32 40" width="${size}" height="${size * 1.25}" aria-hidden="true" focusable="false">
    <path d="M2 38V19C2 10.2 8.2 4 16 4s14 6.2 14 15v19" fill="none" stroke="${colour}" stroke-width="2.4" stroke-linecap="square"/>
    <path d="M2 25.5h28" stroke="var(--brass)" stroke-width="2"/>
    <path d="M13 38V31a3 3 0 0 1 6 0v7z" fill="var(--brass)"/>
  </svg>`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}
