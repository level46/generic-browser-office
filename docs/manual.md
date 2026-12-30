# Manual

## The start page

| What | How |
|---|---|
| Open an app | its tile; the number says how many documents it has |
| Sort by topic | *New folder*, then add files there, or use the folder symbol in an app's list |
| Change the language | EN / DE at the top; it counts for all apps |
| Light, dark, automatic | the round button beside it |
| Name for comments | *Your name…*; it stands on comments and tracked changes, also in Word and PowerPoint files |

A file is in one folder at most. Deleting a folder keeps its files.

### Backup

*Back up everything* saves one `.gboffice` file with all documents, folders, pictures, videos and imported 3D parts. Earlier versions are not in it.

*Read a backup* never replaces anything:

- a document that is not here is added,
- one that is here in the same state is left out,
- one that has been changed here since comes in beside it as "(backup)".

The line below the buttons shows when you last made a backup and how much space the suite uses.

### In all apps

- Changes are saved by themselves about a second after you stop.
- *File → Versions…* has earlier states. One is kept at most every hour, for 60 days and at most 50 for each document.
- If the same document is changed in two windows, the later save asks which one counts. Presentations put both together where they can.
- Drag a file onto a list to open it there.
- `Ctrl` is `⌘` on a Mac.

## Texts

Templates, paragraph styles, fonts, colours, columns, nested lists, checklists, tables, pictures, footnotes, table of contents, header and footer.

- `- `, `1. `, `[ ] `, `# ` and `> ` at the start of a line begin lists, headings and quotations. *Format → Format while typing* turns that off.
- Header and footer can hold `{page}`, `{pages}`, `{date}` and `{title}`. They print in Chrome and Edge.
- *Review* has comments with replies and tracked changes. Tracked are typing and deleting, not formatting.
- Word files keep styles, footnotes, comments, tracked changes, columns, header and footer. Text boxes and shapes are left out when opening.

## Tables

- In English formulas look like `=SUM(A1:A3,2.5)`, in German like `=SUMME(A1:A3;2,5)`. Files always hold the English form, so both languages can open each other's tables.
- In English a date is typed `31/12/2026`, in German `31.12.2026`; `2026-12-31` works in both.
- Drag the corner of a selection to continue numbers, dates, weekdays and months.
- *Data* sorts, filters, adds drop-down lists and conditional formatting; *Insert* has charts, pivot tables, checkboxes and notes.
- Excel files keep merged cells, frozen panes, notes, drop-down lists and conditional formatting. Charts stay in Tables. Save `.xls` and `.ods` as `.xlsx` first.
- CSV files are written with `,` in English and `;` in German. Both can be read.

## Presentations

- *View* switches between the slides, an outline as text and the slide sorter.
- *Present* starts the show; `F5` starts at the current slide. *With presenter view* opens a second window with notes, clock and the next slide.
- During the show: arrow keys, `L` laser pointer, `D` draw, `E` delete the drawing, `G` all slides, `Esc` end.
- PowerPoint files keep charts with their data, animations, comments, notes, video and sound. SmartArt is left out when opening, music for the whole show when saving.

## Drawing

| Key | Tool | Key | Tool |
|---|---|---|---|
| `B` | brush | `M` | rectangular or elliptical selection |
| `N` | pencil | `O` | lasso |
| `J` | airbrush | `W` | magic wand |
| `K` | marker | `V` | move |
| `E` | eraser | `C` | crop |
| `R` | smudge | `T` | text |
| `S` | clone stamp | `I` | eyedropper |
| `G` | fill, gradient | `H` | hand |
| `L` | line | `Z` | zoom |
| `U` | rectangle, ellipse, shape | `X` / `D` | swap colours / black and white |

Pictures can be up to 8192 × 8192 pixels. OpenRaster (`.ora`) keeps the layers and opens in GIMP and Krita.

## Models

- Draw a rectangle (`R`) on the ground or on any face, then pull it up or push it in with *Push/Pull* (`P`). Walls are `W`.
- Type a size while a tool is running: `2.4`, `30cm`, `240+12` or `120;80`. Arrow keys lock an axis.
- Inside a group, parts that cut only reach the other parts of that group.
- *Walk-through* (`G`) takes you through the model at eye height.
- *Plans and views* prints floor plans and views to scale, as PDF or SVG.
- For printing, save STL or 3MF, or use the built-in slicer. It is set up for a small printer (Monoprice Cadet, 100 × 100 × 105 mm); the figures are in `models/js/slicer/profile.js`.

## Films

- Drag the red edges of a clip to trim it, drag the clip to move it, split at the playhead.
- *Morph* bends one picture into the next.
- The export runs on your device; keep the page open meanwhile. The dialog says what this browser cannot write.
- HEVC videos and HEIC photos only open where the browser knows them, mostly in Safari.

## How it works

Everything is in the IndexedDB database `gbof`: `docs` (name, folder, times), `data` (the content), `versions`, `folders`, `files` (pictures, videos, meshes).

A document names its files by an address such as `../files/img/<id>`. There is no such file on the server: `sw.js` takes the request and answers from the database, in pieces if a video asks for them. That is why the suite needs a service worker, and why the apps wait for it before they open a document (`shared/start.js`).

Files that no document uses any more are deleted once a day when the start page is open, at the earliest a day after they were added.

A backup is the line `GBOF1`, the length of the index, the index as JSON, then all files one after the other. What comes in is checked by `shared/checks.js`; text, tables and slides are cleaned once more when they are opened.

### Languages

The texts stand in German in the code, inside `txt('…')`, and `shared/english.js` has a line `German = English` for each. `{0}` is what the app puts in. A key with a mark behind it, such as `Teile§drawing`, is the same word with another meaning. `npm test` finds texts without English.
