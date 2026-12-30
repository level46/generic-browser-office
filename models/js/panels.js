/**
 * The side panel: the parts list (groups open and close, eye and lock per part), the properties of
 * what is selected (sizes in the model's unit, position, rotation, add or cut, colour, hollow
 * shells, wall openings, roof form), the storeys of a house, and the model's unit and grid.
 */
import { txt, LOCALE, DEC } from '../../shared/lang.js';
import { byId, childrenOf, quat, typeName, descendants, polyArea, COLORS, uid } from './model.js';
import { pathLengths, roomArea } from './arch.js';
import { objectStats } from './geom.js';
import { el, select } from '../../tables/js/ui.js';

const ICONS = {
  box: '<rect x="5" y="7" width="14" height="11" rx="1"/><path d="M5 7l3-3h14l-3 3M19 18l3-3V4"/>',
  cyl: '<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6"/>',
  sphere: '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="8" ry="3"/>',
  extrude: '<path d="M4 9l5-4 8 2 3 5-6 5-9-2z"/><path d="M4 9v6M20 12v0"/>',
  wall: '<path d="M3 18h18M5 18V8h14v10M5 13h14M9 8v5M15 13v5"/>',
  roof: '<path d="M3 13l9-8 9 8M6 11v8h12v-8"/>',
  boss: '<path d="M8 20V8a4 4 0 0 1 8 0v12M11 20V9h2v11M5 20h14"/>',
  mesh: '<path d="M12 3l8 5v8l-8 5-8-5V8z"/><path d="M12 3v18M4 8l16 8M20 8L4 16"/>',
  group: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/><path d="M11 7h4a2 2 0 0 1 2 2v4"/>',
  room: '<path d="M4 4h16v16H4zM4 12h7M15 4v8"/>',
};
const svg = (paths, size = 16) => {
  const s = document.createElement('span');
  s.className = 'ico';
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  return s;
};

export function createPanels(app) {
  const $ = (id) => document.getElementById(id);
  const collapsed = new Set();

  // ---------------------------------------------------------------- parts list

  function renderTree() {
    const ul = $('tree');
    const m = app.model;
    const rows = [];
    const walk = (parent, depth) => {
      for (const o of childrenOf(m, parent)) {
        const isGroup = o.type === 'group';
        const open = !collapsed.has(o.id);
        const sel = app.sel.has(o.id);
        const inCtx = (o.parent ?? null) === (app.ctx ?? null);
        const li = el('li', { class: `node${sel ? ' on' : ''}${inCtx ? '' : ' outside'}${o.op === 'cut' ? ' cut' : ''}`, style: { paddingLeft: `${6 + depth * 14}px` }, 'data-id': o.id },
          isGroup ? el('button', { type: 'button', class: 'twisty', 'aria-label': open ? txt('Zuklappen') : txt('Aufklappen'), onclick: (e) => { e.stopPropagation(); if (open) collapsed.add(o.id); else collapsed.delete(o.id); renderTree(); } }, open ? '▾' : '▸') : el('span', { class: 'twisty' }),
          svg(ICONS[o.type] || ICONS.box),
          el('span', { class: 'node-name', title: `${typeName(o.type)}${o.op === 'cut' ? txt(' (schneidet)') : ''}` }, o.name || typeName(o.type)),
          o.op === 'cut' ? el('span', { class: 'badge', title: txt('Schneidet aus') }, '−') : null,
          el('button', { type: 'button', class: `eye${o.hidden ? ' off' : ''}`, title: o.hidden ? txt('Einblenden') : txt('Ausblenden'), 'aria-label': o.hidden ? txt('Einblenden') : txt('Ausblenden'), onclick: (e) => { e.stopPropagation(); app.commit(o.hidden ? txt('Einblenden') : txt('Ausblenden'), (mm) => { byId(mm, o.id).hidden = !o.hidden; }); } }, o.hidden ? '◌' : '●'),
          el('button', { type: 'button', class: `lock${o.locked ? ' on' : ''}`, title: o.locked ? txt('Entsperren') : txt('Sperren'), 'aria-label': o.locked ? txt('Entsperren') : txt('Sperren'), onclick: (e) => { e.stopPropagation(); app.commit(o.locked ? txt('Entsperren') : txt('Sperren'), (mm) => { byId(mm, o.id).locked = !o.locked; }); } }, o.locked ? '🔒' : '🔓'),
        );
        li.addEventListener('click', (e) => {
          // Selecting in the list may reach into a group: go into its group first.
          if ((o.parent ?? null) !== (app.ctx ?? null)) app.setContext(o.parent ?? null);
          if (e.shift || e.metaKey || e.ctrlKey) { const s = new Set(app.sel); if (s.has(o.id)) s.delete(o.id); else s.add(o.id); app.setSelection(s); }
          else app.setSelection([o.id]);
        });
        li.addEventListener('dblclick', () => { if (isGroup) app.enterGroup(o.id); else rename(o); });
        rows.push(li);
        if (isGroup && open) walk(o.id, depth + 1);
      }
    };
    walk(null, 0);
    ul.replaceChildren(...rows);
    if (!rows.length) ul.append(el('li', { class: 'muted empty' }, app.model.kind === 'arch' ? txt('Noch leer. Wände zeichnen (W), oder mit dem Rechteck (R) anfangen.') : txt('Noch leer. Ein Rechteck (R) zeichnen und mit Drücken/Ziehen (P) hochziehen.')));
    $('ctx-bar').hidden = !app.ctx;
    if (app.ctx) $('ctx-name').textContent = byId(app.model, app.ctx)?.name || txt('Gruppe');
  }

  function rename(o) {
    const name = prompt('Name:', o.name || typeName(o.type))?.trim();
    if (!name || name === o.name) return;
    app.commit(txt('Umbenennen'), (m) => { byId(m, o.id).name = name.slice(0, 120); });
  }

  // ---------------------------------------------------------------- properties

  const L = (v) => app.fmt(v, false);
  /** A length field: label, value (mm), on change (mm) → commit. */
  function len(label, value, set, { min = -Infinity, unit = true } = {}) {
    const inp = el('input', { class: 'num', value: L(value), 'aria-label': label, inputmode: 'decimal' });
    inp.addEventListener('change', () => {
      const v = app.parse(inp.value);
      if (!Number.isFinite(v) || v < min) { inp.value = L(value); return; }
      set(v);
    });
    return el('label', { class: 'prop' }, el('span', {}, label), inp, unit ? el('span', { class: 'unit' }, app.model.unit) : el('span', { class: 'unit' }));
  }
  function num(label, value, set, unit = '') {
    const inp = el('input', { class: 'num', value: String(Math.round(value * 1000) / 1000).replace('.', DEC), 'aria-label': label, inputmode: 'decimal' });
    inp.addEventListener('change', () => { const v = Number(inp.value.replace(',', '.')); if (Number.isFinite(v)) set(v); else inp.value = String(value); });
    return el('label', { class: 'prop' }, el('span', {}, label), inp, el('span', { class: 'unit' }, unit));
  }
  function triple(label, values, set, kind = 'len') {
    const inputs = values.map((v, i) => {
      const inp = el('input', { class: 'num tiny', value: kind === 'len' ? L(v) : String(Math.round(v * 100) / 100).replace('.', DEC), 'aria-label': `${label} ${'xyz'[i]}`, inputmode: 'decimal' });
      inp.style.borderBottomColor = ['#d33b3b', '#2f9e44', '#2f6fd3'][i];
      inp.addEventListener('change', () => {
        const vals = inputs.map((x, k) => (kind === 'len' ? app.parse(x.value) : Number(x.value.replace(',', '.'))) );
        if (vals.some((x) => !Number.isFinite(x))) return;
        set(vals);
      });
      return inp;
    });
    return el('div', { class: 'prop triple' }, el('span', {}, label), el('span', { class: 'trip' }, ...inputs), el('span', { class: 'unit' }, kind === 'len' ? app.model.unit : kind === 'deg' ? '°' : '×'));
  }
  const choose = (label, value, options, set) => {
    const s = select({ 'aria-label': label }, options, value);
    s.addEventListener('change', () => set(s.value));
    return el('label', { class: 'prop' }, el('span', {}, label), s, el('span'));
  };
  const check = (label, value, set) => {
    const c = el('input', { type: 'checkbox', checked: !!value });
    c.addEventListener('change', () => set(c.checked));
    return el('label', { class: 'prop check' }, c, el('span', {}, label));
  };
  const info = (label, text) => el('div', { class: 'prop info' }, el('span', {}, label), el('b', {}, text));
  const section = (title, ...kids) => el('div', { class: 'psec' }, el('h3', {}, title), ...kids.flat().filter(Boolean));
  const edit = (id, label, fn) => app.commit(label, (m) => fn(byId(m, id), m));

  function renderProps() {
    const box = $('props');
    const ids = [...app.sel].filter((id) => byId(app.model, id));
    const dimSel = app.selectedDim;
    if (!ids.length && dimSel) {
      const d = app.model.dims.find((x) => x.id === dimSel);
      box.replaceChildren(d ? section(txt('Bemaßung'), info(txt('Länge'), app.fmt(Math.hypot(d.a[0] - d.b[0], d.a[1] - d.b[1], d.a[2] - d.b[2]))), el('button', { type: 'button', class: 'pill small', onclick: () => app.commit(txt('Bemaßung löschen'), (m) => { m.dims = m.dims.filter((x) => x.id !== d.id); }) }, txt('Löschen'))) : '');
      return;
    }
    if (!ids.length) { box.replaceChildren(modelProps()); return; }
    if (ids.length > 1) { box.replaceChildren(multiProps(ids)); return; }
    const o = byId(app.model, ids[0]);
    const kids = [];
    kids.push(section(typeName(o.type),
      el('label', { class: 'prop' }, el('span', {}, 'Name'), (() => { const i = el('input', { value: o.name || '', maxlength: 120 }); i.addEventListener('change', () => edit(o.id, txt('Umbenennen'), (x) => { x.name = i.value.trim().slice(0, 120) || typeName(o.type); })); return i; })(), el('span')),
      o.type !== 'room' ? el('div', { class: 'prop' }, el('span', {}, txt('Wirkung')), el('span', { class: 'seg' },
        el('button', { type: 'button', class: o.op !== 'cut' ? 'on' : '', onclick: () => edit(o.id, txt('Hinzufügen'), (x) => { x.op = 'add'; }) }, txt('Fügt hinzu')),
        el('button', { type: 'button', class: o.op === 'cut' ? 'on' : '', onclick: () => edit(o.id, txt('Ausschneiden'), (x) => { x.op = 'cut'; }) }, txt('Schneidet aus'))), el('span')) : null,
      o.type !== 'group' ? el('label', { class: 'prop' }, el('span', {}, txt('Farbe')), (() => { const c = el('input', { type: 'color', value: o.color || '#cccccc' }); c.addEventListener('change', () => edit(o.id, txt('Farbe'), (x) => { x.color = c.value; })); return c; })(), el('span')) : null,
    ));
    kids.push(section(txt('Lage'),
      triple('Position', o.pos, (v) => edit(o.id, 'Position', (x) => { x.pos = v; })),
      triple(txt('Drehung'), quat.toEuler(o.rot), (v) => edit(o.id, txt('Drehung'), (x) => { x.rot = quat.fromEuler(v); }), 'deg'),
      triple(txt('Skalierung'), o.scl || [1, 1, 1], (v) => edit(o.id, txt('Skalierung'), (x) => { x.scl = v.every((s) => s === 1) ? undefined : v; if (!x.scl) delete x.scl; }), 'factor'),
      app.model.storeys.length ? choose(txt('Stockwerk'), o.storey || '', [['', '–'], ...app.model.storeys.map((s) => [s.id, s.name])], (v) => edit(o.id, txt('Stockwerk'), (x) => { if (v) x.storey = v; else delete x.storey; })) : null,
    ));
    kids.push(...typeProps(o));
    if (o.type !== 'group' && o.type !== 'room') {
      const st = objectStats(app.model, o.id, app.meshes);
      if (st) {
        const cm3 = st.volume / 1000;
        kids.push(section(txt('Werte'), info(txt('Volumen'), app.fmtVolume(st.volume)), info(txt('Oberfläche'), app.fmtArea(st.area)), app.model.kind === 'mech' ? info(txt('Gewicht in PLA'), `${(cm3 * 1.24).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} g`) : null));
      }
    }
    kids.push(el('div', { class: 'prop-actions' },
      el('button', { type: 'button', class: 'pill small', onclick: () => app.duplicate() }, txt('Duplizieren')),
      el('button', { type: 'button', class: 'pill small', onclick: () => app.mirror(0) }, txt('Spiegeln ↔')),
      el('button', { type: 'button', class: 'pill small', onclick: () => app.mirror(1) }, txt('Spiegeln ↕')),
      o.type === 'group' ? el('button', { type: 'button', class: 'pill small', onclick: () => app.enterGroup(o.id) }, txt('Gruppe öffnen')) : null,
      o.type === 'group' ? el('button', { type: 'button', class: 'pill small', onclick: () => app.ungroup() }, txt('Auflösen')) : null,
      el('button', { type: 'button', class: 'pill small danger', onclick: () => app.deleteSelection() }, txt('Löschen')),
    ));
    box.replaceChildren(...kids);
  }

  function shellProps(o) {
    const s = o.shell;
    return section(txt('Hohl (Gehäuse)'),
      check(txt('Hohl mit Wandstärke'), !!s, (on) => edit(o.id, on ? txt('Hohl') : txt('Massiv'), (x) => { if (on) x.shell = { t: app.model.kind === 'arch' ? 100 : 2, open: 'top' }; else delete x.shell; })),
      s ? len(txt('Wandstärke'), s.t, (v) => edit(o.id, txt('Wandstärke'), (x) => { x.shell.t = v; }), { min: 0.01 }) : null,
      s ? choose(txt('Offen'), s.open, [['top', txt('oben')], ['bottom', txt('unten')], ['none', txt('geschlossen')]], (v) => edit(o.id, txt('Öffnung'), (x) => { x.shell.open = v; })) : null,
    );
  }

  function typeProps(o) {
    const id = o.id;
    switch (o.type) {
      case 'box': return [section(txt('Maße'),
        len(txt('Breite (x)'), o.size[0], (v) => edit(id, txt('Breite'), (x) => { x.size[0] = v; })),
        len(txt('Tiefe (y)'), o.size[1], (v) => edit(id, txt('Tiefe'), (x) => { x.size[1] = v; })),
        len(txt('Höhe (z)'), o.size[2], (v) => edit(id, txt('Höhe'), (x) => { x.size[2] = v; })),
        len(txt('Kanten rund'), o.round || 0, (v) => edit(id, txt('Kanten rund'), (x) => { x.round = v; x.corner = 0; }), { min: 0 }),
        len(txt('Ecken rund (senkrecht)'), o.corner || 0, (v) => edit(id, txt('Ecken rund'), (x) => { x.corner = v; x.round = 0; }), { min: 0 }),
      ), shellProps(o)];
      case 'cyl': return [section(txt('Maße'),
        len(txt('Durchmesser'), o.r * 2, (v) => edit(id, txt('Durchmesser'), (x) => { x.r = v / 2; if (x.r2 == null || x.r2 === o.r) delete x.r2; }), { min: 0.01 }),
        len(txt('Höhe'), o.h, (v) => edit(id, txt('Höhe'), (x) => { x.h = v; })),
        len(txt('⌀ oben (Kegel)'), (o.r2 ?? o.r) * 2, (v) => edit(id, txt('Kegel'), (x) => { x.r2 = v / 2; }), { min: 0 }),
      ), o.r2 == null || o.r2 === o.r ? shellProps(o) : null].filter(Boolean);
      case 'sphere': return [section(txt('Maße'), len(txt('Durchmesser'), o.r * 2, (v) => edit(id, txt('Durchmesser'), (x) => { x.r = v / 2; }), { min: 0.01 }))];
      case 'extrude': return [section(txt('Maße'),
        len(txt('Höhe'), o.h, (v) => edit(id, txt('Höhe'), (x) => { x.h = v; })),
        info(txt('Grundfläche'), app.fmtArea(Math.abs(polyArea(o.pts)) - (o.holes || []).reduce((s, h) => s + Math.abs(polyArea(h)), 0))),
        len(txt('Ecken rund'), o.corner || 0, (v) => edit(id, txt('Ecken rund'), (x) => { x.corner = v; }), { min: 0 }),
      ), shellProps(o)];
      case 'wall': {
        const { total } = pathLengths(o.path, o.closed);
        return [section(txt('Wand'),
          len(txt('Dicke'), o.t, (v) => edit(id, txt('Wanddicke'), (x) => { x.t = v; }), { min: 1 }),
          len(txt('Höhe'), o.h, (v) => edit(id, txt('Wandhöhe'), (x) => { x.h = v; }), { min: 1 }),
          check(txt('Geschlossen (Raum)'), o.closed, (v) => edit(id, txt('Geschlossen'), (x) => { x.closed = v; })),
          info(txt('Länge (Mitte)'), app.fmt(total)),
        ), section(txt('Öffnungen'),
          ...(o.openings || []).map((w, i) => el('div', { class: 'opening' },
            el('div', { class: 'opening-head' }, el('b', {}, `${w.kind === 'door' ? txt('Tür') : txt('Fenster')} ${i + 1}`),
              el('button', { type: 'button', class: 'pill small danger', onclick: () => edit(id, txt('Öffnung löschen'), (x) => { x.openings = x.openings.filter((q) => q.id !== w.id); }) }, txt('Entfernen'))),
            len(txt('Abstand vom Anfang'), w.at, (v) => edit(id, txt('Öffnung'), (x) => { x.openings.find((q) => q.id === w.id).at = v; }), { min: 0 }),
            len(txt('Breite'), w.w, (v) => edit(id, txt('Öffnung'), (x) => { x.openings.find((q) => q.id === w.id).w = v; }), { min: 1 }),
            len(txt('Höhe'), w.h, (v) => edit(id, txt('Öffnung'), (x) => { x.openings.find((q) => q.id === w.id).h = v; }), { min: 1 }),
            w.kind === 'window' ? len(txt('Brüstung'), w.sill, (v) => edit(id, txt('Öffnung'), (x) => { x.openings.find((q) => q.id === w.id).sill = v; }), { min: 0 }) : null,
          )),
          el('div', { class: 'prop-actions' },
            el('button', { type: 'button', class: 'pill small', onclick: () => edit(id, txt('Tür'), (x) => { x.openings = [...(x.openings || []), { id: uid(), kind: 'door', at: 500, w: app.settings.doorW, h: app.settings.doorH, sill: 0 }]; }) }, txt('＋ Tür')),
            el('button', { type: 'button', class: 'pill small', onclick: () => edit(id, txt('Fenster'), (x) => { x.openings = [...(x.openings || []), { id: uid(), kind: 'window', at: 500, w: app.settings.winW, h: app.settings.winH, sill: app.settings.winSill }]; }) }, txt('＋ Fenster')),
          ))];
      }
      case 'roof': return [section(txt('Dach'),
        choose(txt('Form'), o.style, [['gable', txt('Satteldach')], ['hip', txt('Walmdach')], ['shed', txt('Pultdach')], ['flat', txt('Flachdach')]], (v) => edit(id, txt('Dachform'), (x) => { x.style = v; })),
        num(txt('Neigung'), o.pitch, (v) => edit(id, txt('Neigung'), (x) => { x.pitch = Math.min(80, Math.max(1, v)); }), '°'),
        len(txt('Breite'), o.w, (v) => edit(id, txt('Dachbreite'), (x) => { x.w = v; }), { min: 10 }),
        len(txt('Tiefe'), o.d, (v) => edit(id, txt('Dachtiefe'), (x) => { x.d = v; }), { min: 10 }),
        len(txt('Überstand'), o.over, (v) => edit(id, txt('Überstand'), (x) => { x.over = v; }), { min: 0 }),
        len(txt('Stärke (0: voll)'), o.thick, (v) => edit(id, txt('Dachstärke'), (x) => { x.thick = v; }), { min: 0 }),
      )];
      case 'boss': return [section(txt('Schraubdom'),
        len(txt('Außen ⌀'), o.r * 2, (v) => edit(id, txt('Dom'), (x) => { x.r = v / 2; }), { min: 0.1 }),
        len(txt('Loch ⌀'), o.hole * 2, (v) => edit(id, txt('Dom'), (x) => { x.hole = v / 2; }), { min: 0 }),
        len(txt('Höhe'), o.h, (v) => edit(id, txt('Dom'), (x) => { x.h = v; }), { min: 0.1 }),
        el('p', { class: 'muted small' }, txt('M2: Loch 1,6 – M2,5: 2,0 – M3: 2,5 (für Schrauben ins Plastik), Außen etwa 2× das Gewinde.')),
      )];
      case 'room': return [section(txt('Raum'), info(txt('Fläche§area'), app.fmtArea(roomArea(o.pts))))];
      case 'mesh': {
        const d = app.meshes.get(o.src);
        return [section(txt('Importiert'), info(txt('Dreiecke'), d ? (d.tri.length / 3).toLocaleString(LOCALE) : '…'), info(txt('Geschlossen'), d ? (d.solid ? txt('ja – lässt sich schneiden') : txt('nein – nur Anzeige')) : '…'))];
      }
      case 'group': return [section(txt('Gruppe'), info(txt('Teile'), String(descendants(app.model, o.id).filter((x) => x.type !== 'group').length)), el('p', { class: 'muted small' }, txt('Was in der Gruppe ausschneidet, wirkt nur in ihr. Doppelklick öffnet sie zum Bearbeiten.')))];
      default: return [];
    }
  }

  function multiProps(ids) {
    return section(txt`${ids.length} Teile ausgewählt`,
      el('div', { class: 'prop-actions' },
        el('button', { type: 'button', class: 'pill small', onclick: () => app.group() }, txt('Gruppieren')),
        el('button', { type: 'button', class: 'pill small', onclick: () => app.duplicate() }, txt('Duplizieren')),
        el('button', { type: 'button', class: 'pill small', onclick: () => app.commit(txt('Hinzufügen'), (m) => ids.forEach((id) => { byId(m, id).op = 'add'; })) }, txt('Fügen hinzu')),
        el('button', { type: 'button', class: 'pill small', onclick: () => app.commit(txt('Ausschneiden'), (m) => ids.forEach((id) => { byId(m, id).op = 'cut'; })) }, txt('Schneiden aus')),
        el('button', { type: 'button', class: 'pill small', onclick: () => app.align('min') }, txt('Links bündig')),
        el('button', { type: 'button', class: 'pill small', onclick: () => app.align('center') }, txt('Mittig')),
        el('button', { type: 'button', class: 'pill small danger', onclick: () => app.deleteSelection() }, txt('Löschen')),
      ),
      el('label', { class: 'prop' }, el('span', {}, txt('Farbe für alle')), (() => { const c = el('input', { type: 'color', value: '#cccccc' }); c.addEventListener('change', () => app.commit(txt('Farbe'), (m) => ids.forEach((id) => { for (const t of [byId(m, id), ...descendants(m, id)]) if (t && t.type !== 'group') t.color = c.value; }))); return c; })(), el('span')),
    );
  }

  function modelProps() {
    const m = app.model;
    const out = [];
    out.push(section(txt('Modell'),
      choose(txt('Einheit'), m.unit, [['mm', txt('Millimeter')], ['cm', txt('Zentimeter')], ['m', txt('Meter')]], (v) => app.commit(txt('Einheit'), (mm) => { mm.unit = v; })),
      len(txt('Raster'), m.grid, (v) => app.commit(txt('Raster'), (mm) => { mm.grid = v; }), { min: 0 }),
      choose(txt('Art'), m.kind, [['arch', txt('Gebäude')], ['mech', txt('Bauteil')]], (v) => app.commit(txt('Art'), (mm) => { mm.kind = v; })),
      app.result?.volume ? info(txt('Volumen gesamt'), app.fmtVolume(app.result.volume)) : null,
      app.result?.bbox ? info(txt('Größe'), app.result.bbox.max.map((v, i) => app.fmt(v - app.result.bbox.min[i], false)).join(' × ') + ` ${m.unit}`) : null,
    ));
    if (m.kind === 'arch' || m.storeys.length) out.push(storeysSection());
    out.push(el('p', { class: 'muted small tips' }, txt('Tipp: Zahlen einfach tippen, während ein Werkzeug läuft – sie landen im Feld „Maße“ unten rechts. Pfeiltasten sperren die rote, grüne oder blaue Richtung.')));
    return el('div', {}, ...out);
  }

  function storeysSection() {
    const m = app.model;
    const list = m.storeys.map((s) => el('div', { class: `storey${app.activeStorey === s.id ? ' on' : ''}` },
      el('input', { type: 'radio', name: 'storey', checked: app.activeStorey === s.id, title: txt('Hier zeichnen'), 'aria-label': txt`${s.name}: hier zeichnen`, onchange: () => app.setStorey(s.id) }),
      (() => { const i = el('input', { class: 'storey-name', value: s.name, maxlength: 60, 'aria-label': 'Name' }); i.addEventListener('change', () => app.commit(txt('Stockwerk'), (mm) => { mm.storeys.find((x) => x.id === s.id).name = i.value.trim().slice(0, 60) || s.name; })); return i; })(),
      (() => { const i = el('input', { class: 'num tiny', value: L(s.z), title: txt('Höhe über Null'), 'aria-label': txt('Höhe über Null') }); i.addEventListener('change', () => { const v = app.parse(i.value); if (Number.isFinite(v)) app.commit(txt('Stockwerk'), (mm) => { mm.storeys.find((x) => x.id === s.id).z = v; }); }); return i; })(),
      (() => { const i = el('input', { class: 'num tiny', value: L(s.h), title: txt('Geschosshöhe'), 'aria-label': txt('Geschosshöhe') }); i.addEventListener('change', () => { const v = app.parse(i.value); if (v > 0) app.commit(txt('Stockwerk'), (mm) => { mm.storeys.find((x) => x.id === s.id).h = v; }); }); return i; })(),
      el('button', { type: 'button', class: `eye${app.hiddenStoreys.has(s.id) ? ' off' : ''}`, title: txt('Ein-/ausblenden'), 'aria-label': txt('Ein-/ausblenden'), onclick: () => app.toggleStorey(s.id) }, app.hiddenStoreys.has(s.id) ? '◌' : '●'),
    ));
    return section(txt('Stockwerke'),
      el('div', { class: 'storey-head muted small' }, el('span'), el('span', {}, 'Name'), el('span', {}, txt('Höhe')), el('span', {}, txt('Geschoss')), el('span')),
      ...list,
      el('div', { class: 'prop-actions' },
        el('button', { type: 'button', class: 'pill small', onclick: () => {
          const last = m.storeys.at(-1);
          const id = uid();
          const names = [txt('Erdgeschoss'), txt('Obergeschoss'), txt('Dachgeschoss'), txt('2. Obergeschoss'), txt('3. Obergeschoss')];
          app.commit(txt('Stockwerk'), (mm) => { mm.storeys.push({ id, name: names[mm.storeys.length] || txt`${mm.storeys.length}. Stock`, z: last ? last.z + last.h : 0, h: last?.h || 2750 }); });
          app.setStorey(id);
        } }, txt('＋ Stockwerk')),
        m.storeys.length > 1 ? el('button', { type: 'button', class: 'pill small', onclick: () => {
          const s = m.storeys.find((x) => x.id === app.activeStorey);
          if (!s) return;
          const n = m.objects.filter((o) => o.storey === s.id).length;
          if (!confirm(txt`Stockwerk „${s.name}“ entfernen?${n ? txt`\n\n${n} Teile darauf bleiben erhalten, gehören dann aber keinem Stockwerk mehr.` : ''}`)) return;
          app.commit(txt('Stockwerk entfernen'), (mm) => { mm.storeys = mm.storeys.filter((x) => x.id !== s.id); for (const o of mm.objects) if (o.storey === s.id) delete o.storey; });
          app.setStorey(m.storeys[0]?.id || null);
        } }, txt('Entfernen')) : null,
        el('button', { type: 'button', class: 'pill small', onclick: () => app.copyStorey() }, txt('Stockwerk kopieren')),
      ),
    );
  }

  return {
    render() { renderTree(); renderProps(); },
    renderTree,
    renderProps,
  };
}

export { COLORS };
