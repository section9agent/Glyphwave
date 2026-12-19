# Glyphwave

A desktop app for Windows, Mac and Linux with three tools:

- **Identify**: open a picture, drag a box around some text, and Glyphwave finds the closest fonts. Typing what the text says makes it much more accurate.
- **Font Maker**: open a picture of lettering, name the letters, and Glyphwave traces them into a real font. Letters you didn't draw are borrowed from a similar font and adjusted to match your height, width, thickness and slant. Saves `.otf` and `.ttf`.
- **Lettering**: open a picture of a drawn alphabet, remove the background, cut it into letters and save it as a letter set. Then type any text, preview it, and save a transparent PNG.

Letter finding also understands character-map sheets with ruled cells. When the cells have small printed labels (the letter, its character code, or both), Glyphwave reads them and names each letter for you; names it isn't sure about are shown in yellow. Every letter box can be moved, resized, drawn, merged, split or removed by hand.

Font Maker and Lettering can also import a zip or a folder with one picture per letter (Import letters, or drop the zip or folder on the picture area). Each letter is named from its file name: `A.png`, `a.png`, `7.png`, `A_upper.png`, `a_lower.png`, `uppercase_B.png`, `0041.png`, `U+0021.png`, `exclamation.png`, `question_mark.png` and many more, and folders called `upper` and `lower` set the case. Names it isn't sure about are shown in yellow, and letters it can't name are left for you.

In Lettering, letters are redrawn smoothly at any size: edges stay crisp and anti-aliased while colours, outlines, shadows, gradients, textures and glows are kept. Exports go up to 8× the drawn size.

Identify searches the fonts that come with Glyphwave, the fonts installed on the computer (the system font folders are found automatically on Windows, Mac and Linux, with no setup), any font folders you add, and an optional online library of about 1,900 free open-licence fonts (Google Fonts and others, listed by [Fontsource](https://fontsource.org)) that it downloads once on request.

DaFont and FontSpace don't allow apps to search them automatically, so Glyphwave opens them, with Google Fonts, 1001 Fonts and Font Squirrel, in a window of its own. You search and download there as usual; any font you download (zip, TTF, OTF) is added to Glyphwave's search straight away and the search runs again. Only the font sites can be opened in that window.

Everything runs on your computer and nothing is uploaded. The internet is only used when you download the online library or open the font sites window.

## Running from source

```
npm install
npm start
```

## Building

On Windows, double-click `build-windows.bat`. On Linux (including a Steam Deck in Desktop Mode), run `./build-linux.sh`. Both need [Node.js](https://nodejs.org) 20 or newer, and put the finished builds in the `dist` folder.

Or by hand:

```
npm run dist:linux   # AppImage
npm run dist:win     # Windows installer and portable zip (installer needs Windows or wine)
npm run dist:mac     # Mac dmg and zip (needs a Mac)
```

On GitHub, `.github/workflows/build.yml` builds all three systems and puts them on a draft release. It only runs when started by hand: Actions tab, Build Glyphwave, Run workflow.

## How it works

- `src/core/` holds the image and font logic in plain JavaScript (no native modules): finding letters (`grid.mjs` handles ruled character-map sheets), comparing letter shapes, tracing outlines into curves, building font files, and background removal.
- `src/core/smooth.mjs` redraws lettering at a new size, and `labelocr.mjs` reads the printed labels on grid sheets.
- `src/main/` is the Electron main process. A background worker reads the fonts that come with the app, the fonts installed on the computer, your font folders and the downloaded online library, and remembers what it learned so later starts are quick.
- `src/renderer/` is the window.
- `test/` has scripts that make synthetic test pictures from known fonts and measure how well each part works.

## Credits

Coded by Claude & Emmanuel Hoachlander.

Uses [Electron](https://www.electronjs.org/), [opentype.js](https://opentype.js.org/) (MIT) and [fonteditor-core](https://github.com/kekee000/fonteditor-core) (MIT).
The bundled fonts are from Google Fonts under the SIL Open Font License 1.1 or Apache License 2.0; their licence files are in `fonts/licenses/`.
