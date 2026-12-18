# Site Inventory — Classic Cafe & Burger Zone menu

Read-only inventory of the guest-facing menu site in `..\site`, written 2026-12-14.
Sources reviewed: `README-site.md`, `index.html`, `styles.css`, `app.js`, `build.js`, `site.config.json` (plus `sw.js` for the service-worker section). No source file was modified.

**Sensitive values:** every phone number, address, map query, social handle and hours value is shown as `[HIDDEN]`. Templates use `<placeholder>` tokens only.

---

## 0. What the site is

A single static page for one venue. No framework, no runtime bundler, no npm packages, no web fonts, no external icon requests, no backend, no database, no login, no cart and no ordering. The menu is a curated, read-only list; the only interactive result of tapping a dish is a detail sheet.

- Guest flow: header → hero → search → category chips → dish cards/rows → optional detail sheet → footer contact/social.
- Data is baked into `menu-data.js` by `build.js`; `app.js` renders everything at load.
- Works from `file://`, but service workers and some storage APIs do not run there.
- Deployable as the `site` folder itself or the generated `dist/` folder.

| File | Role |
|---|---|
| `index.html` | Shell, static copy, inline theme boot script, SW registration. |
| `styles.css` | All styling, themes, layout, print, motion. |
| `app.js` | Rendering, search, chips, theme, sheet, lazy images, footer, SW reload guard. |
| `menu-data.js` | Generated data module; config is embedded here. |
| `build.js` | CSV/JSON → `menu-data.js`, asset stamping, SW versioning, `dist/`. |
| `sw.js` | Offline cache and update/reload handshake. |
| `site.config.json` | Human-edited business/config input; **not read at runtime**. |
| `logo.png`, `logo-192.png`, `logo-512.png` | Brand assets (optional logo is skipped by `dist`, but favicons/OG reference them). |
| `images/` | Item photos: `photos/`, `ai/`, and the root `images/` as a fallback. |
| `images/categories/` | Category-chip thumbnails. |
| `dist/` | Generated deployable copy, built through a validated staging folder. |

The page is fully client-rendered for menu content: with JavaScript disabled there is a styled hero, search box, the static “All” chip, an empty menu grid and a footer containing only the static “Powered by Synctect” text — but no dishes, generated category chips or contact details.

---

## 1. Page structure and visual design

### 1.1 Document order

The actual DOM order (top to bottom) is:

1. Skip link (`#menu`)
2. Sticky header
3. Hero
4. Search bar
5. Category chips
6. Menu grid (`<section id="menu">`)
7. Bottom sheet (hidden)
8. Back-to-top button
9. Footer
10. Scripts: `menu-data.js`, `app.js`, inline SW registration

Note: the brief lists chips before search; the implemented page puts **search before chips**. The search band and chip band are separate full-width bands, each with its own background, then the menu begins.

### 1.2 Header

- Sticky at `top: 0`, `z-index: 100`, full width, `border-bottom: 1px solid var(--border)`.
- Background: `var(--glass)` with `backdrop-filter: saturate(160%) blur(16px)` (and `-webkit-` prefix). If backdrop-filter is unsupported, it falls back to opaque `var(--surface)`.
- Inner row: `max-width: 960px` (`1100px` at ≥768px), centred, `padding: 10px 18px`, flex, `justify-content: space-between`, `gap: 16px`.
- Logo height 40px makes the bar about 60px tall.
- `.header.scrolled` (added after 10px of scroll) adds `box-shadow: var(--shadow)`. There is no hide-on-scroll transformation; the code sets `translateY(0)` in both states.
- Brand is an `<a href="#" aria-label="Classic Cafe & Burger Zone home">` with:
  - a 40×40 `logo.png` (`border-radius: 8px`, background `var(--border)`) that starts `display:none` and is shown by JS only if the logo exists;
  - a short wordmark “Classic Cafe” (20px / 800 / Georgia / −0.5px), hidden only below 340px;
  - a long wordmark “Classic Cafe & Burger Zone” (22px / 800 / Georgia / −0.5px), hidden by JS when a logo exists.
  - Without a logo and above 340px, both text wordmarks are visible side by side; only the short one is hidden on very narrow screens.
- Theme toggle: 44×44 button, `border-radius: 12px`, surface background, 1px border, 18px emoji icon. Icon is 🌙 before JS, then ☀️ in dark mode and 🌙 in light mode. `aria-label="Switch theme"`, `title="Switch theme"`, visually hidden text “Toggle dark mode”.
- Focus ring on the toggle: 3px solid `var(--gold)`, offset 2px.

### 1.3 Hero

- Full-width, centred, `padding: 72px 18px 60px`.
- Background: one soft radial glow, `radial-gradient(circle at 50% 30%, rgba(212,163,60,0.10), transparent 55%)` in dark; `rgba(185,131,29,0.08)` in light.
- Inner column: `max-width: 720px` (`1100px` at ≥768px).
- Optional circular logo: 112×112, `border-radius: 50%`, background `var(--border)`, `box-shadow: var(--shadow)`; starts hidden and is shown only if the logo exists.
- H1: “Classic Cafe & Burger Zone”, Georgia serif, `clamp(32px, 8vw, 52px)`, line-height 1.15, weight 700 (browser default), max-width 600px, centred, clamped to two lines, `overflow-wrap: normal`. Fixed 30px at ≤480px.
- Tagline: “Taste · Meet · Enjoy”, 18px, `var(--muted)`, letter-spacing 0.05em, 8px below.
- City: “Dire Dawa, Ethiopia”, 15px, `var(--muted)`, 22px below.
- CTA: “View Menu”, gold pill (14px 26px padding, 12px radius, 16px / 700, text colour `var(--bg)`, shadow `0 6px 16px var(--gold-weak)`), jumps to `#menu`. Active state scales to 0.97.
- Entrance polish: only when `<html>` has `js-ready`, the logo/h1/tagline/city/button animate with `fadeInUp 0.7s ease both`, delays 0.1 / 0.2 / 0.3 / 0.4s. The base state is fully visible, so a JS failure never hides the hero. The inline head script removes `js-ready`; `app.js` adds it after init.

### 1.4 “Banners”

There is **no announcement bar, promo banner, cookie banner, app-install banner or carousel**. The banner-like surfaces that do exist:

- the hero block with its gold radial glow;
- the conditional **“Today’s picks”** horizontal row (only when `picks.json` supplies slugs; no `picks.json` exists in this copy, so it is currently absent);
- the footer **Open now / Closed** pill;
- the optional **delivery-note** pill (empty in this copy, so hidden);
- the right-aligned “▶ swipe sideways” hint under the chips.

No offline/online banner is shown anywhere; the service worker works silently.

### 1.5 Search

- Full-width band: `padding: 16px 18px 10px`, background `var(--bg)`.
- Inner column: `max-width: 960px` (`1100px` at ≥768px), centred.
- Field: flex row, 48px high, 1px `var(--border)`, radius 12px, `var(--surface)`.
- Focus: the **container** gets `outline: 3px solid var(--gold); outline-offset: 2px` via `:focus-within`.
- 18×18 inline SVG magnifier, 14px left margin, `var(--muted)`, `pointer-events: none`.
- Input: transparent, no border/outline, 16px, padding 0 8px, `appearance: none`; native WebKit search cancel/decoration buttons are suppressed.
- Placeholder: “Search items…” at 80% opacity of `var(--muted)`.
- Custom clear button: 44×44, 24px “×”, radius 8px, hidden with the `hidden` attribute until there is text; hover adds a black tint (`rgba(0,0,0,0.12)` dark, `0.06` light). Focus ring gold, radius 4px.
- Count line below: 14px `var(--muted)`, margin-top 6px; text is `N item(s) found` or empty. It is **not** an `aria-live` region.
- Behaviour: case-insensitive substring match on `name` and `name_am` only (not category or description), no debounce, re-renders the grid on each input. Matching text is wrapped in `<mark>`. No matches shows `No items match "term".`; an empty menu shows `No items found.`. While searching, chips are deactivated and the underline is hidden; clearing restores the “All” chip and the full menu. Searching is entirely client-side over the in-memory `items` array.

### 1.6 Category chips

- Band: `padding: 8px 18px 2px`, background `var(--bg)`.
- Scroller: flex row, `gap: 10px`, horizontal overflow, hidden scrollbar, `scroll-snap-type: x mandatory`, `position: relative`, `padding: 0 18px 12px` (16px bottom at ≥768px), `-webkit-overflow-scrolling: touch`.
- Hint below: “▶ swipe sideways”, 12px, `var(--muted)`, right aligned, letter-spacing 0.04em, margins `0 18px 16px` (`20px` at ≥768px).
- Chip: fixed 86px wide, minimum 92px high, radius 14px, 1px border, `var(--surface)`, centred column, `gap: 6px`, padding `8px 6px 4px`, font 12.5px / 1.2, `flex: 0 0 auto`, `scroll-snap-align: start`.
- Chip media: 56×56 circle, `object-fit: cover`, `flex: none`, background `var(--border)`. If a category image is missing: 56×56 gold circle with the first letter, 18px / 700, text colour `var(--bg)`.
- Label: 12.5px, one line, centred, `max-width: 76px`, ellipsis, 2px top margin.
- Active chip: border `var(--red)`, halo `0 0 0 3px var(--red-glow)`, text `var(--red)`, label weight 700; placeholder circle becomes red with white text.
- Active marker: a 4px-high gold bar, radius 2px, absolutely positioned at `bottom: 10px` inside the scroller, animated with `transform 0.3s cubic-bezier(0.25,1,0.5,1), width 0.3s ease`.
- Structure: the static HTML contains only an “All” chip with an “A” placeholder (first-paint scaffolding). `app.js` replaces the whole scroller contents with: a text-only “All” chip, then one chip per main category. Chips are `role="tab"` inside `role="tablist"`; only the active chip is in the tab order after a selection. Enter/Space triggers a chip. There is no arrow-key tab navigation and no `aria-controls`/tabpanel pairing.
- Clicking a chip filters the menu to that category and scrolls the chip into view. “All” calls `renderAll()` (main categories + extras). Selecting a chip clears any search. There are no chips for `Extras`/`Take Away`.
- Scroll spy: on page scroll, the last `.cat-heading` whose `offsetTop <= scrollY + 60` determines the active chip; it updates classes and the underline but does not update `tabIndex` or scroll the chip into view.
- The underline is repositioned on window resize and when the active chip changes, but **not** on horizontal swipe of the chip strip, so it can drift during a swipe. When “Today’s picks” is present, the scroll-spy sees that heading but finds no matching chip.

### 1.7 Menu and dish cards

- Section: `max-width: 1100px`, centred, `padding: 0 16px 110px` (the large bottom padding clears the back-to-top and safe area).
- Grid: `gap: 12px`; 2 columns by default, 3 at ≥640px, 4 at ≥1024px. Cards stretch to equal height per row.
- Category heading: full-grid-width (`grid-column: 1 / -1`) h2, Georgia serif, 20px, `var(--muted)`, margins `24px 0 12px`, 6px bottom padding, 1px bottom border. The `Extras` heading gets an additional 1px top border, 10px top padding and 24px top margin.
- Ordering within a category: all picture cards first, then all picture-less text rows. Sold-out items are moved to the end of their category at build time.
- Picture card (`article.menu-card`):
  - `position: relative`, `var(--surface)`, 1px `var(--border)`, `border-radius: var(--radius)` (14px), `overflow: hidden`, flex column, `height: 100%`, `box-shadow: var(--shadow)`.
  - Media: `aspect-ratio: 4 / 3`, full width, overflow hidden, background `#221a18` (light `#efe5d8`). A skeleton shimmer sits behind until the image fades in.
  - Image: `object-fit: cover`, `width/height: 100%`, opacity 0 → 1 over 0.3s via `.loaded`; attributes `width="400" height="300"`, `loading="lazy"`, `decoding="async"`.
  - Body: 10px padding, flex column, fills remaining height.
  - Name: h3, Georgia serif, 14px / 600 / 1.4, `var(--text)`, 8px bottom margin, clamped to 2 lines.
  - Price: 16px / 800, `var(--gold)`, `margin-top: auto`, nowrap. The string is precomputed by the build (see §7).
  - No description, no “add”, no “+”, no quantity, no arrow. A `.card-arrow` rule exists in CSS but **no arrow markup is generated**.
- Text row (`div.menu-row`, for items with no picture):
  - full grid width, flex space-between, centred, `gap: 10px`, `padding: 8px 12px`, `min-height: 46px`, radius 10px, 1px border, `var(--surface)`, shadow, 8px bottom margin.
  - Name 15px / 700 Georgia; optional Amharic name 12px `var(--muted)` in the Ethiopic stack; price 15px / 800 gold, nowrap.
  - `role="button"`, `tabindex="0"`, Enter/Space activation. It opens the sheet only if the item has an image **or** a description. Items with neither are inert but still announce as buttons.
- Add-ons (`Take Away`; any extras category other than literal `Extras`):
  - vertical list, 6px gap; each row padded `8px 14px`, radius 10px, surface/border/shadow, name + optional Amharic on the left, gold price on the right. Not tappable.
- Extras: if the category name is exactly `Extras`, its items follow the same picture-card/picture-row rules as a normal category, but appear after all main categories.
- Press feedback: mousedown/touchstart adds `.pressed` (scale 0.98, deeper shadow) unless `perf-mode` is on; removed on mouseup/touchend/mouseleave. Disabled in reduced-motion/low-end mode.
- No hover lift, no favourites, no badges on picture cards.
- Item status from `status.json` (`available` / `low` / `soldout`) is present in the data and `soldout` adds a class, but **there is no CSS for `.soldout`, `.status-tag`, `.status-low` or `.status-soldout`**, and the “Running low”/“Sold out” strings built by `statusTag()` are never inserted. Availability is therefore invisible in the current UI.
- The `.reveal` class used by the scroll handler is never added to any generated element, so reveal-on-scroll does nothing.

### 1.8 Bottom sheet (item detail)

- Markup: `div.bottom-sheet#bottomSheet` with `hidden`, `role="dialog"`, `aria-modal="true"`, `aria-label="Item details"`.
- Presentation: fixed to the bottom, full width, `max-height: 85vh`, flex column, background `var(--bg)`, `z-index: 1000`, initial `transform: translateY(100%)`; `.sheet-open` on `<html>` slides it to 0 with `0.35s cubic-bezier(0.2,0,0,1)`.
- No max-width on desktop; it spans the viewport.
- Close button: 44×44 circle, surface, 1px border, 24px “×”, absolute `top: 12px; right: 14px`, `z-index: 5`, gold focus ring.
- Content: scrollable, `padding: 24px 18px 40px`.
- Optional media: full width, fixed 260px height, radius 18px, overflow hidden, background `#221a18` / `#efe5d8`, 16px bottom margin, shadow. Image is `object-fit: cover`, 400×400 attributes, lazy with the same fade/removal behaviour.
- Text block: h2 26px / 1.25 Georgia; optional Amharic 15px muted; optional “Signature item” chip only when `featured` is true (11px / 800, uppercase, 0.1em tracking, red text and 1px red border, 6px radius, 2px 8px padding); price 20px / 900 gold; optional full description 14px / 1.5 muted.
- Opening: delegated click on `.menu-card, .menu-row`; looks up the item by `slug + category`; opens if the item has an image or description. The sheet is filled via `innerHTML`, `hidden` is removed, and `.sheet-open` is added to `<html>`.
- Closing: only the close button (or a click whose target is the sheet element itself). There is **no Escape handler, no focus trap, no focus restore, no body-scroll lock and no backdrop element**. The CSS `.vignette` layer exists but the HTML has no `.vignette`, so the page is not dimmed.
- Because `hidden` is set immediately on close, there is no exit animation. Removing `hidden` and adding `.sheet-open` happen in the same task, so the slide-in may also be skipped in some browsers.
- The sheet is not opened from add-on rows.

### 1.9 Back-to-top

- Fixed, 40×40 gold circle, `var(--bg)` arrow “↑”, 20px, `right: 14px`, `z-index: 90`; bottom is `calc(16px + env(safe-area-inset-bottom))` inside an `@supports` block, otherwise unset.
- Hidden by default (opacity 0, `pointer-events: none`, translated 20px down).
- Appears only after scrolling more than `1.5 × innerHeight` **and** only while scrolling up; hides itself 2 seconds after the last qualifying scroll. Click smooth-scrolls to top.
- Active state scales to 0.92; gold focus ring.

### 1.10 Footer summary

A full-width `var(--surface)` band with a 1px top border, `padding: 24px 18px 34px` (plus safe-area bottom), and a centred flex column with 16px gaps, max-width 960px. Contents in order: brand (logo + name + tagline), action buttons, address line, hours line, open/closed pill, delivery pill, social icons, gold divider, credit line, “Powered by Synctect”. Full detail is in §4.

### 1.11 Theme, motion and performance modes

- Theme classes and `data-theme` are set on `<html>` by the inline head script before first paint; `cc-theme` in `localStorage` wins, otherwise `prefers-color-scheme`.
- The default `:root` palette is dark; `.light` overrides it. The `.dark` class exists only as state — there is no `.dark { … }` block.
- `?perf=on|off` forces performance mode; otherwise it turns on when `prefers-reduced-motion: reduce`, `navigator.hardwareConcurrency <= 4`, or `navigator.connection.saveData`. It disables `animation`, `transition`, `backdrop-filter` everywhere, but never layout or content.
- Reduced motion also sets `scroll-behavior: auto` and clamps all animation/transition durations to 0.01ms.
- Lazy images use an `IntersectionObserver` with `rootMargin: "200px"`; low-end mode bypasses the observer and loads immediately. Images fade in only when the browser has real pixels (`complete && naturalWidth > 0`).
- If an image fails, its `.card-media`/`.sheet-media` is removed, leaving a valid text card/row rather than a blank beige box.

### 1.12 Responsive breakpoints

| Condition | Effect |
|---|---|
| `max-width: 340px` | Hide the short header brand name. |
| `max-width: 480px` | Hero h1 fixed at 30px. |
| `min-width: 640px` | Menu grid 3 columns. |
| `min-width: 768px` | Header/search/hero inner max-width 1100px; larger chip paddings. |
| `min-width: 1024px` | Menu grid 4 columns. |
| `prefers-reduced-motion` | Disable smooth scroll, near-zero durations. |
| `@supports not (backdrop-filter)` | Opaque header instead of glass. |
| `@supports (bottom: env(...))` | Back-to-top respects the bottom safe area. |
| `@supports (padding: max(0px))` | Footer adds the bottom safe area. |
| `@media print` | Hide chrome; white menu with borders, no media, black prices. |

Print rules in detail: white background, black text; hide header, search, chips, back-to-top, sheet, entire footer, vignette and grain; hide card/sheet media; cards/rows/add-ons use white background, `#ccc` border, no shadow, `break-inside: avoid`; prices become black; links lose decoration/colour.

Z-index layers: `-2` background mesh, `-1` grain, `50` vignette, `90` back-to-top, `100` sticky header, `1000` bottom sheet, `9999` focused skip link.

---

## 2. Open-now badge and hours logic

### 2.1 Where the hours come from

The chain is build-time only:

1. `site.config.json` holds a `hours` array. This is the only human-edited source.
2. `build.js` reads it via `readOptionalJson` (missing file is normal; malformed JSON warns and falls back), requires a plain object, injects a `logo` boolean, and serialises the whole config into the generated `menu-data.js` as `menuData.config`.
3. `app.js` reads `menuData.config` at load. It **never fetches `site.config.json`**.
4. Therefore, editing `site.config.json` has no effect until `node build.js` is run (and `dist/` is rebuilt for the deployed copy).

Current source has one entry that covers every day. The actual values are `[HIDDEN]`; the shape is:

```json
{
  "hours": [
    { "days": "Monday, Tuesday", "open": "09:00", "close": "17:00" }
  ]
}
```

The example values above are illustrative, not the site's values.

- `days`: English full day names (`Sunday` … `Saturday`), separated by comma or slash. The parser splits on `/[,/]\s*/`. The literals `Daily` and `Every day` match any day. Matching is case-sensitive.
- `open` / `close`: 24-hour zero-padded `HH:MM` strings. They are compared as strings, so `9:00` would not behave like `09:00`.
- Entries missing `days`, `open` or `close` are dropped from the hours line and ignored by the badge.
- There is no timezone field, no holiday/closure list, no date exceptions, no “last order” time, and no overnight support.
- `status.json` is unrelated: it is per-item availability (`available` / `low` / `soldout`), not opening hours.

### 2.2 Footer hours line formatting

`renderFooterAddressHours()` maps each valid entry to:

```
<days> <open12> – <close12>
```

joined with `"; "` into one line, prefixed by a 20px clock icon. The separator is an en dash (U+2013). `time12()` converts `HH:MM` to `h:MM AM/PM`:

- `00:xx` → `12:xx AM`
- `09:05` → `9:05 AM`
- `12:00` → `12:00 PM`
- `21:30` → `9:30 PM`
- hour has no leading zero; minutes always two digits; seconds are ignored.

If there are no valid entries, the hours line is set to empty and `display:none`.

### 2.3 Open/closed computation

`renderOpenBadge()` runs once at page init (and again if `renderFooter()` is called). It does not update live.

```
if no cfg.hours or cfg.hours.length === 0:
    return                       # badge element stays empty, not hidden

# File:// test override only
tt = (protocol === "file:") ? query param testtime matching ^\d{2}:\d{2}$ : null

if tt:
    clock = today's UTC date at tt hours/minutes, 00 seconds
else:
    clock = new Date(now + 3 hours)     # shift so UTC getters read UTC+3

dayName = ["Sunday"…"Saturday"][clock.getUTCDay()]
timeStr = zero-padded HH:MM from clock.getUTC*()

open = false
for each entry with days, open, close:
    days = entry.days.split(/[,/]\s*/) and trim
    if dayName not in days and "Daily" not in days and "Every day" not in days:
        continue
    if entry.open <= timeStr < entry.close:
        open = true

badge.textContent = open ? "Open now" : "Closed"
badge.className = "footer-open-badge " + (open ? "open" : "closed")
```

Key properties:

- Timezone is hard-coded to **UTC+3** (Africa/Addis_Ababa, no DST). It does not use `Intl` or the device timezone; adding +3h and reading UTC getters is how it avoids device-local drift.
- The day boundary is the UTC+3 wall-clock day.
- Open interval is `[open, close)` — open exactly at opening time, closed exactly at closing time.
- Only the first matching entry needs to make `open` true; multiple entries are OR-ed.
- The badge text and classes are exactly `Open now` + `open`, or `Closed` + `closed`.
- Badge CSS: pill, `padding: 6px 12px`, radius 999px, 13px / 800 / 0.05em.
  - open: background `rgba(16,150,60,0.15)`, text `#2e8540`, border `rgba(16,150,60,0.35)`; light text `#2e7d46`.
  - closed: background `rgba(179,58,46,0.15)`, text `#b33a2e`, border `rgba(179,58,46,0.35)`; light text `#a03328`.
- If hours are missing, the element is left empty rather than hidden. Because `.footer-open-badge` still has its own padding and the footer has a 16px flex gap, this can leave a small blank gap/pill area.

### 2.4 Test override

- Only honoured on `file://`.
- Query parameter: `?testtime=HH:MM` (exactly two digits, colon, two digits).
- It builds “today’s UTC date at that wall time”, then the same UTC getters are used, so it acts as a UTC+3 wall clock for testing. Near midnight the weekday can come from the wrong date, because the override does not advance the date for the +3 shift.
- Online, the parameter is ignored; the real UTC+3 clock is used.

### 2.5 Edge cases to fix when reusing

- Overnight hours (e.g. close earlier than open, or `00:00`) can never be open; `timeStr < close` fails.
- “Mon–Fri” ranges and lowercase day names do not match; only full names, comma/slash lists, `Daily`, `Every day`.
- Badge is not recomputed at opening/closing time; it only changes on reload.
- Device clock skew or a wrong local system time shifts the result.
- No holiday closure, Ramadan/Eid hours, or temporary “closed now” override.
- Timezone is not configurable; a venue outside UTC+3 would be wrong.
- The badge does not hide when hours are removed without a rebuild (stale `menu-data.js`).

---

## 3. Design tokens

### 3.1 Theme mechanism

The head script runs before paint:

```js
var saved = localStorage.getItem('cc-theme');           // try/catch
var dark = (saved === 'dark' || saved === 'light')
  ? saved === 'dark'
  : matchMedia('(prefers-color-scheme: dark)').matches;
root.classList.toggle('dark', dark);
root.classList.toggle('light', !dark);
root.setAttribute('data-theme', dark ? 'dark' : 'light');
root.classList.remove('js-ready');
```

- Saved key: `cc-theme`, values `"dark"` / `"light"`.
- Default is the system preference; `:root` itself is the dark palette, so a blocked script still yields dark.
- The toggle writes the choice back to `localStorage` (try/catch).
- `<meta name="theme-color" content="#120b0a">` is static and **not** updated for light mode.
- There is no `color-scheme` declaration.
- The `--transition` token is defined but never used, so the theme swap itself is instantaneous; the transition property on cards/images etc. is separate.

### 3.2 Colour tokens

Dark is the default on `:root`; light is a `.light` override on `<html>`.

```css
:root {
  --bg: #120b0a;
  --surface: #1b1413;
  --text: #f5efe8;
  --muted: #b9a694;
  --red: #b33a2e;
  --red-glow: rgba(179, 58, 46, 0.35);
  --gold: #d4a33c;
  --gold-weak: rgba(212, 163, 60, 0.35);
  --glass: rgba(27, 20, 19, 0.96);
  --border: rgba(245, 239, 232, 0.08);
  --shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  --radius: 14px;
  --transition: color 0.4s ease, background-color 0.4s ease, border-color 0.4s ease;
}

.light {
  --bg: #faf6f0;
  --surface: #ffffff;
  --text: #2e221c;
  --muted: #6e5e54;
  --red: #a03328;
  --red-glow: rgba(160, 51, 40, 0.18);
  --gold: #b9831d;
  --gold-weak: rgba(185, 131, 29, 0.25);
  --glass: rgba(255, 255, 255, 0.96);
  --border: rgba(46, 34, 28, 0.09);
  --shadow: 0 8px 24px rgba(0, 0, 0, 0.08);
}
```

| Token | Dark | Light | Used for |
|---|---|---|---|
| `--bg` | `#120b0a` | `#faf6f0` | Page base, search/chip bands, sheet background, CTA/placeholder text, skip-link focus text |
| `--surface` | `#1b1413` | `#ffffff` | Cards, rows, add-ons, chips, search field, theme button, footer, header fallback |
| `--text` | `#f5efe8` | `#2e221c` | Body and primary text |
| `--muted` | `#b9a694` | `#6e5e54` | Taglines, city, secondary labels, icons, counts, hints, placeholders |
| `--red` | `#b33a2e` | `#a03328` | Active chip, featured tag, red accents |
| `--red-glow` | `rgba(179,58,46,0.35)` | `rgba(160,51,40,0.18)` | 3px active-chip halo; dark page glow |
| `--gold` | `#d4a33c` | `#b9831d` | Prices, CTA, chip underline, focus rings, divider, back-to-top |
| `--gold-weak` | `rgba(212,163,60,0.35)` | `rgba(185,131,29,0.25)` | CTA shadow; dark page glow |
| `--glass` | `rgba(27,20,19,0.96)` | `rgba(255,255,255,0.96)` | Sticky header |
| `--border` | `rgba(245,239,232,0.08)` | `rgba(46,34,28,0.09)` | Hairlines, image placeholder backgrounds |
| `--shadow` | `0 8px 24px rgba(0,0,0,0.45)` | `0 8px 24px rgba(0,0,0,0.08)` | Cards, rows, add-ons, header when scrolled, sheet media |
| `--radius` | `14px` | inherits `14px` | Menu card (other radii are literals; see §3.8) |
| `--transition` | colour/background/border 0.4s ease | inherits | Declared, currently unused |

Palette discipline: base + one ember red + one gold per theme, plus neutral success green only for the “open” badge. No other brand colours.

### 3.3 Hard-coded colours (not tokens)

| Where | Dark | Light |
|---|---|---|
| `meta[name=theme-color]` | `#120b0a` | same (not switched) |
| Hero radial glow | `rgba(212,163,60,0.10)` | `rgba(185,131,29,0.08)` |
| Page mesh override (`body::before`) | uses `--red-glow` / `--gold-weak` | `rgba(160,51,40,0.10)` + `rgba(185,131,29,0.12)` |
| Search-clear hover | `rgba(0,0,0,0.12)` | `rgba(0,0,0,0.06)` |
| Search `<mark>` | `rgba(212,163,60,0.35)` | same |
| Card / sheet media background | `#221a18` | `#efe5d8` |
| Skeleton shimmer | `#1f1614` → `#2a1e1b` → `#1f1614` | `#e8dcc9` → `#f3ead9` → `#e8dcc9` |
| Pressed shadow | `0 12px 32px rgba(0,0,0,0.55)` | `0 12px 32px rgba(0,0,0,0.12)` |
| Active chip placeholder text | `#fff` | `#fff` |
| Open badge | bg `rgba(16,150,60,0.15)`, text `#2e8540`, border `rgba(16,150,60,0.35)` | text `#2e7d46`, same bg/border |
| Closed badge | bg `rgba(179,58,46,0.15)`, text `#b33a2e`, border `rgba(179,58,46,0.35)` | text `#a03328` |
| Powered-by “Synctect” | `var(--gold)` | `#8a5a0f` |
| Vignette (element absent) | `radial-gradient(circle, transparent 40%, rgba(0,0,0,0.35) 100%)` | same |
| Film grain | inline SVG `feTurbulence`, layer opacity 0.5, rect opacity 0.12 | same |
| Print | `#fff` background, `#000` text, `#ccc` borders | same |

The skeleton declaration is `linear-gradient(90px, …)`; `90px` is not a valid gradient angle, so that declaration is dropped. The intended value is almost certainly `90deg`.

### 3.4 Fonts

No `@font-face`, no web-font requests, no icon font. Three stacks:

| Stack | Definition | Used by |
|---|---|---|
| Sans | `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif` | `html` (inherited by most UI), inputs, buttons, prices, labels, footer |
| Serif | `Georgia, 'Times New Roman', Times, serif` | Brand, short brand, hero brand/h1, category h2, card name, row name, sheet h2, footer name |
| Ethiopic | `"Noto Sans Ethiopic", "Nyala", system-ui, sans-serif` | Only `.name-am` (Amharic subtitle) and `.sheet-name-am` |

Global `line-height: 1.5`; body `font-size: 16px`. There is no Amharic fallback on the main name field — only on the separate `name_am` element.

### 3.5 Type scale (literals, no typography tokens)

| Element | Size / weight / line-height / special |
|---|---|
| `html`, `body` | 16px / 400 / 1.5 |
| Header brand | 22px / 800 / 1.5 / Georgia / −0.5px tracking |
| Header short brand | 20px / 800 / 1.5 / Georgia / −0.5px |
| Hero brand container | 24px / 800 / 1.5 / Georgia / −0.5px |
| Theme icon | 18px emoji |
| Hero h1 | `clamp(32px, 8vw, 52px)` / 700 / 1.15 / Georgia; 30px ≤480px; 2-line clamp |
| Hero tagline | 18px / 400 / 1.5 / 0.05em tracking |
| Hero city | 15px / 400 |
| Hero button | 16px / 700 |
| Search input | 16px / 400 |
| Search count | 14px |
| Chip label | 12.5px / 400 / 1.2; active label 700 |
| Chip placeholder letter | 18px / 700 |
| Chip scroll hint | 12px / 0.04em |
| Category heading | 20px / 700 (UA h2) / 1.5 / Georgia |
| Card name | 14px / 600 / 1.4 / Georgia; 2-line clamp |
| Card price | 16px / 800 / nowrap |
| Card arrow (unused) | 16px / 700 |
| Text-row name | 15px / 700 / Georgia |
| Amharic name | 12px / 400 / Ethiopic stack |
| Text-row price | 15px / 800 |
| Add-on name | 15px / 400 |
| Add-on price | 15px / 800 |
| Sheet h2 | 26px / 700 / 1.25 / Georgia |
| Sheet Amharic | 15px / 400 / 1.5 / Ethiopic stack |
| “Signature item” | 11px / 800 / uppercase / 0.1em |
| Sheet price | 20px / 900 |
| Sheet description | 14px / 400 / 1.5 |
| Back-to-top | 20px |
| Footer name | 20px / 800 / Georgia / −0.5px |
| Footer tagline | 14px / 400 / 0.05em |
| Footer buttons | 14px / 700 |
| Open/closed badge | 13px / 800 / 0.05em |
| Delivery line | 13px |
| Delivery pill | 12px / 800 / 0.05em |
| Footer address/hours line | 13px |
| Footer social icon button | 16px (SVG 20px) |
| Footer bottom / credit | 13px |
| Powered-by label | 12px |
| Powered-by name | 13px / 600 / 0.05em |

No responsive type scaling except the hero h1 clamp and its ≤480px override.

### 3.6 Spacing

There are **no spacing custom properties** and no documented spacing scale. All spacing is literal. The de-facto 2px grid in use is: `2, 4, 6, 8, 10, 12, 14, 16, 18, 22, 24, 26, 34, 40, 60, 72, 110` plus a few one-offs.

Component spacing that a reproduction must match:

| Component | Values |
|---|---|
| Header inner | padding `10px 18px`; gap 16; brand gap 12; max-width 960 (1100 ≥768) |
| Hero | padding `72px 18px 60px`; inner 720; brand bottom 14, gap 10; h1 bottom 10; tagline bottom 8; city bottom 22; button `14px 26px` |
| Search | band `16px 18px 10px`; field height 48; icon left 14; input `0 8px`; count top 6 |
| Chips | band `8px 18px 2px`; scroller gap 10, padding `0 18px 12px` (16 bottom ≥768); chip 86 wide × min 92 high, padding `8px 6px 4px`, gap 6; label top 2; hint `0 18px 16px` (20 ≥768) |
| Menu | `0 16px 110px`; grid gap 12; category heading `24px 0 12px`, bottom 6; extras heading top 10 |
| Card | body 10; name bottom 8; arrow top 6 |
| Text row | padding `8px 12px`; gap 10; min-height 46; bottom 8 |
| Add-on list | gap 6; item padding `8px 14px` |
| Sheet | content `24px 18px 40px`; media height 260, bottom 16; close top 12 / right 14; description `8px 0 14px` |
| Back-to-top | right 14; bottom `16px + safe area` |
| Footer | `24px 18px 34px` (+ safe area); column gap 16; brand gap 12; actions gap 10; social gap 10; divider `4px 0 6px`; powered gap 6, top 2 |

Global resets: `* { box-sizing: border-box; margin: 0; padding: 0; }`, `body { overflow-x: hidden; }`, `html { scroll-behavior: smooth; }`.

### 3.7 Radii

| Radius | Where |
|---|---|
| `2px` | `<mark>` highlight, chip underline |
| `4px` | Search-clear focus outline radius |
| `6px` | “Signature item”, powered-by link |
| `8px` | Header logo image, search-clear hover |
| `10px` | Text row, add-on item, footer action button |
| `12px` | Theme toggle, hero button, search field |
| `14px` | `--radius`: menu card; also the chip |
| `18px` | Sheet media |
| `50%` | Hero logo, chip thumb/placeholder, sheet close, back-to-top, footer logo, social buttons |
| `999px` | Open/closed badge, delivery pill |
| `0` | Bottom sheet, header, bands |

Focus outlines are 3px with 2px offset (4px radius only on the search-clear). There are no other radius tokens.

### 3.8 Shadows, borders and motion

Shadows:

- `--shadow`: `0 8px 24px rgba(0,0,0,0.45)` dark / `0 8px 24px rgba(0,0,0,0.08)` light.
- CTA: `0 6px 16px var(--gold-weak)`.
- Active chip: `0 0 0 3px var(--red-glow)`.
- Pressed: `0 12px 32px rgba(0,0,0,0.55)` dark / `0 12px 32px rgba(0,0,0,0.12)` light.
- Borders: always 1px `var(--border)` except the active chip (1px red) and open/closed badge (1px tinted).

Motion (all literals):

| Motion | Value |
|---|---|
| Hero entrance | `fadeInUp 0.7s ease both`; delays 0.1–0.4s |
| Card image / sheet image | opacity 0.3s ease |
| Card skeleton | `shimmer 1.6s infinite` |
| Chip underline | transform 0.3s `cubic-bezier(0.25,1,0.5,1)`; width 0.3s ease |
| Header | transform/box-shadow 0.2s ease |
| Pressed | transform/box-shadow 0.2s ease-out |
| Bottom sheet | transform 0.35s `cubic-bezier(0.2,0,0,1)` |
| Back-to-top | opacity/transform 0.3s ease; box-shadow 0.2s ease |
| Vignette (unused element) | opacity 0.4s ease |
| Reveal (unused class) | `fadeInUp 0.5s ease both` |
| `--transition` | declared 0.4s for colour/background/border, unused |

No parallax, no scroll-linked animations, no hover transforms on desktop cards.

---

## 4. Footer in detail

### 4.1 Layout and order

`footer.footer` → `.footer-inner` (max-width 960px, centred; flex column, gap 16px; text-align centre; `padding: 24px 18px 34px`, plus `env(safe-area-inset-bottom)` where supported).

DOM/render order:

1. `.footer-brand` — 72×72 circular logo (hidden until JS confirms it exists), `.footer-name`, `.footer-tagline`.
2. `.footer-actions` — Call / Telegram / Directions buttons, each conditional on config.
3. `.footer-address` — map-pin icon + text, hidden when empty.
4. `.footer-hours` — clock icon + formatted hours, hidden when empty.
5. `.footer-open-badge` — “Open now” / “Closed”, only when hours exist.
6. `.footer-delivery` — optional delivery-note pill, hidden when empty.
7. `.footer-social` — TikTok / Instagram / Facebook circles, only when handles exist.
8. `.footer-divider` — 1px gold line at 50% opacity, margins `4px 0 6px`.
9. `.footer-bottom` — credit line, normally hidden.
10. `.footer-powered` — “Powered by Synctect”, always rendered.

Empty containers (`.footer-actions`, empty badge, hidden credit) still participate as flex items, so sparse configs can produce extra 16px gaps.

### 4.2 Brand block

- Logo: 72×72, `border-radius: 50%`, `object-fit: cover`, background `var(--border)`, `display: block`. It is inline `display:none` in the HTML and shown by `renderFooterBrand()` only when `config.logo` is truthy. No text fallback inside the footer if the logo is absent — the name/tagline still show.
- Name: Georgia 20px / 800 / −0.5px, `var(--text)`. Comes from `cfg.name`; blank if absent.
- Tagline: 14px, `var(--muted)`, 0.05em tracking. Comes from `cfg.tagline`; blank if absent.

### 4.3 Action buttons

Each is `a.footer-btn` with a 20px inline SVG plus label, `min-height: 44px`, `min-width: 44px`, padding `0 18px`, 10px radius, surface/border, 14px / 700, text colour.

| Button | Condition | `href` pattern | Attributes |
|---|---|---|---|
| Call | `cfg.phone` | `tel:<phone>` | no `target`/`rel`; `aria-label="Call <phone>"` |
| Telegram | `cfg.telegram` | `https://t.me/<telegram>` | `target="_blank" rel="noopener"`; `aria-label="Telegram"` |
| Directions | `cfg.mapQuery` | `https://www.google.com/maps/search/?api=1&query=<encodeURIComponent(mapQuery)>` | `target="_blank" rel="noopener"`; `aria-label="Directions"` |

Directions appears **only** when `mapQuery` is non-empty; there is no fallback to the address. All actual values are `[HIDDEN]`.

### 4.4 Address and hours lines

- Both are `<span class="footer-line">` with a `.footer-line-icon` (20px) and `.footer-line-text`. The row is inline-flex, 13px, gap 8, muted icon, text colour `var(--text)`.
- Address is plain text, not a link.
- Hours formatting is in §2.2.
- Empty address/hours set `display:none`; no placeholder is shown.

### 4.5 Open/closed pill

Text and colours are in §2.3. It is a `<div>`, not a button, with an empty `textContent` and no class when hours are absent.

### 4.6 Delivery note

If `cfg.deliveryNote` is set, it renders as a `<span class="footer-delivery-pill">` inside `p#footerDelivery`: 12px / 800 / 0.05em, gold text, 1px gold border, 999px radius, `2px 10px` padding. Otherwise the paragraph is hidden. Actual value `[HIDDEN]`; it is empty in this copy.

### 4.7 Social links

Order is fixed: **TikTok, Instagram, Facebook**. Telegram is deliberately excluded here because it already appears as the Telegram action button.

Each is an `<a>` 44×44 circle, 1px border, surface background, centred 20px inline SVG, `target="_blank" rel="noopener"`, and `aria-label` equal to the platform name.

| Platform | Condition | `href` pattern |
|---|---|---|
| TikTok | `cfg.tiktok` | `https://tiktok.com/@<handle>` |
| Instagram | `cfg.instagram` | `https://instagram.com/<handle>` |
| Facebook | `cfg.facebook` | `https://facebook.com/<handle>` |

All handles are `[HIDDEN]`. The whole `.footer-social` row is hidden when no handles are set. Icons are inline path data (no icon font, no external request): feather-style stroked phone/send/map-pin/clock/instagram/facebook, and a filled simple-icons TikTok path. The TikTok SVG gets `fill="currentColor" stroke="none"` plus an inline style so the generic `fill:none` rule does not erase it.

### 4.8 Credit line

`#footerCredit` shows `Menu by Synctect` only when `cfg.credit === true` (strict boolean). Default/shipped value is `false`, so it is hidden. It is plain text, not a link, 13px muted. It sits inside `.footer-bottom`.

### 4.9 “Powered by Synctect” — exact behaviour

Static HTML, always in the footer:

```html
<div class="footer-powered">
  <span class="footer-powered-label">Powered by</span>
  <span class="footer-powered-name" id="footerPoweredName">Synctect</span>
</div>
```

Styles: inline-flex, centred, gap 6, top margin 2. Label 12px `var(--muted)`. Name 13px / 600 / 0.05em, `var(--gold)` dark, `#8a5a0f` light. The link variant has a 44×44 minimum tap area, 6px radius, and a 3px gold focus ring (light: `#8a5a0f`). Hidden in print.

`renderFooterPowered()` logic:

```js
var rawUrl = String(cfg.creditUrl || '');
var valid = rawUrl.indexOf('https://') === 0;
```

- If valid, `#footerPoweredName` becomes:

```html
<a class="footer-powered-link" href="<creditUrl, verbatim>"
   target="_blank" rel="noopener noreferrer"
   aria-label="Synctect website">Synctect</a>
```

- Otherwise it remains the plain text `Synctect`.

**Exact link target in this build: none.** `creditUrl` is empty in `site.config.json`, and there is no hard-coded Synctect URL anywhere in the code, so the shipped footer renders “Synctect” as unlinked text. The only accepted target is a value that starts exactly with lowercase `https://`; `http://`, `//`, relative paths, `mailto:` and uppercase `HTTPS://` are rejected. Validation is a prefix check, not URL parsing.

The visible text is always exactly “Powered by” + “Synctect”. The label is not a link. The powered block is not hidden when the credit is disabled.

### 4.10 Config field map (values hidden)

| Config key | Type | Shipped value | Footer effect |
|---|---|---|---|
| `name` | string | public brand copy (same as hero) | Footer name |
| `tagline` | string | public brand copy (same as hero) | Footer tagline |
| `city` | string | public brand copy (same as hero) | Hero only, not the footer |
| `phone` | string | `[HIDDEN]` | Call button |
| `telegram` | string | `[HIDDEN]` | Telegram button, not a social circle |
| `instagram` | string | `[HIDDEN]` | Instagram circle |
| `tiktok` | string | `[HIDDEN]` | TikTok circle |
| `facebook` | string | `[HIDDEN]` | Facebook circle |
| `address` | string | `[HIDDEN]` | Address line |
| `mapQuery` | string | `[HIDDEN]` | Directions button only |
| `hours` | array | `[HIDDEN]` | Hours line + open/closed pill |
| `deliveryNote` | string | `[HIDDEN]` | Delivery pill |
| `credit` | boolean | `false` | Enables “Menu by Synctect” |
| `creditUrl` | string | empty | Enables the Synctect link; empty in this build |
| `logo` | boolean | injected by `build.js`, not present in the JSON | Shows logo images |

All contact, location, social and hours values are redacted above; reproduce the schema, not this venue's data. There is no email field and no `mailto:` link anywhere in the footer.

### 4.11 Footer accessibility and print

- Action buttons, social circles and the powered link all have at least a 44×44 target where applicable.
- Focus rings are visible (gold, 3px, 2px offset); no focus ring is removed.
- No `aria-label` on the footer itself; social links rely on their labels, and the icon SVGs are `aria-hidden="true"`.
- Print hides `.footer-btn`, `.footer-social a` and `.footer-powered`, but the global print rule hides the entire `.footer` anyway.

---

## 5. How images are referenced

### 5.1 Slug naming

`build.js` derives each item's file base name from the item name:

```
lowercase → replace every run of non-[a-z0-9] with "-" → trim leading/trailing "-"
```

Example: `Rice with sauce & meat` → `rice-with-sauce-meat`.

- Only lowercase ASCII letters/digits survive; Amharic or other scripts in the name produce an empty/short slug and will not find an image.
- Duplicate slugs get `-<category-slug>` appended during the image-report pass.
- `image-map.json` (optional) maps an item slug to another slug whose photo should be reused. The audit page labels these `SHARED` and prints `uses: <slug>`.

### 5.2 Build-time lookup order

For each item, the build looks for the first match, trying `.jpg` before `.webp` in each folder:

1. `images/photos/<slug>.jpg` then `.webp` → origin `photo`
2. `images/ai/<slug>.jpg` then `.webp` → origin `ai`
3. `images/<slug>.jpg` then `.webp` → origin `site`

The chosen URL stored in `menu-data.js` includes the subfolder, e.g. `images/photos/pesto.jpg`, `images/ai/beef-burger.jpg`, or `images/foo.jpg`. Relative URLs are deliberate so the page also works from `file://`.

This lookup is **build-time only**. At runtime `app.js` reads the already-resolved `it.image` string; it never guesses paths or extensions.

### 5.3 Category chip images

- Location: `images/categories/<category-slug>.jpg` or `.webp`.
- The build stores a full relative URL per main category in `categoryImages` (`images/categories/burger.jpg`), or `null`.
- At runtime, a category with an image gets a 56×56 round thumbnail chip; a category without one gets the gold initial-letter placeholder.
- Category images are not generated from item photos automatically; a file must exist at the category slug.
- The category chip `<img>` uses `width="56" height="56" loading="lazy" decoding="async"` and `alt` equal to the category name.

### 5.4 Display sizes and attributes

| Context | Intrinsic attributes | CSS box | Fit / treatment |
|---|---|---|---|
| Menu card | `width="400" height="300"` | 4:3 aspect, full column width | `object-fit: cover`; fade-in; skeleton behind |
| Bottom sheet | `width="400" height="400"` | full width × 260px, radius 18 | `object-fit: cover`; fade-in; skeleton panel |
| Category chip | `width="56" height="56"` | 56×56 circle | `object-fit: cover` |
| Header logo | `width="40" height="40"` | 40×40, radius 8 | image as-is |
| Hero logo | `width="112" height="112"` | 112×112 circle | image as-is |
| Footer logo | `width="72" height="72"` | 72×72 circle | `object-fit: cover` |
| `logo-192.png` | — | browser-managed | favicon + Apple touch icon |
| `logo-512.png` | — | browser-managed | Open Graph image (absolute URL) |

No `srcset`, `sizes`, `<picture>`, AVIF or responsive variants. A single URL is served in both themes and all viewports. Source aspect ratio is not enforced; `object-fit: cover` crops to the box, so 4:3 is the recommended source ratio for cards. There is no byte-size limit in code, but the audit page flags item images over 150 KB.

### 5.5 Lazy loading, fade and failure fallback

Cards and sheet images are authored as:

```html
<img class="card-img lazy"
     src="data:image/svg+xml;utf8,<svg xmlns=… width='400' height='300'></svg>"
     data-src="images/ai/example.jpg"
     width="400" height="300" alt="Dish name"
     loading="lazy" decoding="async">
```

- The inline SVG is a transparent 400×300 (or 400×400) placeholder; the real URL lives in `data-src` until the observer or fallback loader assigns it to `src`.
- Images start at opacity 0; `.loaded` is added only when `img.complete && img.naturalWidth > 0`, then opacity transitions to 1 over 0.3s. This also handles cache-restored images.
- `IntersectionObserver` with `rootMargin: "200px"` loads slightly before entry. If the `IntersectionObserver` API is unavailable or the device is low-end, `loadLazy()` runs immediately.
- Failure path: `.failed`, then remove the enclosing `.card-media`/`.sheet-media`. The card becomes a text-only card with name and price; the sheet simply has no media. A missing `data-src` also removes the media area.
- Because of this fallback, “no picture” and “broken picture” both degrade to a usable text row/card. No broken-image icon is shown.
- No `onerror` inline handler; all failures are handled in JS.

### 5.6 Logo, favicon and social image fallbacks

- `build.js` sets `config.logo = true` only if `logo.png` exists at the site root. It is a boolean, not a path.
- Header, hero and footer logo `<img>` tags all start `style="display:none;"`. `app.js` shows them only when `config.logo` is true and sets their `src` to `logo.png`.
- Without `logo.png`, the header shows the text wordmark(s); the hero still shows the h1; the footer shows name/tagline only. With JS disabled, the logo remains hidden even if the file exists.
- The favicon and Apple touch icon are `logo-192.png`; the Open Graph image is the absolute URL `https://classic-cafe-menu.synctect.com/logo-512.png`. That absolute domain is the only external asset reference in the page and must be changed for another host.
- There is no `manifest.webmanifest`, `favicon.ico`, mask icon or Twitter card metadata.
- `logo-192.png` and `logo-512.png` are treated as optional at copy time, but `sw.js` still tries to precache `logo.png`; a missing logo only makes that one `cache.add` settle as rejected.

### 5.7 Actual image tree in this snapshot

- `images/photos/` — 4 JPGs.
- `images/ai/` — 96 JPGs.
- `images/categories/` — 14 JPGs.
- `images/` root — no item images.
- `logo.png`, `logo-192.png`, `logo-512.png` — all present.

All current item/category images are `.jpg`; `.webp` is supported by the resolver but not used here. No PNG item photos are discovered, because the resolver only tests `jpg` and `webp`.

### 5.8 Image audit

- `build.js` writes `../docs/image-audit.html` (unless `--no-audit`) with one card per item, grouped by category.
- Source classification: `PHOTO`, `AI`, `SITE`, `SHARED` (via `image-map.json`) or `MISSING` (no resolved URL at all).
- It verifies the exact card URL against disk, shows `FILE NOT FOUND` without reclassifying a path problem as `MISSING`, reports KB, and has filters/search.
- The build console prints totals; the audit header counts items over 150 KB.
- `image-names.txt` lists the expected `<slug>.jpg` names with the actual found file/origin; its left column always says `.jpg` even when a `.webp` was resolved.

---

## 6. Service worker behaviour

Registration is inline in `index.html` after `app.js`:

```js
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(function(){});
}
```

No scope, type or update options. It is silent on failure and does nothing on `file://` (service workers require a secure context; `localhost`/HTTPS works).

### 6.1 Cache version

`build.js` computes a deterministic version:

1. Stamp `index.html` with per-file `?v=<sha1-12>` for `styles.css`, `app.js`, `menu-data.js`.
2. Hash the stamped `index.html` (SHA-1, 12 hex).
3. Hash `styles.css`, `app.js`, `menu-data.js` (SHA-1, 12 hex each).
4. Hash the three logo PNGs (or `000000000000` if absent).
5. Hash the entire `images/` tree deterministically (sorted relative paths + sizes + bytes, SHA-256).
6. SHA-256 the named list of those eight hashes and take the first 16 hex characters.

The result becomes `const CACHE_NAME = 'cc-menu-v<16 hex>';` in `sw.js`, and the build also stamps the four asset URLs in `sw.js` with their per-file hashes. Any change to the page, CSS, JS, data, logos or any image produces a new cache name.

The build requires exactly one `CACHE_NAME` line and exactly one occurrence of each stamped asset string in `sw.js`; otherwise it fails. It also rewrites the source `sw.js` and `index.html`; the same stamped contents are staged into `dist/`.

### 6.2 Install

```js
caches.open(CACHE_NAME).then(cache =>
  Promise.allSettled(ASSETS.map(url => cache.add(url)))
)
```

Precache list (current shape):

```
./
./index.html
./styles.css?v=<hash>
./app.js?v=<hash>
./menu-data.js?v=<hash>
./logo.png?v=<hash>
```

- Each file is added separately, so one failure does not abort the install.
- Item images and category images are **not** precached; they enter the cache when first fetched.
- `self.skipWaiting()` is called immediately, so a new worker activates without waiting for old tabs to close.

### 6.3 Activate

- Deletes **every cache for the origin whose key is not the current `CACHE_NAME`** — not just `cc-menu-*` caches. If another app shares the origin, its caches are removed too.
- Posts `{ type: 'CC_SW_RELOAD', version: CACHE_NAME }` to every client whose URL starts with the origin.
- Calls `self.clients.claim()` so the new worker controls existing pages.
- A `message` listener accepts `CC_SW_RELOADED` but intentionally does nothing; the loop guard lives in the page.

### 6.4 Fetch routing

Only same-origin `GET` requests are considered; everything else falls through untouched.

| Request | Strategy |
|---|---|
| Path ends `/index.html` or `/menu-data.js` | Network-first with a 3-second race; on timeout, `caches.match(request)`. Successful responses are cloned into the cache, not awaited. |
| Path ends `.css`, `.js`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg` | Cache-first; on miss, fetch, clone into cache, return network response. |
| Anything else, including `/` (the usual page URL) and HTML paths without `index.html` | Plain `fetch(event.request)`; no cache fallback. |

Consequences and caveats:

- The network-first branch has **no `.catch`**. If `fetch()` rejects quickly (normal offline behaviour), the race rejects immediately and the request fails; the cached copy is only used when the network hangs past 3 seconds. So the README's “works offline after the first visit” is not reliable for the document or `menu-data.js`, and navigation to `/` bypasses the cache entirely.
- Because `menu-data.js` is fetched with a `?v=` query, `caches.match(event.request)` looks for the exact stamped URL, matching the precached key. A different/removed query misses.
- Successful network responses are cached even if they are error responses; there is no status check.
- Cache-first assets never revalidate until the cache name changes (which the build does on every asset change).
- There is no offline fallback page, no navigation preload, no background sync, no push handling, and no cache size cap.
- The `ASSETS` list uses relative URLs (`./…`), so it assumes `sw.js` is served from the same directory as the page; a subpath deployment works only while all listed files stay siblings.

### 6.5 Reload handshake (page side)

`swReloadGuard()` in `app.js`:

- If `sessionStorage['cc-sw-reloaded']` exists: remove it and post `{ type: 'CC_SW_RELOADED' }` to the current controller.
- On a `CC_SW_RELOAD` message: set the flag and call `location.reload()`.

This yields one reload after a new worker activates, and the session flag prevents a loop. The service worker's acknowledgement handler is a no-op, so the guard is entirely page-side. `sessionStorage` access is not wrapped in try/catch here (unlike the theme's `localStorage` access), so a storage-restricted browser could throw during init.

### 6.6 Build/runtime coupling

- `sw.js` is not immutable: `build.js` rewrites its cache name and four asset query strings on every run.
- Copying `sw.js` without the build leaves old hashes/queries and an old cache name; it still installs if those URLs exist (static hosts ignore query strings), but version-based invalidation is lost.
- `dist/` includes the stamped `sw.js` and stamped `index.html`; the source folder does too after a build.
- The SW cache version covers `logo-192.png` and `logo-512.png` even though they are not in `ASSETS`; changing either still produces a new cache name.

### 6.7 Practical offline checklist for a reimplementation

If offline matters, change the strategy to:

1. Navigation requests: cache-first or network-first **with a catch** falling back to a cached shell.
2. Precache the app shell under a stable URL (`/`, `/index.html`), not only `/index.html`.
3. Version and remove only your own caches (`cc-menu-*`).
4. Include an explicit offline fallback document.
5. Precache or runtime-cache images with a bounded policy.
6. Avoid a forced reload on activate unless you can guarantee the new shell is usable.

---

## 7. What depends on `build.js` and `menu-data.js`

### 7.1 `menu-data.js` contract

`menu-data.js` is generated, never hand-edited. It is a classic script that declares `const menuData = { … }`, exposes `window.menuData`, and also exports via `module.exports` when run under Node. Shape:

```js
const menuData = {
  itemCount, categoryCount, imageCount, hasAmharic,   // build metadata
  config: { name, tagline, city, phone, telegram, instagram, tiktok, facebook,
            address, mapQuery, hours: [{ days, open, close }],
            deliveryNote, credit, creditUrl, logo },   // logo injected by build
  categories: ["…"],          // main categories only, first-seen order
  extrasCategories: ["…"],    // "Extras", "Take Away" (subset, same order)
  picks: ["slug", "…"],       // optional, from picks.json
  status: { slug: "available" | "low" | "soldout" },
  categoryImages: { "Category": "images/categories/x.jpg" | null },
  items: [
    {
      name, name_am?, category,
      price: Number | null,
      price_fmt: "Br 0" | "—",
      featured: Boolean,
      slug,
      image: "images/photos/x.jpg" | "images/ai/x.jpg" | "images/x.jpg" | null,
      imageOrigin: "photo" | "ai" | "site" | null,
      description: String | null,
      status: "available" | "low" | "soldout"
    }
  ],
  categoryHero: { "Category": <item> | null }
};
```

Values above are structural placeholders, not this venue's data.

`app.js` reads:

- `menuData.config` → footer, logo, hours, credit, powered link.
- `categories` → main chips and category order.
- `extrasCategories` → extras blocks at the end.
- `categoryImages` → chip thumbnails.
- `picks` → optional “Today’s picks” row.
- `items` → cards, rows, search, sheet.

`app.js` does **not** read:

- `itemCount`, `categoryCount`, `imageCount`, `hasAmharic`;
- the top-level `status` map (it uses each item's `status` instead);
- `categoryHero` (the build computes full hero-item objects, but nothing renders them);
- `it.price` (the numeric price; only `price_fmt` is displayed);
- `it.imageOrigin` (audit/debug metadata only).

`app.js` also defines `fmtPrice()`, but it is unused; the build's `price_fmt` is the single source of displayed prices.

### 7.2 What `build.js` produces

1. **`menu-data.js`** — the complete data module above, written only after staging validation succeeds.
2. **`image-names.txt`** — one line per item (`<slug>.jpg | name | category | FOUND-origin|MISSING | actual-file`) plus a `CATEGORIES` section.
3. **Stamped `index.html`** — rewrites `styles.css?v=`, `app.js?v=`, `menu-data.js?v=` with 12-hex SHA-1 hashes, exactly one occurrence each.
4. **Stamped `sw.js`** — rewrites exactly one `CACHE_NAME` line and the four asset query strings; computes the 16-hex cache version.
5. **`../docs/image-audit.html`** — optional local audit page; skipped with `--no-audit`.
6. **`dist/`** — a reference-driven copy of the deployable site, built in a staging folder and promoted atomically.

### 7.3 Inputs and parsing rules

Required input: `../menu/menu.csv` (outside the site folder). The parser:

- splits on newlines, drops empty lines;
- splits each row on commas (`line.split(',')`) — **no CSV quoting**, so commas in names break the row;
- reads the header by name, not position;
- requires `name`, `category`, `price`;
- optional `name_am`; optional `featured` where exactly `"1"` means true;
- skips a row if it has fewer columns than the header or an empty name;
- treats empty, non-numeric, or `???`-containing name/category/price as a price warning and displays `—`;
- rounds prices to integers and formats `Br <number>` with **no thousands separator** (e.g. `Br 2495`);
- preserves category first-seen order;
- moves sold-out items to the end of their category;
- appends `-<category-slug>` to duplicate slugs (image/status/description lookups happen around this pass; see the code before changing it).

`Extras` and `Take Away` are exact, case-sensitive category names. They are excluded from the main chip list and rendered at the end; `Extras` keeps picture-card/text-row behaviour, while any other add-on category becomes a compact list.

Optional JSON inputs, all safely parsed (missing = normal, malformed = warning + fallback):

| File | Purpose |
|---|---|
| `site.config.json` | Business/config object embedded into `menu-data.js`. |
| `image-map.json` | `{ "item-slug": "other-slug" }` image reuse. |
| `descriptions.json` | `{ "slug": "text" }`, trimmed, truncated at 140 chars. |
| `status.json` | `{ "slug": "available" | "low" | "soldout" }`. |
| `picks.json` | Array of item slugs for “Today’s picks”. |

No `picks.json` or `status.json` exists in this copy, so picks are absent and every item is `available`.

### 7.4 Hashing, stamping and dist validation

- Per-asset query hashes: SHA-1, first 12 hex.
- Cache version: SHA-256 over the named list (`index.html`, `styles.css`, `app.js`, `menu-data.js`, three logos, image tree), first 16 hex.
- Image-tree hash: deterministic sorted relative paths, sizes and bytes.
- `dist` reference collection walks:
  - all `href`/`src` in `index.html`;
  - `og:image` / `twitter:image` (optional; external URL reduced to pathname);
  - `serviceWorker.register(...)` target;
  - `sw.js` `ASSETS`;
  - every `items[].image` and `categoryImages` URL in `menu-data.js`;
  - every `url(...)` in `styles.css` (data URIs skipped).
- External URLs are ignored unless optional; references that escape the site root throw.
- `dist` includes only referenced files plus generated `index.html`, `menu-data.js`, `sw.js`. `site.config.json` is **not** copied; its content is already embedded.
- Missing required referenced asset ⇒ build fails. Optional logos may be skipped.
- Validation checks: generated bytes match, every reference exists, stamps occur exactly once, cache name matches, index hash matches, item/category counts match.
- Promotion moves the old `dist` to a rollback name, moves staging in, re-hashes every file, and restores on mismatch. Writes to source files use temp-file + rename + read-back verification.
- The build has no npm dependencies — only Node core `fs`, `path`, `crypto`.

### 7.5 What breaks without `build.js` / `menu-data.js`

| Missing piece | Result |
|---|---|
| `menu-data.js` | `app.js` falls back to `{ items: [], categories: [], extrasCategories: [], categoryHero: {}, config: {} }`. The shell, theme, search and footer skeleton still work, but there are no chips beyond “All”, no dishes (`No items found.`), no footer name/actions/address/hours/social, no hours badge. “Powered by Synctect” still renders as text. |
| `build.js` only | The site still runs if a correctly shaped `menu-data.js` exists. But config edits, new CSV rows, new images and new hashes will not propagate; `dist` and `sw.js` versioning go stale. |
| `app.js` | Static shell only: hero, search field, empty grid, footer skeleton, “Powered by Synctect”. The logo stays hidden (inline `display:none`), the “All” chip still shows its static “A” placeholder, nothing is filtered. |
| JavaScript | No menu, generated chips, footer details, theme toggle behaviour or sheet; only the static “All” chip and “Powered by Synctect” text remain. If `app.js` fails but inline JS still runs, the theme boot still sets dark/light; with JavaScript fully disabled, no theme script runs and the default dark palette applies. The hero is fully visible. There is no `<noscript>` fallback. |
| `site.config.json` | Build uses `{}` plus `logo: false`; footer business details disappear. |
| `styles.css` | Unstyled but functional HTML/JS; build fails if `index.html` still references it and the file is gone. |

### 7.6 Build assertions to preserve if you reuse it

- `index.html` must contain exactly one `href="styles.css…"`, one `src="app.js…"`, one `src="menu-data.js…"`.
- `sw.js` must contain exactly one `CACHE_NAME` line and one occurrence of each of `./styles.css`, `./app.js`, `./menu-data.js`, `./logo.png` in `ASSETS`.
- `sw.js` must contain an `ASSETS` array that the reference collector can parse.
- `styles.css` must not reference a missing local file via `url(...)`.
- `menu-data.js` must be evaluable by `new Function(text + '\nreturn menuData;')()`.

If an API or a different data loader replaces this pipeline, these assertions and the SW stamping need to be redesigned rather than copied.

### 7.7 Hard-coded content that is not data-driven

- Page `<title>`, meta description, `theme-color`, favicon links, OG tags.
- Header brand labels, hero h1, tagline, city, “View Menu”.
- Search labels/placeholder, “All” chip scaffolding, “swipe sideways” hint, empty-state copy.
- Sheet labels (“Item details”, “Signature item”, close “×”).
- Footer labels (“Powered by”, platform names, “Call”, “Telegram”, “Directions”, “Open now”, “Closed”, “Menu by Synctect”).
- `<html lang="en">`.

A multi-tenant or multi-venue version must template these, not just swap `menu-data.js`.

---

## 8. Known gaps and inconsistencies to fix before reuse

These are observed in the current code/documentation; do not copy them blindly.

**Behavioural**

1. The service worker's network-first branch has no `.catch`; a fast offline rejection fails instead of falling back to cache. The root URL `/` is also not served from cache.
2. Activation deletes every cache for the origin, not only this site's caches.
3. “Today’s picks” is inserted as a child of the CSS grid without `grid-column: 1 / -1`, so it occupies one column; it disappears after a search and does not return when search is cleared.
4. Item availability is effectively invisible: `soldout`/`low` classes and status strings exist but have no CSS and are never inserted into the card markup.
5. The bottom sheet has no Escape close, focus trap, focus restore or scroll lock; there is no backdrop element, and the `.vignette` CSS is unused. Closing is immediate because `hidden` is applied before the transition.
6. The chip underline does not follow a horizontal swipe, and the tablist lacks arrow-key navigation; scroll-spy activation does not update `tabIndex` or scroll the chip into view.
7. Search results are not announced (`#searchCount` is not a live region), every keystroke re-renders the whole grid, and the input's `aria-controls="menu-list"` points at no element (the grid is `#menuGrid`).
8. `<meta name="theme-color">` stays dark in light mode, and `color-scheme` is not declared.
9. The open/closed badge is computed once, cannot represent overnight hours, and leaves an empty padded element when hours are missing.
10. Empty footer containers still contribute the 16px flex gap, so sparse configs have uneven spacing.

**Dead or misleading code/CSS**

11. `.card-arrow` is styled but never rendered, despite the README describing a subtle arrow.
12. `.vignette`, `.reveal`, `.card-desc`, `.soldout`, `.status-*` and `.perf` partly exist as hooks with no markup/rules; `--transition`, `fmtPrice()`, `hrefIf()` and `els.footerContact` are unused.
13. The skeleton uses `linear-gradient(90px, …)`, which is invalid; it should be `90deg`.
14. The README says prices use a comma (`Br 1,285`), but the build outputs no comma (`Br 2495`).
15. The README claims reliable offline use; see item 1.
16. The README says a missing logo falls back to a text wordmark; without JS, every logo is inline-hidden and the header shows both the short and long wordmarks unless the viewport is ≤340px.

**Data/asset constraints**

17. CSV parsing is comma-split only; quoted commas are unsupported.
18. Item images are discovered only as `.jpg`/`.webp` with exact slug names; no PNG, AVIF, `srcset` or automatic resizing.
19. Image-map/duplicate-slug/status interactions are build-order sensitive; test them before changing the pipeline.
20. Venue identity, copy, currency (`Br`), timezone (+3) and language are hard-coded; the site is single-venue and English-first with an optional Amharic subtitle.
21. Search highlighting reassigns `innerHTML` from `textContent` without re-escaping; this is acceptable only while names are trusted build-time data. An API-fed version should wrap matches with DOM nodes or re-escape first.

---

## 9. What can be copied as-is vs what needs an API

### 9.1 Copy as-is (design and static behaviour)

These pieces are self-contained and do not need a backend, provided you replace the venue's content and assets:

- **Page skeleton and section order**: skip link, sticky header, hero, search band, chip strip, menu grid, bottom sheet, back-to-top, footer.
- **All design tokens**: dark/light colour variables, fonts, type scale, spacing values, radii, shadows, z-index layers and breakpoints in §3.
- **Visual components**: glass header, radial hero glow with gold CTA, 48px search field, 86×92 image/letter chips with sliding gold underline, 4:3 cards with skeleton/fade, compact text rows, add-on lists, modal-style sheet, centred footer.
- **Theme boot and toggle**: pre-paint inline script, `cc-theme` persistence, system preference fallback, `?perf=on|off`, reduced-motion/low-end handling.
- **Interaction code**: case-insensitive search with `<mark>` highlighting and count, chip filtering/scroll-spy, keyboard Enter/Space activation, lazy loading with `IntersectionObserver` and failure-to-text fallback, press feedback, back-to-top timing.
- **Footer render logic**: conditional Call/Telegram/Directions, address/hours lines, open/closed pill, delivery pill, social icon order and SVG paths, credit gate, “Powered by” text/link branch.
- **Open-now algorithm**: the UTC+3 “shift then read UTC getters” technique and `[open, close)` comparison, ideally with the timezone made configurable and overnight support added.
- **Print stylesheet**, focus-visible rings, skip link, visually-hidden utility and safe-area handling.
- **Build-time image resolution pattern** (slug → photos/ai/root, jpg before webp, category thumbnails, 150 KB audit) if you keep a static asset pipeline.
- **Build safety pattern** (stage `dist`, validate, promote with rollback, atomic writes, deterministic hashes) if you keep a build step.
- **Service worker structure** (versioned cache, per-asset `cache.add` via `allSettled`, cache-first static assets, one reload handshake) — with the §6.7 fixes applied.
- **Inline SVG icon path data** (feather/simple-icons style); check the upstream licences if you redistribute them.

Do **not** copy the client's logo, dish photos, venue name, address, phone, social handles or hours. Those are venue-owned content, not design. Replace the OG image domain, favicon set, title/meta and currency/timezone constants as well.

### 9.2 Needs a data source from an API (or CMS)

These values must come from a real data source; the current site only has them because `build.js` baked static files:

- **Menu items**: name, optional Amharic name, category, numeric price, display price/currency, description, featured flag, slug/ID.
- **Categories and ordering**: main categories, extras categories, the `Extras`/`Take Away` distinction, and presentation order.
- **Availability**: available / low / sold out, plus any live “closed now” override; the current UI cannot display these yet.
- **Picks/featured selection**: the slug list behind “Today’s picks”.
- **Category images and item images**: final URLs (or IDs resolved to a CDN), dimensions/alt text, and a fallback URL. The current slug-to-file discovery is build-time and filesystem-based, so an API should return absolute image URLs instead.
- **Business config**: venue name, tagline, city, phone, Telegram, Instagram, TikTok, Facebook, address, map query, delivery note, credit flags, credit URL.
- **Hours**: per-day open/close, timezone, holiday/closure exceptions, overnight support, and a server-computed open/closed flag if you need it to stay correct without a reload.
- **Cache/versioning**: an API needs ETag/version/`updatedAt` semantics; the current SW version is derived from build-time file hashes and cannot track live data.
- **Search at scale**: server-side search/pagination if the menu grows beyond a few hundred items; the current client-side filter assumes everything is in memory.
- **Ordering, cart, payments, accounts**: none exist. Adding them is new product work, not a restyle.

A practical split for another app: keep `styles.css`, the static shell and all interaction components; replace the `menu-data.js` contract with a typed API response that mirrors `config`, `categories`, `extrasCategories`, `categoryImages`, `picks` and `items`; compute `price_fmt` on the server; return image URLs and alt text; and add a runtime cache/version strategy instead of build-time hash stamping.

**Bottom line:** the guest-facing visual system, layout, theme, search/chip/sheet interactions, footer composition and open-now presentation can be copied almost verbatim as a front-end; the menu rows, prices, photos, category thumbnails, business/contact details, hours and availability are the parts that must be supplied by an API or CMS rather than hard-coded files.


