# Generic Browser Office

<img src="logo.svg" width="260" alt="Generic Browser Office">

Six office apps in the browser: texts, tables, presentations, drawing, 3D models and films. In English and German.
Plain JavaScript modules, no build step, no account, no server: everything you make stays in the browser.

## Start

```bash
npm start
```

Then open http://localhost:8080/office.html for the suite, or http://localhost:8080 for the page about it. This needs Python 3; `npm` only calls `python3 serve.py`. Any other web server will do as well, in any folder. Away from `localhost` it must be reached over `https`, because the suite needs a service worker.

## What there is

| App | What it does | Files |
|---|---|---|
| **Texts** | styles, tables, pictures, footnotes, table of contents, comments, tracked changes | Word (.docx), Markdown, HTML, text |
| **Tables** | over 100 formulas, charts, filters, pivot tables, conditional formatting | Excel (.xlsx), CSV |
| **Presentations** | slide master, charts, animations, video, presenter view | PowerPoint (.pptx) |
| **Drawing** | brushes, layers, selections, filters | PNG, JPEG, WebP, OpenRaster (.ora) |
| **Models** | houses and parts for 3D printing, plans to scale, a slicer | STL, OBJ, 3MF, glTF, SVG, PDF |
| **Films** | cut, titles, music, transitions | MP4, MOV, WebM, GIF, M4A, WAV |

All of them save by themselves, keep earlier versions for 60 days and share the same folders.

Everything in detail: [docs/manual.md](docs/manual.md)

## Your documents

They are kept in the storage (IndexedDB) of one browser on one device. **Clearing the browser's data deletes them.** *Back up everything* on the start page writes all of them, with their pictures and videos, into one `.gboffice` file; *Read a backup* brings them back, here or on another device.

## Tests

`npm test` (Node 26) runs without a screen: formulas, file formats, geometry, slicer, video formats, both languages, automatic saving, the backup file and the offline copy.

## Files

| Folder or file | Task |
|---|---|
| `office.html`, `shared/office.js` | the start page: apps, folders, language, backup |
| `texts/`, `tables/`, `slides/`, `drawing/`, `models/`, `films/` | one app each: `index.html`, `style.css`, `js/` |
| `shared/db.js` | documents, versions, folders and files in IndexedDB |
| `shared/autosave.js` | saving by itself, and waiting for it before a document is left |
| `shared/worker.js`, `shared/start.js`, `sw.js` | the service worker hands out the pictures in documents and keeps the suite for offline use |
| `shared/backup.js`, `shared/checks.js` | the backup file, and the check of what comes in |
| `shared/lang.js`, `shared/english.js` | both languages |
| `index.html` | the page about the suite |

Raise the version in `sw.js` with every change. The `id` in `manifest.webmanifest` tells browsers which app this is, counted from the root of the address: if you host a copy under another name, put that name there. `tools/make_logo.py` draws the logo and the icons, `tools/make_font.py` the lettering.

## Limits

- No sharing and no working together: one person, one browser. Two windows of the same browser do notice each other's changes.
- Word, Excel and PowerPoint files keep what the apps know; macros and rarer features are lost when saving.
- The slicer is set up for one small printer (100 × 100 × 105 mm). Another one needs its own figures in `models/js/slicer/profile.js`.
- Which films can be saved depends on the browser. Current versions of Safari, Chrome and Edge do best.

## Licence

MIT, see [LICENSE](LICENSE). `models/vendor/` holds three libraries under their own licences, which lie beside them: three.js (MIT), Manifold (Apache 2.0) and Clipper (Boost).
