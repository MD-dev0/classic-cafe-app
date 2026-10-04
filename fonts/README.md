# fonts/

Self-hosted webfonts. Nothing in this folder is loaded from a CDN.

## What goes here

Three files. They are not in the repository, because this build had no way to
obtain them: no network, and the brief forbids external requests in any case.
The site works without them - it falls back to the fonts the device already has -
and picks them up automatically the moment they are dropped in. No code change.

| file | family | weights | style |
|---|---|---|---|
| `archivo-latin-variable.woff2` | Archivo | 100-900 variable | normal |
| `karla-latin-variable.woff2` | Karla | 200-800 variable | normal |
| `karla-latin-variable-italic.woff2` | Karla | 200-800 variable | italic |
| `OFL.txt` | - | - | the SIL Open Font Licence 1.1 text |

Latin subset only. Both families are SIL OFL 1.1, so the licence must travel
with the files - `npm run lint:data` fails if `OFL.txt` is missing.

## Where to get them

Both are free, SIL OFL 1.1, from Google Fonts:

- <https://fonts.google.com/specimen/Archivo>
- <https://fonts.google.com/specimen/Karla>

Use **Get font** -> **Variable** -> **Latin**. Do not download the "All
subsets" build: it is several times larger and we only need Latin, because
Amharic comes from the system (`Nirmala UI`, `Noto Sans Ethiopic`, `Nyala`)
and is not covered by either of these files.

If you prefer a different source, the only thing that matters is that the three
files land here under exactly these names.

## Why the system stack is still in the stylesheet

`--font-display` and `--font-body` in `assets/css/base.css` name Archivo and
Karla *first*, then fall through to Segoe UI, Helvetica, Arial, and the Ethiopic
faces. A `@font-face` whose file is missing simply fails and the next family in
the list is used, so the page is correct either way and there is no flash of
hidden text. `font-display: swap` handles the case where the file is present.

## Changing the weights

The stylesheets use 600 and 700 for headings and 400, 500 and 700 plus one
italic for body text. A static (non-variable) Archivo or Karla is fine too -
just add one `@font-face` block per weight you actually use in
`assets/css/base.css` and add those filenames to the allow-list in
`scripts/lint-data.js`.
