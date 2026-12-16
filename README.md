# Glyphwave

A desktop app for Windows, Mac and Linux with three tools:

- **Identify**: open a picture, drag a box around some text, and Glyphwave finds the closest fonts. Typing what the text says makes it much more accurate.
- **Font Maker**: open a picture of lettering, name the letters, and Glyphwave traces them into a real font. Letters you didn't draw are borrowed from a similar font and adjusted to match your height, width, thickness and slant. Saves `.otf` and `.ttf`.
- **Lettering**: open a picture of a drawn alphabet, remove the background, cut it into letters and save it as a letter set. Then type any text, preview it, and save a transparent PNG.

Letter finding also understands character-map sheets with ruled cells (one letter per cell, small printed labels ignored), and every letter box can be moved, resized, drawn, merged, split or removed by hand.

Identify searches the fonts that come with Glyphwave, the fonts installed on the computer, any font folders you add (for example fonts downloaded from DaFont), and an optional online library of about 1,900 free open-licence fonts (Google Fonts and others, listed by [Fontsource](https://fontsource.org)) that it downloads once on request. It can also open a search for a font name on DaFont, FontSpace, 1001 Fonts, Font Squirrel and Google Fonts in your browser.

Everything runs on your computer and nothing is uploaded. The internet is only used when you download the online library or open a font site.

## Running from source

```
npm install
npm start
```

## Building

```
npm run dist:linux   # AppImage
npm run dist:win     # Windows installer and portable zip (installer needs Windows or wine)
npm run dist:mac     # Mac dmg and zip (needs a Mac)
```

Pushing to `main` on GitHub runs `.github/workflows/build.yml`, which builds all three systems and puts them on a draft release.

## How it works

- `src/core/` holds the image and font logic in plain JavaScript (no native modules): finding letters (`grid.mjs` handles ruled character-map sheets), comparing letter shapes, tracing outlines into curves, building font files, and background removal.
- `src/main/` is the Electron main process. A background worker reads the fonts that come with the app, the fonts installed on the computer, your font folders and the downloaded online library, and remembers what it learned so later starts are quick.
- `src/renderer/` is the window.
- `test/` has scripts that make synthetic test pictures from known fonts and measure how well each part works.

## Credits

Coded by Claude & Emmanuel Hoachlander.

Uses [Electron](https://www.electronjs.org/), [opentype.js](https://opentype.js.org/) (MIT) and [fonteditor-core](https://github.com/kekee000/fonteditor-core) (MIT).
The bundled fonts are from Google Fonts under the SIL Open Font License 1.1 or Apache License 2.0; their licence files are in `fonts/licenses/`.
