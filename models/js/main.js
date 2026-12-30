/**
 * Modellieren: the list of your 3D models
 * (#), and the editor (#<id>). Organised like Tabellen, Texte, Präsentationen and Zeichnen: saved
 * automatically, versions, folders; changes made in another window show up on their own.
 */
import '../../shared/start.js';
import { txt, LOCALE } from '../../shared/lang.js';
import { loadManifold, evaluate, pruneCache, exportParts, planAt, meshData } from './geom.js';
import { Viewport } from './view.js';
import { createTools, TOOL_ORDER, contextObject, worldRot, toParent } from './tools.js';
import { createPanels } from './panels.js';
import { faceRegion, adjacency } from './faces.js';
import { toSTL, to3MF, toOBJ, toGLB, parseSTL, parseOBJ, packMesh, unpackMesh, settle, download } from './io.js';
import { planSheet, viewsSheet, toSVG, toPDF } from './drawing.js';
import { parseLength, parseLengths, parseAngle, formatLength, formatArea, formatVolume, formatAngle } from './units.js';
import {
  newModel, makeObject, byId, childrenOf, descendants, cloneObjects, removeObjects, uid, v3, quat, applyMat4, worldMatrix,
  invertMat4, COLORS, polyArea, isHidden, typeName,
} from './model.js';
import { roomArea } from './arch.js';
import { finishTyping, settle as saveAll } from '../../shared/autosave.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { dialog, el, row, select } from '../../tables/js/ui.js';
import { attachTooltips } from '../../shared/tooltip.js';
import { openSliceDialog } from './slicer/dialog.js';
import { createWalk } from './walk.js';
import {
  createModel, deleteModel, getModel, getVersion, listModels, listVersions, saveModel,
  uploadImage, uploadMesh, fetchMesh,
} from './store.js';

const $ = (id) => document.getElementById(id);
const KIND = 'models';
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
let models = [];
let folders = null;
let folderFilter = null;
let openDoc = null;

const show = (view) => { document.body.dataset.view = view; dispatchEvent(new Event('resize')); };
const parseHash = () => { const m = location.hash.match(/^#(\d+)$/); return m ? Number(m[1]) : null; };
const fmtDate = (sqlUtc) => new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const icon = (paths) => { const s = document.createElement('span'); s.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`; return s.firstChild; };
const COPY_ICON = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';

// ================================================================ list

function homeError(msg) { const p = $('home-error'); p.textContent = msg; p.hidden = !msg; }
async function reloadFolders() { folders = await loadFolders().catch(() => folders); renderList(); }

function renderList() {
  const byOwner = models;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, KIND, byOwner), folderFilter, (v) => { folderFilter = v; renderList(); });
  const list = folders ? byOwner.filter((x) => inFolder(folders, KIND, x, folderFilter)) : byOwner;
  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Modelle. Lege ein Haus oder ein Bauteil an, oder öffne eine STL-Datei.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Modelle liegen in Ordnern.') : txt('In diesem Ordner sind keine Modelle.');
  $('home-list').replaceChildren(...list.map((d) => {
    const folder = folders?.folderOf(KIND, d.id);
    return el('li', {},
      el('a', { class: 'wb-open', href: `#${d.id}`, title: txt`Zuletzt geändert ${fmtDate(d.updated_at)}` },
        d.thumb ? el('img', { class: 'model-thumb', src: d.thumb, alt: '', loading: 'lazy' }) : el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'wb-text' }, el('span', { class: 'wb-name' }, d.name), el('span', { class: 'wb-meta' }, fmtDate(d.updated_at)),
          folder && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folder.name) : null)),
      folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${d.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, KIND, d.id, reloadFolders) }, folderIcon()) : null,
      el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${d.name} anlegen`, onclick: (e) => cloneModel(d, e.currentTarget) }, icon(COPY_ICON)),
      el('button', { class: 'wb-btn wb-del', type: 'button', title: txt('Löschen'), 'aria-label': txt`${d.name} löschen`, onclick: () => removeModel(d) }, '×'),
    );
  }));
}

async function loadList() {
  try {
    [models, folders] = await Promise.all([listModels(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) { homeError(err.message); }
}

function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(models.map((t) => t.name));
  let n = 1, c;
  do c = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`; while (taken.has(c) && ++n);
  return c;
}
async function cloneModel(d, btn) {
  btn.disabled = true;
  try { const doc = await getModel(d.id); await createModel(copyName(d.name), doc.data); await loadList(); }
  catch (err) { homeError(err.message); } finally { btn.disabled = false; }
}
async function removeModel(d) {
  const q = txt`„${d.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(q)) return;
  try { await deleteModel(d.id); await loadList(); } catch (err) { homeError(err.message); }
}



// ================================================================ templates

function templateHouse() {
  const m = newModel('arch');
  const t = 365, W = 10000, D = 8000;
  const wall = makeObject('wall', { name: txt('Außenwände'), path: [[0, 0], [W, 0], [W, D], [0, D]], closed: true, t, h: 2750, storey: 'eg', openings: [
    { id: uid(), kind: 'door', at: 1500, w: 1010, h: 2135, sill: 0 },
    { id: uid(), kind: 'window', at: 5500, w: 1760, h: 1385, sill: 885 },
    { id: uid(), kind: 'window', at: W + 2500, w: 1260, h: 1385, sill: 885 },
    { id: uid(), kind: 'window', at: W + D + 2000, w: 2510, h: 2010, sill: 260 },
    { id: uid(), kind: 'window', at: W + D + 6500, w: 1260, h: 1385, sill: 885 },
  ] });
  const slab = makeObject('extrude', { name: txt('Bodenplatte'), pts: [[0, 0], [W + t, 0], [W + t, D + t], [0, D + t]], h: -250, pos: [-t / 2, -t / 2, 0], color: COLORS.slab, storey: 'eg' });
  const roof = makeObject('roof', { name: txt('Satteldach'), w: W + t, d: D + t, style: 'gable', pitch: 38, over: 500, thick: 0, pos: [-t / 2, -t / 2, 2750], storey: 'eg' });
  const room = makeObject('room', { name: txt('Wohnen'), pts: [[0, 0], [W - t, 0], [W - t, D - t], [0, D - t]], pos: [t / 2, t / 2, 2], storey: 'eg' });
  m.objects.push(slab, wall, roof, room);
  return m;
}
function templateCase() {
  const m = newModel('mech');
  const W = 80, D = 55, H = 28, t = 2;
  const g = makeObject('group', { name: txt('Gehäuse unten') });
  const base = makeObject('box', { name: txt('Schale'), size: [W, D, H], corner: 4, shell: { t, open: 'top' }, parent: g.id });
  const bosses = [[6, 6], [W - 6, 6], [W - 6, D - 6], [6, D - 6]].map(([x, y], i) => makeObject('boss', { name: txt`Dom ${i + 1}`, r: 3, hole: 1.25, h: 6, pos: [x, y, t], parent: g.id }));
  const usb = makeObject('box', { name: txt('USB-Ausschnitt'), size: [t + 2, 12, 7], op: 'cut', pos: [-1, D / 2 - 6, t + 3], parent: g.id, color: COLORS.part });
  const pcb = makeObject('box', { name: txt('Platine (Platzhalter)'), size: [W - 12, D - 12, 1.6], pos: [6, 6, t + 6], color: '#2e7d32', hidden: false });
  const lid = makeObject('box', { name: txt('Deckel'), size: [W, D, t], corner: 4, pos: [0, D + 15, 0] });
  const lip = makeObject('box', { name: txt('Deckelrand'), size: [W - 2 * t - 0.4, D - 2 * t - 0.4, 2], corner: 2, shell: { t: 1.2, open: 'top' }, pos: [t + 0.2, D + 15 + t + 0.2, t] });
  m.objects.push(g, base, ...bosses, usb, pcb, lid, lip);
  return m;
}

function newModelDialog() {
  const name = el('input', { value: txt('Neues Modell'), maxlength: '120', 'aria-label': 'Name' });
  let kind = 'house';
  const kinds = [['house', txt('Haus (Vorlage)'), txt('Wände mit Tür und Fenstern, Bodenplatte, Satteldach – in Metern.')], ['arch', txt('Gebäude (leer)'), txt('Leer, in Metern, mit Erdgeschoss.')], ['case', txt('Gehäuse (Vorlage)'), txt('Elektronik-Gehäuse mit Schraubdomen, USB-Ausschnitt und Deckel – in Millimetern.')], ['mech', txt('Bauteil (leer)'), txt('Leer, in Millimetern, für den 3D-Druck.')]];
  const desc = el('p', { class: 'muted small' }, kinds[0][2]);
  const pills = el('div', { class: 'quick' }, ...kinds.map(([k, label, d]) => el('button', { type: 'button', class: `pill${k === kind ? ' primary' : ''}`, 'data-k': k, onclick: (e) => {
    kind = k;
    desc.textContent = d;
    for (const b of pills.children) b.classList.toggle('primary', b.dataset.k === k);
    if (/^(Neues|Haus|Gehäuse|Bauteil|Gebäude|New|House|Case|Part|Building)/.test(name.value)) name.value = { house: txt('Haus'), arch: txt('Gebäude'), case: txt('Gehäuse'), mech: txt('Bauteil') }[k];
  } }, label)));
  name.value = txt('Haus');
  dialog(txt('Neues 3D-Modell'), [row('Name', name), pills, desc], [
    { label: txt('Abbrechen') },
    { label: txt('Anlegen'), primary: true, onclick: () => { const m = kind === 'house' ? templateHouse() : kind === 'case' ? templateCase() : newModel(kind); startNew(name.value.trim() || txt('Modell'), m); } },
  ]);
  setTimeout(() => name.select(), 30);
}

async function startNew(name, model) {
  show('loading');
  try {
    const meta = await createModel(name.slice(0, 120), model);
    pending = { id: meta.id, model };
    location.hash = String(meta.id);
  } catch (err) { show('home'); homeError(err.message); }
}
let pending = null;

$('home-new').addEventListener('click', newModelDialog);
$('home-open').addEventListener('click', () => $('open-file').click());
$('open-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); });
$('home').addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
$('home').addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); openFile(f); } });

/** A file from the list page: a model file opens as a model, STL/OBJ as a new part model. */
async function openFile(file) {
  try {
    if (/\.json$/i.test(file.name)) {
      const data = JSON.parse(await file.text());
      if (data?.v !== 1 || !Array.isArray(data.objects)) throw new Error(txt('Das ist keine Modelldatei aus Modellieren'));
      delete data.thumb;
      return startNew(file.name.replace(/(\.gbmodel)?\.json$/i, ''), data);
    }
    await ensureGeometry();
    const m = newModel('mech');
    const obj = await importMesh(file);
    m.objects.push(obj);
    await startNew(file.name.replace(/\.[^.]+$/, '') || 'Import', m);
  } catch (err) { show('home'); homeError(err.message); }
}

// ================================================================ the editor

let geometryReady = null;
const ensureGeometry = () => (geometryReady ||= loadManifold());

const view = new Viewport($('stage'), $('labels'));
const DEFAULT_SETTINGS = {
  color: '#d9dee5', wallT: 240, wallH: 2500, wallAlign: 'center', doorW: 1010, doorH: 2135, winW: 1260, winH: 1385, winSill: 885,
  roofStyle: 'gable', roofPitch: 35, roofOver: 400, roofThick: 0, slabT: 250, areaShape: 'rect', holeD: 3.2, holeDepth: 0, bossD: 6, bossHole: 2.5, bossH: 6,
};
let settings = { ...DEFAULT_SETTINGS };
try { Object.assign(settings, JSON.parse(localStorage.getItem('gbof.models') || '{}')); } catch { /* defaults */ }

const app = {
  model: newModel('mech'),
  view,
  sel: new Set(),
  ctx: null,
  lock: null,
  settings,
  result: null,
  meshes: new Map(),
  hiddenStoreys: new Set(),
  activeStorey: null,
  selectedDim: null,
  saveSettings() { localStorage.setItem('gbof.models', JSON.stringify(settings)); },
  fmt: (mm, withUnit = true) => formatLength(mm, app.model.unit, { withUnit }),
  fmtA: formatAngle,
  fmtArea: (a) => formatArea(a, app.model.unit),
  fmtVolume: (v) => formatVolume(v, app.model.unit),
  parse: (s) => parseLength(s, app.model.unit),
  parseList: (s) => parseLengths(s, app.model.unit),
  parseAngle,
};

// ---------------------------------------------------------------- evaluation and display

let adjCache = null;
function show3d(model, result) {
  const colors = new Map(model.objects.map((o) => [o.id, o.color]));
  view.setResult(result, (id) => colors.get(id));
  adjCache = null;
  // Labels: rooms with their areas, dimension texts.
  const labels = [];
  for (const f of result.flats) {
    const o = byId(model, f.id);
    if (o?.type !== 'room') continue;
    const loop = f.outline[0];
    const c = loop.reduce((s, p) => v3.add(s, p), [0, 0, 0]).map((x) => x / loop.length);
    labels.push({ p: c, text: `${o.name}\n${formatArea(roomArea(o.pts), 'm')}`, cls: 'room' });
  }
  const segs = [], selSegs = [];
  for (const d of model.dims) {
    const a2 = v3.add(d.a, d.off), b2 = v3.add(d.b, d.off);
    const list = d.id === app.selectedDim ? selSegs : segs;
    list.push([d.a, a2], [d.b, b2], [a2, b2]);
    labels.push({ p: v3.lerp(a2, b2, 0.5), text: app.fmt(v3.dist(d.a, d.b)), cls: 'dim' });
  }
  view.setDims(segs, selSegs);
  view.setLabels(labels);
}

function refresh3d() {
  if (!geometryReady) return;
  pruneCache(app.model);
  app.result = evaluate(app.model, { hiddenStoreys: app.hiddenStoreys, meshes: app.meshes });
  show3d(app.model, app.result);
  view.setSelection([...app.sel]);
  updateGrid();
  app.updateHandles?.();
}

function updateGrid() {
  const bb = app.result?.bbox;
  const size = bb ? Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], 0) : 0;
  const arch = app.model.kind === 'arch';
  const step = arch ? 1000 : 10;
  view.buildGrid({ z: app.storeyZ(), step, extent: Math.max(size * 1.5, arch ? 20000 : 200) });
}

// A preview while a tool drags: applied to a copy, shown, never saved.
let liveFn = null, liveQueued = false;
app.live = (fn) => {
  liveFn = fn;
  if (liveQueued) return;
  liveQueued = true;
  requestAnimationFrame(() => {
    liveQueued = false;
    if (!liveFn) return;
    const copy = structuredClone(app.model);
    liveFn(copy);
    try {
      const r = evaluate(copy, { hiddenStoreys: app.hiddenStoreys, meshes: app.meshes });
      show3d(copy, r);
      view.setSelection([...app.sel]);
    } catch (err) { console.warn(err); }
  });
};
app.endLive = () => { if (!liveFn) return; liveFn = null; refresh3d(); };

// ---------------------------------------------------------------- undo and changes

const undoStack = [], redoStack = [];
app.commit = (label, fn) => {
  undoStack.push({ label, data: JSON.stringify(app.model) });
  if (undoStack.length > 150) undoStack.shift();
  redoStack.length = 0;
  fn(app.model);
  // Selection of objects that are gone.
  app.sel = new Set([...app.sel].filter((id) => byId(app.model, id)));
  if (app.ctx && !byId(app.model, app.ctx)) app.ctx = null;
  if (app.selectedDim && !app.model.dims.some((d) => d.id === app.selectedDim)) app.selectedDim = null;
  afterChange();
};
function afterChange() {
  refresh3d();
  panels.render();
  updateUndo();
  scheduleSave();
}
app.undo = () => {
  const u = undoStack.pop();
  if (!u) return;
  redoStack.push({ label: u.label, data: JSON.stringify(app.model) });
  app.model = JSON.parse(u.data);
  app.sel = new Set([...app.sel].filter((id) => byId(app.model, id)));
  if (app.ctx && !byId(app.model, app.ctx)) app.ctx = null;
  afterChange();
};
app.redo = () => {
  const r = redoStack.pop();
  if (!r) return;
  undoStack.push({ label: r.label, data: JSON.stringify(app.model) });
  app.model = JSON.parse(r.data);
  afterChange();
};
function updateUndo() {
  $('btn-undo').disabled = !undoStack.length;
  $('btn-redo').disabled = !redoStack.length;
  $('btn-undo').title = undoStack.length ? txt`Rückgängig: ${undoStack.at(-1).label}` : txt('Rückgängig');
  $('btn-redo').title = redoStack.length ? txt`Wiederholen: ${redoStack.at(-1).label}` : txt('Wiederholen');
}

// ---------------------------------------------------------------- selection, groups, storeys

app.setSelection = (ids) => {
  app.sel = new Set(ids);
  if (app.sel.size) app.selectedDim = null;
  view.setSelection([...app.sel]);
  panels.render();
  updateDimsView();
  app.updateHandles?.(true);
};
function updateDimsView() { if (app.result) show3d(app.model, app.result); view.setSelection([...app.sel]); }
app.selectDim = (id) => { app.selectedDim = id; app.sel = new Set(); view.setSelection([]); panels.render(); updateDimsView(); };
app.dimAt = (sx, sy) => {
  let best = null;
  for (const d of app.model.dims) {
    const a = view.toScreen(v3.add(d.a, d.off)), b = view.toScreen(v3.add(d.b, d.off));
    const abx = b.x - a.x, aby = b.y - a.y, l2 = abx * abx + aby * aby || 1;
    const t = Math.max(0, Math.min(1, ((sx - a.x) * abx + (sy - a.y) * aby) / l2));
    const dist = Math.hypot(a.x + abx * t - sx, a.y + aby * t - sy);
    if (dist < 8 && (!best || dist < best.d)) best = { d: dist, id: d.id };
  }
  return best?.id || null;
};
app.region = (tri) => {
  if (!app.result) return null;
  adjCache ||= adjacency(app.result.solid.tri);
  return faceRegion(app.result.solid, tri, adjCache);
};
app.setContext = (id) => {
  app.ctx = id;
  app.sel = new Set();
  panels.render();
  view.setSelection([]);
  document.body.classList.toggle('in-group', !!id);
};
app.enterGroup = (id) => { app.setContext(id); app.toast(txt`In Gruppe „${byId(app.model, id)?.name || txt('Gruppe')}“ – Doppelklick daneben oder Esc schließt sie`); };
app.exitGroup = () => { const up = app.ctx ? byId(app.model, app.ctx)?.parent ?? null : null; const was = app.ctx; app.setContext(up); if (was) app.setSelection([was]); };
$('ctx-close').addEventListener('click', () => app.exitGroup());

app.storey = () => app.model.storeys.find((s) => s.id === app.activeStorey) || app.model.storeys[0] || null;
app.storeyZ = () => app.storey()?.z ?? 0;
app.setStorey = (id) => { app.activeStorey = id; updateGrid(); panels.render(); renderStoreyPicker(); if (sectionOn) setSection(true); walk.refloor(); };
app.toggleStorey = (id) => { if (app.hiddenStoreys.has(id)) app.hiddenStoreys.delete(id); else app.hiddenStoreys.add(id); refresh3d(); panels.render(); };
app.copyStorey = () => {
  const s = app.storey();
  if (!s) return;
  const last = app.model.storeys.at(-1);
  const id = uid();
  app.commit(txt('Stockwerk kopieren'), (m) => {
    m.storeys.push({ id, name: txt`${s.name} (Kopie)`, z: last.z + last.h, h: s.h });
    const tops = m.objects.filter((o) => o.storey === s.id && !o.parent && o.type !== 'roof');
    const copies = cloneObjects(m, tops.map((o) => o.id));
    for (const c of copies) { if (!c.parent || !copies.some((x) => x.id === c.parent)) c.pos = [c.pos[0], c.pos[1], c.pos[2] + (last.z + last.h - s.z)]; c.storey = id; }
    m.objects.push(...copies);
  });
  app.setStorey(id);
};

app.addFlat = (type, f, x0, y0, props) => {
  const host = f.host ? byId(app.model, f.host) : null;
  const parent = app.ctx;
  const pos = v3.add(f.o, v3.add(v3.scale(f.u, x0), v3.scale(f.v, y0)));
  const place = toParent(app.model, parent, pos, quat.fromBasis(f.u, f.v, f.n));
  const o = makeObject(type, { ...props, parent, pos: place.pos, rot: place.rot, color: host?.color && host.type !== 'room' ? host.color : settings.color === DEFAULT_SETTINGS.color && app.model.kind === 'arch' ? COLORS.wall : settings.color, storey: app.storey()?.id });
  if (f.onFace) o.onFace = true;
  app.commit(txt`${typeName(type)} gezeichnet`, (m) => m.objects.push(o));
  app.setSelection([o.id]);
  app.hint(txt('Jetzt mit Drücken/Ziehen (P) hochziehen – oder in eine Fläche hineindrücken, um auszuschneiden.'));
};
app.addObject = (o, { keepTool = false } = {}) => {
  if (o.parent === undefined) o.parent = app.ctx;
  app.commit(txt`${typeName(o.type)} eingefügt`, (m) => m.objects.push(o));
  app.setSelection([o.id]);
  if (!keepTool) return;
};

app.boxOf = (ids) => {
  const r = app.result;
  const want = new Set();
  for (const id of ids) { want.add(id); for (const d of descendants(app.model, id)) want.add(d.id); }
  const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const grow = (x, y, z) => { box.min[0] = Math.min(box.min[0], x); box.min[1] = Math.min(box.min[1], y); box.min[2] = Math.min(box.min[2], z); box.max[0] = Math.max(box.max[0], x); box.max[1] = Math.max(box.max[1], y); box.max[2] = Math.max(box.max[2], z); };
  if (r) {
    const { pos, tri, owner } = r.solid;
    for (let t = 0; t < owner.length; t++) if (owner[t] >= 0 && want.has(r.ids[owner[t]])) for (let k = 0; k < 3; k++) { const v = tri[t * 3 + k] * 3; grow(pos[v], pos[v + 1], pos[v + 2]); }
    for (const list of [r.ghosts, r.flats, r.loose]) for (const g of list) if (want.has(g.id)) for (let i = 0; i < g.pos.length; i += 3) grow(g.pos[i], g.pos[i + 1], g.pos[i + 2]);
  }
  if (!Number.isFinite(box.min[0])) {
    for (const id of ids) grow(...applyMat4(worldMatrix(app.model, id), [0, 0, 0]));
  }
  return Number.isFinite(box.min[0]) ? box : null;
};

app.duplicate = () => {
  const ids = [...app.sel];
  if (!ids.length) return;
  let tops = [];
  const bb = app.boxOf(ids);
  const shift = bb ? Math.max(10, Math.round((bb.max[0] - bb.min[0]) * 1.2)) : 100;
  app.commit(txt('Duplizieren'), (m) => {
    const copies = cloneObjects(m, ids);
    for (const c of copies) if (!copies.some((x) => x.id === c.parent)) c.pos = [c.pos[0] + shift, c.pos[1], c.pos[2]];
    m.objects.push(...copies);
    tops = copies.filter((c) => !copies.some((x) => x.id === c.parent)).map((c) => c.id);
  });
  app.setSelection(tops);
};
app.mirror = (axis) => {
  const ids = [...app.sel];
  if (!ids.length) return;
  const bb = app.boxOf(ids);
  if (!bb) return;
  const c = (bb.min[axis] + bb.max[axis]) / 2;
  let tops = [];
  app.commit(txt('Spiegeln'), (m) => {
    const copies = cloneObjects(m, ids);
    m.objects.push(...copies);
    tops = copies.filter((x) => !copies.some((y) => y.id === x.parent)).map((x) => x.id);
    // A mirrored copy next to the original: mirror the world position, flip the scale on that axis.
    for (const id of tops) {
      const o = byId(m, id);
      const w = applyMat4(worldMatrix(m, id), [0, 0, 0]);
      const target = [...w];
      target[axis] = 2 * c - w[axis] + (bb.max[axis] - bb.min[axis]) * 1.15 * (axis === 0 ? 1 : 1);
      const pm = o.parent ? worldMatrix(m, o.parent) : null;
      o.pos = pm ? applyMat4(invertMat4(pm), target) : target;
      // Flip along the world axis: in the object's frame that is the axis most aligned with it.
      const q = worldRot(m, id);
      const local = [0, 1, 2].map((k) => Math.abs(quat.rotate(q, [0, 0, 0].map((_, i) => (i === k ? 1 : 0)))[axis]));
      const k = local.indexOf(Math.max(...local));
      o.scl = (o.scl || [1, 1, 1]).map((s, i) => (i === k ? -s : s));
    }
  });
  app.setSelection(tops);
};
app.group = () => {
  const ids = [...app.sel].filter((id) => byId(app.model, id));
  if (!ids.length) return;
  const g = makeObject('group', { parent: app.ctx, name: txt`Gruppe ${app.model.objects.filter((o) => o.type === 'group').length + 1}` });
  app.commit(txt('Gruppieren'), (m) => {
    m.objects.push(g);
    for (const id of ids) byId(m, id).parent = g.id;
    // Keep the order: the group sits where its first member was.
    const first = m.objects.findIndex((o) => ids.includes(o.id));
    m.objects = m.objects.filter((o) => o.id !== g.id);
    m.objects.splice(first, 0, g);
  });
  app.setSelection([g.id]);
};
app.ungroup = () => {
  const gs = [...app.sel].map((id) => byId(app.model, id)).filter((o) => o?.type === 'group');
  if (!gs.length) return;
  const freed = [];
  app.commit(txt('Gruppe auflösen'), (m) => {
    for (const g0 of gs) {
      const g = byId(m, g0.id);
      const gm = g.parent ? worldMatrix(m, g.parent) : null;
      for (const k of childrenOf(m, g.id)) {
        // Keep it where it is in the world.
        const w = applyMat4(worldMatrix(m, k.id), [0, 0, 0]);
        const rot = worldRot(m, k.id);
        k.parent = g.parent ?? null;
        const place = toParent(m, k.parent, w, rot);
        k.pos = place.pos;
        k.rot = place.rot;
        if (g.scl) k.scl = (k.scl || [1, 1, 1]).map((s, i) => s * g.scl[i]);
        freed.push(k.id);
      }
      m.objects = m.objects.filter((o) => o.id !== g.id);
      void gm;
    }
  });
  app.setSelection(freed);
};
app.deleteSelection = () => {
  if (app.selectedDim) { const id = app.selectedDim; app.commit(txt('Bemaßung löschen'), (m) => { m.dims = m.dims.filter((d) => d.id !== id); }); return; }
  const ids = [...app.sel].filter((id) => !byId(app.model, id)?.locked);
  if (!ids.length) return;
  app.commit(txt('Löschen'), (m) => removeObjects(m, ids));
  app.setSelection([]);
};
app.align = (mode) => {
  const ids = [...app.sel];
  if (ids.length < 2) return;
  const boxes = ids.map((id) => [id, app.boxOf([id])]).filter(([, b]) => b);
  const ref = boxes[0][1];
  app.commit(mode === 'min' ? txt('Bündig') : txt('Mittig'), (m) => {
    for (const [id, b] of boxes.slice(1)) {
      const o = byId(m, id);
      const dx = mode === 'min' ? ref.min[0] - b.min[0] : (ref.min[0] + ref.max[0]) / 2 - (b.min[0] + b.max[0]) / 2;
      const dy = mode === 'min' ? ref.min[1] - b.min[1] : (ref.min[1] + ref.max[1]) / 2 - (b.min[1] + b.max[1]) / 2;
      const d = o.parent ? quat.rotate(quat.conj(worldRot(m, o.parent)), [dx, dy, 0]) : [dx, dy, 0];
      o.pos = v3.add(o.pos, d);
    }
  });
};

// Rubber band selection.
app.rubberBand = (x0, y0, x1, y1) => {
  const r = $('rubber');
  if (x0 === null) { r.hidden = true; return; }
  r.hidden = false;
  Object.assign(r.style, { left: `${Math.min(x0, x1)}px`, top: `${Math.min(y0, y1)}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
  r.classList.toggle('crossing', x1 < x0);
};
app.selectInRect = (x0, y0, x1, y1, add) => {
  const crossing = x1 < x0;
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)], [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  const picked = new Set(add ? app.sel : []);
  for (const o of childrenOf(app.model, app.ctx)) {
    if (isHidden(app.model, o, app.hiddenStoreys)) continue;
    const bb = app.boxOf([o.id]);
    if (!bb) continue;
    const corners = [];
    for (const x of [bb.min[0], bb.max[0]]) for (const y of [bb.min[1], bb.max[1]]) for (const z of [bb.min[2], bb.max[2]]) corners.push(view.toScreen([x, y, z]));
    const inside = corners.every((c) => c.x >= ax && c.x <= bx && c.y >= ay && c.y <= by);
    const touches = !(Math.max(...corners.map((c) => c.x)) < ax || Math.min(...corners.map((c) => c.x)) > bx || Math.max(...corners.map((c) => c.y)) < ay || Math.min(...corners.map((c) => c.y)) > by);
    if (crossing ? touches : inside) picked.add(o.id);
  }
  app.setSelection(picked);
};

// ---------------------------------------------------------------- status, VCB, toast

const toastEl = $('toast');
let toastTimer = 0;
app.toast = (msg) => { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200); };
app.hint = (text) => { $('hint').textContent = text || currentTool()?.hint || ''; };
// The box grows with what it shows (e.g. "96,5 × 55 × 2 mm"), and with what is typed.
const fitVcb = () => { const v = $('vcb'); v.style.setProperty('--chars', String(Math.max(0, v.value.length + 2))); };
app.vcb = (label, value) => { $('vcb-label').textContent = label; if (document.activeElement !== $('vcb')) $('vcb').value = value; fitVcb(); };
$('vcb').addEventListener('input', fitVcb);
app.snapLabel = (text, pos) => {
  const s = $('snaplabel');
  s.hidden = !text || !pos;
  if (!text || !pos) return;
  s.textContent = text;
  s.style.transform = `translate(${Math.round(pos.x + 14)}px, ${Math.round(pos.y + 12)}px)`;
};

// ---------------------------------------------------------------- panels and tools

const panels = createPanels(app);
const tools = createTools(app);
app.updateHandles = (reset) => { if (reset) tools.select.lastSize = null; tools.select.showHandles(); };
let toolId = 'select';
const currentTool = () => tools[toolId];

const TOOL_ICONS = {
  select: '<path d="M6 3l12 9-5.5 1.2L15 20l-2.6 1.1-2.6-6.6L6 18z"/>',
  orbit: '<path d="M4 12a8 4 0 1 0 16 0a8 4 0 1 0-16 0"/><path d="M12 4a4 8 0 1 0 0 16"/><path d="M17 7l3 1-1 3"/>',
  pan: '<path d="M8 13V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6 7s-5-2-7-5l-1.5-2.5A1.5 1.5 0 0 1 7 11l1 2"/>',
  line: '<path d="M4 18L18 6"/><circle cx="4" cy="18" r="1.6"/><circle cx="18" cy="6" r="1.6"/>',
  rect: '<rect x="4" y="6" width="16" height="12"/>',
  circle: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1"/>',
  push: '<path d="M5 15h14v5H5z"/><path d="M12 13V3M8.5 6.5L12 3l3.5 3.5"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/>',
  scale: '<rect x="3" y="11" width="10" height="10"/><path d="M13 11l8-8M15 3h6v6"/>',
  tape: '<path d="M3 17l14-14 4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  dim: '<path d="M4 6v12M20 6v12M4 12h16"/><path d="M7 9l-3 3 3 3M17 9l3 3-3 3"/>',
  paint: '<path d="M4 15l7-7 6 6-7 7H4z"/><path d="M14 5l3-3 5 5-3 3"/><path d="M19 15c1.5 2 2 3 2 4a2 2 0 0 1-4 0c0-1 .5-2 2-4z"/>',
  erase: '<path d="M4 16l9-9 6 6-6 6H8z"/><path d="M8 19h12"/>',
  wall: '<path d="M3 20h18M5 20V7h14v13M5 11h14M5 15.5h14M10 7v4M14 11v4.5M9 15.5V20"/>',
  door: '<path d="M6 21V4h12v17M6 21h12"/><circle cx="15" cy="13" r="1"/>',
  window: '<rect x="5" y="5" width="14" height="14"/><path d="M12 5v14M5 12h14"/>',
  slab: '<path d="M3 15l9-5 9 5-9 5z"/><path d="M3 15v2l9 5 9-5v-2"/>',
  room: '<path d="M4 4h16v16H4z"/><path d="M8 14h8M10 10h4"/>',
  roof: '<path d="M2 13L12 4l10 9"/><path d="M5 11v9h14v-9"/>',
  hole: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>',
  boss: '<path d="M3 20h18M8 20V9a4 4 0 0 1 8 0v11"/><path d="M11 20v-9h2v9"/>',
};
const KEY_NAME = (k) => (k === ' ' ? txt('Leertaste') : k.toUpperCase());

function renderTools() {
  const kind = app.model.kind;
  const groups = [['base', 'view'], ['draw'], ['edit'], [kind === 'arch' ? 'arch' : 'mech']];
  const box = $('tools');
  box.replaceChildren();
  for (const g of groups) {
    const ids = TOOL_ORDER.filter((id) => g.includes(tools[id].group));
    if (!ids.length) continue;
    if (box.children.length) box.append(el('hr'));
    for (const id of ids) {
      const t = tools[id];
      const b = el('button', { type: 'button', class: `tool${id === toolId ? ' on' : ''}`, 'data-tip': t.label, 'data-key': KEY_NAME(t.key), 'aria-label': t.label, 'aria-pressed': String(id === toolId), onclick: () => setTool(id) });
      b.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOL_ICONS[id] || ''}</svg>`;
      box.append(b);
    }
  }
  // Other kind's tools hide in a menu entry ("Werkzeuge").
}

function setTool(id) {
  if (!tools[id]) return;
  currentTool()?.stop?.();
  toolId = id;
  app.lock = null;
  currentTool().start?.();
  renderTools();
  const t = currentTool();
  $('opt-name').textContent = t.label;
  $('opt-items').replaceChildren(...(t.options?.() || []));
  app.hint();
  app.vcb(txt('Maße'), '');
  $('stage').dataset.tool = id;
}
app.setTool = setTool;
app.currentToolId = () => toolId;
app.stage = () => stage;

// ---------------------------------------------------------------- pointer input

const stage = $('stage');
const pointers = new Map();
let gesture = null, orbitDrag = null, lastTap = null;
const evt = (e, pressed) => {
  const r = stage.getBoundingClientRect();
  return { sx: e.clientX - r.left, sy: e.clientY - r.top, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, button: e.button, touch: e.pointerType === 'touch', pressed };
};

stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('pointerdown', (e) => {
  if (!geometryReady || !openDoc) return;
  try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  stage.focus({ preventScroll: true });
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  if (e.pointerType === 'touch' && pointers.size >= 2) {
    // A second finger: no tool action, move the view instead.
    currentTool().cancel?.();
    const pts = [...pointers.values()];
    gesture = { cx: (pts[0].x + pts[1].x) / 2, cy: (pts[0].y + pts[1].y) / 2, d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), n: pointers.size };
    return;
  }
  if (e.pointerType !== 'touch' && (e.button === 1 || e.button === 2)) {
    const ev = evt(e);
    orbitDrag = { x: ev.sx, y: ev.sy, pan: e.shiftKey || e.button === 1 && e.shiftKey, pivot: view.pickPoint(ev.sx, ev.sy) };
    return;
  }
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  currentTool().down?.(evt(e, true));
});
stage.addEventListener('pointermove', (e) => {
  if (!geometryReady || !openDoc) return;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  if (gesture && pointers.size >= 2) {
    const pts = [...pointers.values()];
    const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2, d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (pointers.size >= 3) view.orbit(cx - gesture.cx, cy - gesture.cy);
    else {
      view.pan(cx - gesture.cx, cy - gesture.cy);
      if (gesture.d > 10 && d > 10) { const r = stage.getBoundingClientRect(); view.zoomAt(gesture.d / d, cx - r.left, cy - r.top); }
    }
    Object.assign(gesture, { cx, cy, d });
    return;
  }
  if (orbitDrag) {
    const ev = evt(e);
    if (orbitDrag.pan || e.shiftKey) view.pan(ev.sx - orbitDrag.x, ev.sy - orbitDrag.y);
    else view.orbitAround(orbitDrag.pivot, ev.sx - orbitDrag.x, ev.sy - orbitDrag.y);
    orbitDrag.x = ev.sx; orbitDrag.y = ev.sy;
    return;
  }
  currentTool().move?.(evt(e, pointers.has(e.pointerId) && (e.buttons & 1 || e.pointerType === 'touch')));
});
const end = (e) => {
  const had = pointers.has(e.pointerId);
  pointers.delete(e.pointerId);
  if (gesture) { if (pointers.size < 2) gesture = pointers.size ? { ...gesture, swallow: true } : null; return; }
  if (orbitDrag) { orbitDrag = null; return; }
  if (!had || !geometryReady || !openDoc) return;
  if (e.type === 'pointercancel') { currentTool().cancel?.(); return; }
  const ev = evt(e, false);
  currentTool().up?.(ev);
  // Double taps on touch screens (the browser sends no dblclick there).
  if (e.pointerType === 'touch') {
    const now = Date.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(ev.sx - lastTap.sx, ev.sy - lastTap.sy) < 24) { currentTool().dbl?.(ev); lastTap = null; }
    else lastTap = { t: now, sx: ev.sx, sy: ev.sy };
  }
};
stage.addEventListener('pointerup', end);
stage.addEventListener('pointercancel', end);
stage.addEventListener('pointerleave', () => app.snapLabel(''));
stage.addEventListener('dblclick', (e) => { if (geometryReady && openDoc) currentTool().dbl?.(evt(e)); });
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!openDoc) return;
  const ev = evt(e);
  // Pinch on a trackpad arrives as ctrl+wheel; plain two-finger scrolling pans there.
  const trackpadPan = !e.ctrlKey && e.deltaMode === 0 && Math.abs(e.deltaX) > 0 && isMac;
  if (trackpadPan) { view.pan(-e.deltaX, -e.deltaY); return; }
  const k = Math.exp((e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0025)));
  view.zoomAt(k, ev.sx, ev.sy);
}, { passive: false });

// ---------------------------------------------------------------- keyboard and the "Maße" box

const vcb = $('vcb');
vcb.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const text = vcb.value.trim();
    if (!text) return;
    if (currentTool().vcb?.(text)) { vcb.value = ''; vcb.blur(); stage.focus(); }
    else app.toast(txt('Diese Eingabe passt gerade nicht – z. B. 120, 2,5m oder 120;80'));
  } else if (e.key === 'Escape') { vcb.value = ''; vcb.blur(); stage.focus(); }
});

const inField = (t) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && t !== vcb;
addEventListener('keydown', (e) => {
  if (document.body.dataset.view !== 'model' || document.querySelector('dialog[open]') || inField(e.target) || walk.active) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  if (mod && k.toLowerCase() === 'z') { e.preventDefault(); currentTool().cancel?.(); if (e.shiftKey) app.redo(); else app.undo(); return; }
  if (mod && k.toLowerCase() === 'y') { e.preventDefault(); app.redo(); return; }
  if (mod && k.toLowerCase() === 'a') { e.preventDefault(); app.setSelection(childrenOf(app.model, app.ctx).filter((o) => !isHidden(app.model, o, app.hiddenStoreys)).map((o) => o.id)); return; }
  if (mod && k.toLowerCase() === 'd') { e.preventDefault(); app.duplicate(); return; }
  if (mod && k.toLowerCase() === 'g') { e.preventDefault(); if (e.shiftKey) app.ungroup(); else app.group(); return; }
  if (mod) { if (k === 'Control' || k === 'Meta' || k === 'Alt') currentTool().keydown?.(e); return; }
  if (e.target === vcb) return;
  if (currentTool().keydown?.(e)) { e.preventDefault(); return; }
  if (k === 'Escape') { currentTool().cancel?.(); app.lock = null; if (toolId !== 'select') setTool('select'); else if (app.sel.size) app.setSelection([]); else if (app.ctx) app.exitGroup(); return; }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); app.deleteSelection(); return; }
  // Arrow keys move the view (Shift: turn it) – except in the middle of drawing or moving, and in
  // the rotate tool, where they lock the red (→), green (←) or blue (↑) direction and ↓ frees it.
  if (k.startsWith('Arrow') && !e.altKey) {
    const t = currentTool();
    if (!(t.st || t.size || t.drag || toolId === 'rotate')) {
      e.preventDefault();
      const [dx, dy] = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k] || [0, 0];
      if (e.shiftKey) view.orbit(dx * 24, -dy * 24);
      else view.pan(-dx * 50, -dy * 50);
      return;
    }
  }
  if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowUp') { e.preventDefault(); const ax = { ArrowRight: 0, ArrowLeft: 1, ArrowUp: 2 }[k]; app.lock = app.lock === ax ? null : ax; app.toast(app.lock === null ? txt('Richtung frei') : txt`Gesperrt: ${[txt('rote'), txt('grüne'), txt('blaue')][ax]} Achse`); return; }
  if (k === 'ArrowDown') { app.lock = null; return; }
  if (e.shiftKey && k === 'Z') { view.fit(); return; }
  if (k === 'g' && !e.shiftKey && !e.altKey) { e.preventDefault(); walk.toggle(); return; }
  // Numbers and the like go into the "Maße" box.
  if (/^[0-9.,;\-+*/x×°]$/.test(k) && !(k === 'x' && TOOL_KEYS.x)) { vcb.focus(); vcb.value = k; e.preventDefault(); return; }
  const id = Object.keys(tools).find((t) => tools[t].key === k.toLowerCase());
  if (id && (tools[id].group !== 'arch' || app.model.kind === 'arch') && (tools[id].group !== 'mech' || app.model.kind === 'mech')) { e.preventDefault(); setTool(id); }
});
const TOOL_KEYS = {};
for (const [id, t] of Object.entries(tools)) TOOL_KEYS[t.key] = id;

// ---------------------------------------------------------------- menus

function buildMenus() {
  const k = (s) => (isMac ? s.replace(txt('Strg+'), '⌘').replace(txt('Umschalt+'), '⇧') : s);
  const MENUS = [
    [txt('Datei'), [
      [txt('Neues Modell …'), () => newModelDialog()],
      [txt('Modelldatei öffnen …'), () => $('open-file').click()],
      [txt('Importieren (STL, OBJ) …'), () => $('import-file').click()],
      '-',
      [txt('Speichern unter …'), () => saveAs()],
      [txt('Versionen …'), () => openVersions()],
      '-',
      [txt('3D-Druck: Slicen für Monoprice Cadet …'), () => sliceDialog()],
      [txt('Für den 3D-Druck: 3MF'), () => exportAs('3mf')],
      [txt('Für den 3D-Druck: STL'), () => exportAs('stl')],
      [txt('Für andere 3D-Programme: OBJ'), () => exportAs('obj')],
      [txt('Für andere 3D-Programme: glTF (GLB)'), () => exportAs('glb')],
      [txt('Modelldatei (.json)'), () => exportAs('json')],
      '-',
      [txt('Pläne und Ansichten (PDF, SVG) …'), () => drawingsDialog()],
      [txt('Bild (PNG)'), () => exportAs('png')],
    ]],
    [txt('Bearbeiten'), [
      [txt('Rückgängig'), () => app.undo(), k(txt('Strg+Z'))],
      [txt('Wiederholen'), () => app.redo(), k(txt('Umschalt+Strg+Z'))],
      '-',
      [txt('Alles auswählen'), () => app.setSelection(childrenOf(app.model, app.ctx).map((o) => o.id)), k(txt('Strg+A'))],
      [txt('Duplizieren'), () => app.duplicate(), k(txt('Strg+D'))],
      [txt('Gruppieren'), () => app.group(), k(txt('Strg+G'))],
      [txt('Gruppe auflösen'), () => app.ungroup(), k(txt('Umschalt+Strg+G'))],
      [txt('Spiegeln links/rechts'), () => app.mirror(0)],
      [txt('Spiegeln vorne/hinten'), () => app.mirror(1)],
      [txt('Spiegeln oben/unten'), () => app.mirror(2)],
      '-',
      [txt('Löschen'), () => app.deleteSelection(), txt('Entf')],
    ]],
    [txt('Ansicht'), [
      [txt('Isometrisch'), () => view.setView('iso')],
      [txt('Von oben'), () => view.setView('top')],
      [txt('Von vorne'), () => view.setView('front')],
      [txt('Von rechts'), () => view.setView('right')],
      [txt('Von hinten'), () => view.setView('back')],
      [txt('Von links'), () => view.setView('left')],
      [txt('Alles zeigen'), () => view.fit(), k(txt('Umschalt+Z'))],
      '-',
      [txt('Perspektive / Parallel'), () => { view.setOrtho(!view.orthoMode); app.toast(view.orthoMode ? txt('Parallelprojektion') : txt('Perspektive')); }],
      [txt('Schnitt durch das Stockwerk ein/aus'), () => setSection(!sectionOn)],
      [txt('Ausschnitte zeigen ein/aus'), () => { view.showCuts = !view.showCuts; view.paint(); }],
      [txt('Rundgang (durch das Haus gehen)'), () => walk.toggle(), 'G'],
      '-',
      [txt('Seitenleiste ein/aus'), () => togglePanels()],
    ]],
    [txt('Einfügen§html'), [
      [txt('Quader'), () => insert('box')],
      [txt('Zylinder'), () => insert('cyl')],
      [txt('Kugel'), () => insert('sphere')],
      '-',
      [txt('Gehäuse (hohl, abgerundet)'), () => insert('case')],
      [txt('Platine (Platzhalter)'), () => insert('pcb')],
      [txt('Schraubdom'), () => setTool('boss')],
      '-',
      [txt('Wand …'), () => setTool('wall')],
      [txt('Dach …'), () => setTool('roof')],
      [txt('Raum …'), () => setTool('room')],
    ]],
  ];
  const nav = $('menus');
  const closers = [];
  nav.replaceChildren(...MENUS.map(([title, items]) => {
    const btn = el('button', { type: 'button', class: 'menubtn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, title);
    const list = el('div', { class: 'popmenu', role: 'menu', hidden: true }, ...items.map((it) => {
      if (it === '-') return el('hr');
      const [label, fn, key] = it;
      return el('button', { type: 'button', role: 'menuitem', onclick: () => fn() }, label, key ? el('kbd', {}, key) : null);
    }));
    const close = () => { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    closers.push(close);
    btn.addEventListener('click', () => { const open = list.hidden; closers.forEach((c) => c()); if (open) { list.hidden = false; btn.setAttribute('aria-expanded', 'true'); } });
    list.addEventListener('click', (e) => e.target.closest('button') && close());
    addEventListener('pointerdown', (e) => !btn.parentElement.contains(e.target) && close(), true);
    addEventListener('keydown', (e) => e.key === 'Escape' && close());
    return el('div', { class: 'filemenu' }, btn, list);
  }));
}
function insert(kind) {
  const bb = app.result?.bbox;
  const x = bb && Number.isFinite(bb.max[0]) ? bb.max[0] + (app.model.kind === 'arch' ? 1000 : 20) : 0;
  const z = app.storeyZ();
  const mm = app.model.kind === 'arch' ? 1000 : 20;
  if (kind === 'box') app.addObject(makeObject('box', { size: [mm, mm, mm], pos: [x, 0, z], color: settings.color }));
  else if (kind === 'cyl') app.addObject(makeObject('cyl', { r: mm / 2, h: mm, pos: [x + mm / 2, mm / 2, z], color: settings.color }));
  else if (kind === 'sphere') app.addObject(makeObject('sphere', { r: mm / 2, pos: [x + mm / 2, mm / 2, z + mm / 2], color: settings.color }));
  else if (kind === 'case') app.addObject(makeObject('box', { name: txt('Gehäuse'), size: [80, 55, 28], corner: 4, shell: { t: 2, open: 'top' }, pos: [x, 0, z] }));
  else if (kind === 'pcb') app.addObject(makeObject('box', { name: txt('Platine'), size: [70, 50, 1.6], pos: [x, 0, z], color: '#2e7d32' }));
}

let sectionOn = false;
function setSection(on) {
  sectionOn = on;
  const s = app.storey();
  view.setSection(on ? (s ? s.z + 1000 : (app.result?.bbox ? (app.result.bbox.min[2] + app.result.bbox.max[2]) / 2 : 0)) : null);
  $('btn-section').classList.toggle('on', on);
}
$('btn-section').addEventListener('click', () => setSection(!sectionOn));

function togglePanels() {
  const open = !document.body.classList.contains('panels-open');
  document.body.classList.toggle('panels-open', open);
  document.body.classList.toggle('panels-closed', !open);
  $('btn-panels').setAttribute('aria-expanded', String(open));
  requestAnimationFrame(() => view.resize());
}
$('btn-panels').addEventListener('click', togglePanels);
// Rundgang: walk through the model at eye height.
const walk = createWalk(app, view, document.querySelector('.stage-wrap'));
$('v-walk').addEventListener('click', () => walk.toggle());
for (const [id, v] of [['v-iso', 'iso'], ['v-top', 'top'], ['v-front', 'front'], ['v-right', 'right']]) $(id).addEventListener('click', () => view.setView(v));
$('v-fit').addEventListener('click', () => view.fit());
$('v-ortho').addEventListener('click', () => { view.setOrtho(!view.orthoMode); $('v-ortho').classList.toggle('on', view.orthoMode); });
$('btn-undo').addEventListener('click', () => app.undo());
$('btn-redo').addEventListener('click', () => app.redo());

function renderStoreyPicker() {
  const sp = $('storey-pick');
  const m = app.model;
  sp.hidden = !m.storeys.length;
  if (!m.storeys.length) return;
  sp.replaceChildren(...m.storeys.map((s) => el('option', { value: s.id }, s.name)));
  sp.value = app.storey()?.id || '';
}
$('storey-pick').addEventListener('change', (e) => app.setStorey(e.target.value));

// ---------------------------------------------------------------- import and export

async function importMesh(file) {
  const buf = await file.arrayBuffer();
  const lower = file.name.toLowerCase();
  let mesh;
  if (lower.endsWith('.stl')) mesh = parseSTL(buf);
  else if (lower.endsWith('.obj')) mesh = parseOBJ(new TextDecoder().decode(buf));
  else throw new Error(txt('Bitte eine STL- oder OBJ-Datei wählen'));
  if (!mesh.tri.length) throw new Error(txt('In der Datei sind keine Flächen'));
  // Files in metres or inches would come in tiny: ask when it looks like it.
  const { size } = settle(mesh.pos);
  const biggest = Math.max(...size);
  if (biggest < 5) {
    const f = prompt(txt`Das Teil ist nur ${biggest.toFixed(3)} groß. In welcher Einheit ist die Datei? (mm, cm, m oder in)`, 'm');
    const k = { mm: 1, cm: 10, m: 1000, in: 25.4 }[(f || 'mm').trim().toLowerCase()] || 1;
    for (let i = 0; i < mesh.pos.length; i++) mesh.pos[i] *= k;
  }
  const url = await uploadMesh(packMesh(mesh.pos, mesh.tri));
  app.meshes.set(url, meshData(mesh.pos, mesh.tri));
  const o = makeObject('mesh', { name: file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Import', src: url, color: COLORS.part });
  if (!app.meshes.get(url).solid) app.toast(txt('Das Teil ist nicht geschlossen: es wird gezeigt, lässt sich aber nicht schneiden'));
  return o;
}
$('import-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !openDoc) return;
  try {
    const o = await importMesh(f);
    const bb = app.result?.bbox;
    if (bb && Number.isFinite(bb.max[0])) o.pos = [bb.max[0] + 20, 0, app.storeyZ()];
    app.addObject(o);
    view.fit();
  } catch (err) { alert(err.message); }
});

const safeName = () => (openDoc?.name || txt('Modell')).replace(/[\\/:*?"<>|]+/g, '-');
async function exportAs(type) {
  try {
    if (type === 'json') { const data = { ...app.model }; delete data.thumb; return download(new TextEncoder().encode(JSON.stringify(data, null, 1)), `${safeName()}.gbmodel.json`, 'application/json'); }
    if (type === 'png') { const c = view.snapshot(2000); return c.toBlob((b) => download(b, `${safeName()}.png`, 'image/png')); }
    const parts = exportParts(app.model, { hiddenStoreys: app.hiddenStoreys, meshes: app.meshes });
    if (!parts.length) { app.toast(txt('Nichts zum Speichern – das Modell hat noch keine Körper')); return; }
    if (type === 'stl') download(toSTL(parts), `${safeName()}.stl`, 'model/stl');
    else if (type === '3mf') download(await to3MF(parts, openDoc?.name), `${safeName()}.3mf`, 'model/3mf');
    else if (type === 'obj') download(new TextEncoder().encode(toOBJ(parts)), `${safeName()}.obj`, 'text/plain');
    else if (type === 'glb') download(await toGLB(parts, app.result?.extras || []), `${safeName()}.glb`, 'model/gltf-binary');
    if (app.model.kind === 'arch' && (type === 'stl' || type === '3mf')) app.toast(txt('Hinweis: Maße in Millimetern – für ein Modellhaus im Druckprogramm verkleinern (z. B. 1:100 → 1 %)'));
  } catch (err) { alert(err.message); }
}

function sliceDialog() {
  const parts = exportParts(app.model, { hiddenStoreys: app.hiddenStoreys, meshes: app.meshes });
  if (!parts.length) { app.toast(txt('Nichts zum Drucken – das Modell hat noch keine Körper')); return; }
  // With something selected, only the selected parts (e.g. the lid without the case).
  const top = (id) => { let o = byId(app.model, id); while (o?.parent) o = byId(app.model, o.parent); return o?.id; };
  const chosen = new Set([...app.sel].map(top).filter(Boolean));
  const picked = parts.filter((p) => chosen.has(p.id));
  const use = picked.length ? picked : parts;
  const label = picked.length && picked.length < parts.length ? txt`${picked.length === 1 ? picked[0].name : txt`${picked.length} Teile`} (Auswahl)` : '';
  openSliceDialog({ parts: use.map(({ pos, tri }) => ({ pos, tri })), name: picked.length === 1 ? `${openDoc?.name || txt('Modell')} ${picked[0].name}` : openDoc?.name, label, dark: isDark });
}

function drawingsDialog() {
  const m = app.model;
  const kind = select({ 'aria-label': txt('Art') }, [...(m.storeys.length ? [['plan', txt('Grundriss')]] : []), ['views', txt('Ansichten (vorne, seitlich, oben, iso)')]], m.storeys.length ? 'plan' : 'views');
  const storey = select({ 'aria-label': txt('Stockwerk') }, [...m.storeys.map((s) => [s.id, s.name]), ...(m.storeys.length > 1 ? [['all', txt('Alle Stockwerke (je eine Seite)')]] : [])], app.storey()?.id);
  const cut = el('input', { class: 'num', value: app.fmt(1000, false) });
  const paper = select({ 'aria-label': txt('Papier') }, [['a4', txt('A4 quer')], ['a3', txt('A3 quer')]], 'a4');
  const scale = select({ 'aria-label': txt('Maßstab') }, [['', 'passend'], ['200', '1:200'], ['100', '1:100'], ['50', '1:50'], ['20', '1:20'], ['10', '1:10'], ['5', '1:5'], ['2', '1:2'], ['1', '1:1'], ['0.5', '2:1'], ['0.2', '5:1']], '');
  const fmt = select({ 'aria-label': 'Format' }, [['pdf', 'PDF'], ['svg', 'SVG']], 'pdf');
  const storeyRow = row(txt('Stockwerk'), storey), cutRow = row(txt`Schnitthöhe (${m.unit})`, cut);
  const sync = () => { storeyRow.hidden = kind.value !== 'plan'; cutRow.hidden = kind.value !== 'plan'; };
  kind.addEventListener('change', sync);
  sync();
  dialog(txt('Pläne und Ansichten'), [row(txt('Art'), kind), storeyRow, cutRow, row(txt('Papier'), paper), row(txt('Maßstab'), scale), row('Format', fmt)], [
    { label: txt('Abbrechen') },
    { label: txt('Erstellen'), primary: true, onclick: () => {
      const date = new Date().toLocaleDateString(LOCALE);
      const opts = { paper: paper.value, scale: scale.value ? Number(scale.value) : null, title: openDoc?.name || txt('Modell'), date, hiddenStoreys: app.hiddenStoreys };
      let sheets;
      if (kind.value === 'plan') {
        const ch = app.parse(cut.value);
        const list = storey.value === 'all' ? m.storeys : [m.storeys.find((s) => s.id === storey.value)];
        sheets = list.map((s) => planSheet(planAt(m, s.z + (Number.isFinite(ch) ? ch : 1000), s.z, { hiddenStoreys: app.hiddenStoreys, meshes: app.meshes }), m, s, opts));
      } else sheets = [viewsSheet(app.result, m, opts)];
      if (fmt.value === 'pdf') download(toPDF(sheets), `${safeName()}${kind.value === 'plan' ? txt(' Grundriss') : txt(' Ansichten')}.pdf`, 'application/pdf');
      else sheets.forEach((s, i) => download(new TextEncoder().encode(toSVG(s)), `${safeName()}${kind.value === 'plan' ? txt(' Grundriss') : txt(' Ansichten')}${sheets.length > 1 ? ` ${i + 1}` : ''}.svg`, 'image/svg+xml'));
    } },
  ]);
}

// ================================================================ saving and loading

let saveTimer = 0, saving = null, dirty = false, saveFailed = false, restoring = false, lastThumb = 0;
const setSaved = (text, error = false) => { const s = $('saved'); s.textContent = text; s.classList.toggle('error', error); };
function scheduleSave() {
  if (!openDoc) return;
  dirty = true;
  setSaved(txt('Nicht gespeichert'));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(), 2000);
}
async function makeThumb(model) {
  if (Date.now() - lastThumb < 90000 && model.thumb) return model.thumb;
  lastThumb = Date.now();
  const c = view.snapshot(320);
  const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
  if (!blob) return model.thumb;
  try { return await uploadImage(blob); } catch { return model.thumb; }
}
function docData() {
  const data = structuredClone(app.model);
  data.view = view.viewState();
  return data;
}
async function save(force = false) {
  clearTimeout(saveTimer);
  while (saving) await saving;
  if (!openDoc || !dirty) return;
  const doc = openDoc;
  dirty = false;
  const mine = (saving = (async () => {
    setSaved(txt('Speichert …'));
    try {
      // Taken before the picture is made: afterwards the model may be another one.
      const { model } = app;
      const data = docData();
      const thumb = await makeThumb(model);
      if (thumb) model.thumb = data.thumb = thumb;
      const meta = await saveModel(doc.id, force ? { data, force: true } : { data, version: doc.version, snapshot: restoring });
      restoring = false;
      Object.assign(doc, meta);
      saveFailed = false;
      if (!dirty) setSaved(txt('Gespeichert'));
    } catch (err) {
      dirty = true;
      saveFailed = true;
      if (err.status === 409) {
        setSaved(txt('Konflikt'), true);
        if (confirm(txt`Das Modell wurde inzwischen in einem anderen Fenster gespeichert.\n\nOK: deine Fassung trotzdem speichern (die andere bleibt unter Versionen).\nAbbrechen: die neuere Fassung laden.`)) { saving = null; return save(true); }
        dirty = false;
        saveFailed = false;
        openModel(doc.id, true);
      } else {
        setSaved(err.status === 413 ? txt('Zu groß') : txt('Nicht gespeichert'), true);
        if (err.status === 413) alert(err.message); else saveTimer = setTimeout(() => save(), 10000);
      }
    }
  })());
  try { await mine; } finally { if (saving === mine) saving = null; }
}
/** Before leaving the document: save everything. false: that failed, and the person would rather stay. */
async function saveBeforeLeaving(wanted) {
  const doc = openDoc;
  finishTyping();
  saveFailed = false;
  const left = await saveAll({
    here: () => openDoc === doc && wanted(),
    unsaved: () => dirty || !!saving,
    save: async () => { await save(); finishTyping(); }, // more may have been changed while waiting
    failed: () => saveFailed,
  });
  if (left && openDoc === doc && wanted()) {
    clearTimeout(saveTimer);
    dirty = false;
  }
  return left;
}
addEventListener('visibilitychange', () => { if (document.hidden && dirty) save(); });
addEventListener('beforeunload', (e) => { finishTyping(); if (dirty || saving) { save(); e.preventDefault(); e.returnValue = ''; } });

async function loadMeshes(model) {
  const srcs = [...new Set(model.objects.filter((o) => o.type === 'mesh').map((o) => o.src))].filter((s) => !app.meshes.has(s));
  await Promise.all(srcs.map(async (src) => {
    try { const { pos, tri } = unpackMesh(await fetchMesh(src)); app.meshes.set(src, meshData(pos, tri)); } catch (err) { console.warn(err); }
  }));
}

function setModel(model, { keepView = false } = {}) {
  app.model = model;
  app.sel = new Set();
  app.ctx = null;
  app.selectedDim = null;
  app.activeStorey = model.storeys[0]?.id || null;
  app.hiddenStoreys = new Set();
  undoStack.length = 0;
  redoStack.length = 0;
  document.body.dataset.kind = model.kind;
  renderTools();
  renderStoreyPicker();
  refresh3d();
  if (!keepView && !view.setViewState(model.view)) view.fit();
  panels.render();
  updateUndo();
  setTool(tools[toolId] && (tools[toolId].group === 'arch' && model.kind !== 'arch' || tools[toolId].group === 'mech' && model.kind !== 'mech') ? 'select' : toolId);
}

let routeSeq = 0;
async function openModel(id, reload = false) {
  const seq = ++routeSeq;
  show('loading');
  try {
    const [doc] = await Promise.all([getModel(id), ensureGeometry()]);
    let model = doc.data;
    if (pending?.id === id && !reload) model = pending.model;
    pending = null;
    await loadMeshes(model);
    if (seq !== routeSeq) return;
    openDoc = { ...doc, data: undefined };
    dirty = false;
    setSaved(txt('Gespeichert'));
    $('title').textContent = doc.name;
    document.title = txt`${doc.name} · Modellieren`;
    show('model');
    view.resize();
    view.setDark(isDark());
    setModel(model);
    // A brand-new model gets its picture for the list right away.
    if (!model.thumb) { dirty = true; save(); }
  } catch (err) {
    if (seq !== routeSeq) return;
    openDoc = null;
    show('home');
    homeError(err.message);
    loadList();
  }
}

async function route() {
  const id = parseHash();
  walk.exit();
  if (openDoc && openDoc.id !== id) {
    const left = await saveBeforeLeaving(() => parseHash() === id);
    if (parseHash() !== id) return; // went on elsewhere while saving
    if (!left) {
      history.replaceState(null, '', `#${openDoc.id}`);
      return show('model');
    }
  }
  if (id === null) {
    openDoc = null;
    ++routeSeq;
    document.title = txt('Modellieren');
    show('home');
    loadList();
    return;
  }
  if (openDoc?.id === id) {
    ++routeSeq; // another model may still be loading
    return show('model');
  }
  openModel(id);
}
addEventListener('hashchange', route);
$('btn-back').addEventListener('click', (e) => { e.preventDefault(); location.hash = ''; });

// Changes made in another window: picked up when nothing would be lost.
const quiet = () => !dirty && !saving && !liveFn && !pointers.size && !document.querySelector('dialog[open], .popmenu:not([hidden])') && !currentTool()?.st;
let refreshing = false;
async function refreshModel() {
  const doc = openDoc;
  if (!doc || refreshing || !quiet()) return;
  refreshing = true;
  try {
    const fresh = await getModel(doc.id);
    if (openDoc !== doc || fresh.version <= doc.version || !quiet()) return;
    await loadMeshes(fresh.data);
    if (openDoc !== doc || !quiet()) return;
    openDoc = { ...fresh, data: undefined };
    $('title').textContent = fresh.name;
    document.title = txt`${fresh.name} · Modellieren`;
    const sel = [...app.sel], ctx = app.ctx, storey = app.activeStorey, hidden = app.hiddenStoreys;
    setModel(fresh.data, { keepView: true });
    app.activeStorey = fresh.data.storeys.some((s) => s.id === storey) ? storey : app.activeStorey;
    app.hiddenStoreys = hidden;
    if (ctx && byId(app.model, ctx)) app.ctx = ctx;
    app.setSelection(sel.filter((id) => byId(app.model, id)));
    refresh3d();
    setSaved(txt('Gespeichert'));
    app.toast(txt('Das Modell wurde in einem anderen Fenster geändert'));
  } catch { /* offline: keep what we have */ } finally { refreshing = false; }
}
const refreshAll = () => {
  if (document.hidden) return;
  if (document.body.dataset.view === 'model') refreshModel();
  else if (document.body.dataset.view === 'home' && !document.querySelector('dialog[open]')) loadList();
};
document.addEventListener('visibilitychange', refreshAll);
setInterval(refreshAll, 30000);

$('title').addEventListener('click', async () => {
  if (!openDoc) return;
  const name = prompt(txt('Name des Modells:'), openDoc.name)?.trim().replace(/\s+/g, ' ');
  if (!name || name === openDoc.name) return;
  try {
    await save();
    const meta = await saveModel(openDoc.id, { name: name.slice(0, 120), version: openDoc.version });
    Object.assign(openDoc, meta);
    $('title').textContent = openDoc.name;
    document.title = txt`${openDoc.name} · Modellieren`;
  } catch (err) { alert(err.message); }
});

async function saveAs() {
  const name = prompt(txt('Speichern unter – Name des neuen Modells:'), copyName(openDoc?.name || txt('Modell')))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  try {
    await save();
    const data = docData();
    delete data.thumb;
    const meta = await createModel(name.slice(0, 120), data);
    pending = { id: meta.id, model: data };
    openDoc = null;
    location.hash = String(meta.id);
  } catch (err) { alert(err.message); }
}

async function openVersions() {
  if (!openDoc) return;
  await save();
  const list = el('ul', { class: 'versions' }, el('li', { class: 'muted' }, txt('Lädt …')));
  const { close } = dialog(txt('Versionen'), [el('p', { class: 'muted' }, txt('Frühere Fassungen dieses Modells. Wiederherstellen macht die gewählte Fassung zur aktuellen – die jetzige bleibt hier erhalten.')), list], [{ label: txt('Schließen') }], { wide: true });
  try {
    const versions = await listVersions(openDoc.id);
    if (!versions.length) { list.replaceChildren(el('li', { class: 'muted' }, txt('Noch keine früheren Versionen. Sie entstehen beim Speichern, höchstens etwa eine pro Stunde.'))); return; }
    list.replaceChildren(...versions.map((v) => {
      const img = el('img', { class: 'version-thumb', alt: '' });
      getVersion(openDoc.id, v.id).then((full) => { if (full.data?.thumb) img.src = full.data.thumb; }).catch(() => {});
      return el('li', {}, img,
        el('span', { class: 'wb-text' }, el('span', { class: 'wb-name' }, fmtDate(v.saved_at))),
        el('button', { type: 'button', class: 'pill', onclick: async () => {
          if (!confirm(txt`Die Fassung vom ${fmtDate(v.saved_at)} wiederherstellen?`)) return;
          try {
            const full = await getVersion(openDoc.id, v.id);
            await loadMeshes(full.data);
            setModel(full.data, { keepView: true });
            dirty = true;
            restoring = true;
            close();
            await save();
          } catch (err) { alert(err.message); }
        } }, txt('Wiederherstellen')));
    }));
  } catch (err) { list.replaceChildren(el('li', { class: 'home-error' }, err.message)); }
}

// ---------------------------------------------------------------- theme

const THEME_ICONS = {
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
};
const THEME_LABELS = { auto: txt('Design: automatisch'), light: txt('Design: hell'), dark: txt('Design: dunkel') };
const isDark = () => document.documentElement.dataset.theme === 'dark';
function renderThemeBtn() {
  const btn = $('themeBtn');
  const pref = window.appTheme?.get() ?? 'auto';
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${THEME_ICONS[pref]}</svg>`;
  btn.setAttribute('aria-label', THEME_LABELS[pref]);
  btn.title = THEME_LABELS[pref];
}
$('themeBtn').addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  window.appTheme?.set(order[(order.indexOf(window.appTheme.get()) + 1) % order.length]);
});
addEventListener('themechange', () => { renderThemeBtn(); view.setDark(isDark()); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTimeout(() => view.setDark(isDark()), 0));
renderThemeBtn();
view.setDark(isDark());
$('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });

// ---------------------------------------------------------------- start

buildMenus();
attachTooltips($('tools'));
setTool('select');
if (matchMedia('(min-width: 900px)').matches) document.body.classList.add('panels-open'); else document.body.classList.add('panels-closed');
// For checks in the console.
window.gbofModels = { app, view, tools };
route();
