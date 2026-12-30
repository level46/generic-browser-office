/**
 * The movie editor around the preview and the timeline: tool column, menus, settings of what is
 * selected, files, history, keyboard. main.js loads, saves and uploads.
 */
import { txt, LOCALE, PCT } from '../../shared/lang.js';
import {
  TRANSITIONS, autoFps, duration, duplicateItem, fmtTime, layout, lengthOf, mediaOf, moveClip, newClip, newMusic, newTitle, removeItem, splitAt, splitMusic, trim, usedMedia,
} from './timeline.js';
import { fileOf, importFile, relink } from './media.js';
import { rateOf } from './decode.js';
import { Player } from './player.js';
import { createTimeline } from './timeline-view.js';
import { attachTooltips } from '../../shared/tooltip.js';
import { el, select } from '../../tables/js/ui.js';
import { FONTS } from '../../tables/js/fonts.js';

const $ = (id) => document.getElementById(id);
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : txt('Strg+');
const PLAY = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5.5v13M16 5.5v13" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>';
const SHAPES = [['16:9', txt('Quer 16:9'), 1920, 1080], ['9:16', txt('Hoch 9:16'), 1080, 1920], ['1:1', txt('Quadrat 1:1'), 1080, 1080], ['4:3', txt('Quer 4:3'), 1440, 1080], ['4:5', txt('Hoch 4:5'), 1080, 1350]];
export const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const svg = (paths) => { const s = document.createElement('span'); s.innerHTML = `<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`; return s.firstChild; };

/** hooks: { changed(), added(), export(), newMovie(), openVideo(), office(), versions(), saveAs(), download(blob, ext) } */
export function createEditor(hooks) {
  let toastTimer = 0;
  const history = { list: [], at: -1 }; // [{ label, state: JSON }]
  const srcOf = new Map(); // file key → address in the database, for older steps too
  const uploads = new Map(); // file key → progress 0 … 1, or an error text
  const states = new Map(); // file key → { progress, failed } while a file is fetched
  const state = (m) => { let v = states.get(m.key); if (!v) states.set(m.key, (v = {})); return v; };

  const ed = {
    movie: null,
    selected: null,
    uploads,
    state,
    get time() { return player.t; },
    get playing() { return player.playing; },
    select(id) {
      if (ed.selected === id) return;
      ed.selected = id;
      renderProps();
      tl.render();
      updateButtons();
    },
    seek(t) { player.seek(t); },
    toast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), Math.max(2600, msg.length * 55));
    },

    // Dragging in the timeline: begin, change freely, then keep (commit) or put back (cancel).
    begin() {},
    changed() { player.refresh(); tl.render(); },
    commit(label) {
      const now = snapshot();
      if (now === history.list[history.at]?.state) { ed.changed(); return; }
      const last = history.list[history.at];
      history.list.length = history.at + 1;
      // Dragging a slider makes one step, not fifty.
      if (last?.label === label && last.item === ed.selected && Date.now() - last.time < 900 && history.at > 0) { last.state = now; last.time = Date.now(); }
      else { history.list.push({ label, state: now, time: Date.now(), item: ed.selected }); if (history.list.length > 101) history.list.shift(); }
      history.at = history.list.length - 1;
      refresh();
      hooks.changed();
    },
    cancel() { restore(history.list[history.at].state); refresh(); },
    undo() { ed.jump(history.at - 1); },
    redo() { ed.jump(history.at + 1); },
    jump(i) {
      if (i < 0 || i >= history.list.length || i === history.at) return;
      history.at = i;
      restore(history.list[i].state);
      refresh();
      hooks.changed();
    },

    /** Show a movie (its files may still be loading; call filesChanged() as they arrive). */
    setMovie(p, { keepTime = false } = {}) {
      const t = keepTime ? player.t : 0;
      ed.movie = p;
      for (const m of p.media) if (m.src) srcOf.set(m.key, m.src);
      if (!keepTime) ed.selected = null;
      history.list = [{ label: txt('Geöffnet'), state: snapshot(), time: 0 }];
      history.at = 0;
      player.t = t;
      player.setMovie(p);
      refresh();
      requestAnimationFrame(() => { player.resize(); if (!keepTime) tl.fit(); });
    },
    filesChanged() { player.refresh(); tl.render(); renderMedia(); renderNote(); },
    setSrc(key, src) { srcOf.set(key, src); for (const m of ed.movie.media) if (m.key === key) m.src = src; renderMedia(); },
    renderMedia: () => renderMedia(),
    /** Something is under way that a reload would disturb. */
    busy: () => player.playing || tl.dragging || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || ''),
    close() { player.release(); ed.movie = null; ed.selected = null; },
    resize() { player.resize(); tl.later(); },
    draw() { player.draw(); tl.later(); },
    pause() { player.pause(); },
    get canvas() { return player.canvas; },
    /** Files still being opened: a movie is only left when they are in it. */
    opening: () => opening.size > 0,
    opened: () => Promise.allSettled(opening),
    track,
    addFiles: (files) => track(addFiles(files)), addClips, renderNote: () => renderNote(),
  };

  const player = new Player($('stage'), {
    time(t) {
      $('tr-time').textContent = `${fmtTime(t)} / ${fmtTime(player.total)}`;
      tl.setTime(t, player.playing);
      updateButtons();
    },
    state(on) {
      $('tr-play').innerHTML = on ? PAUSE : PLAY;
      $('tr-play').setAttribute('aria-label', on ? txt('Anhalten') : txt('Abspielen'));
      $('tr-play').title = txt`${on ? txt('Anhalten') : txt('Abspielen')} (Leertaste)`;
    },
  });
  const tl = createTimeline(ed);
  ed.player = player;
  $('tr-play').innerHTML = PLAY;

  // ---------------------------------------------------------------- state

  const PARTS = ['w', 'h', 'fps', 'bg', 'media', 'clips', 'titles', 'music'];
  function snapshot() { return JSON.stringify(Object.fromEntries(PARTS.map((k) => [k, ed.movie[k]]))); }
  function restore(json) {
    Object.assign(ed.movie, JSON.parse(json));
    for (const m of ed.movie.media) m.src = srcOf.get(m.key) || m.src;
  }
  const item = () => {
    const p = ed.movie, id = ed.selected;
    if (!p || !id) return null;
    for (const [kind, list] of [['clip', p.clips], ['title', p.titles], ['music', p.music]]) { const x = list.find((i) => i.id === id); if (x) return { kind, x }; }
    return null;
  };
  function refresh() {
    if (ed.selected && !item()) ed.selected = null;
    player.refresh();
    player.resize();
    tl.render();
    renderProps();
    renderMedia();
    renderHistory();
    renderNote();
    updateButtons();
  }

  // ---------------------------------------------------------------- adding

  const opening = new Set();
  /** Remember work on files until it is done. */
  function track(p) {
    const done = () => opening.delete(p);
    opening.add(p);
    p.then(done, done);
    return p;
  }
  /** Open picked or dropped files and put them in: pictures and videos at the end, sound at the playhead. */
  async function addFiles(files) {
    const doc = hooks.docId();
    const errors = [];
    let n = 0;
    for (const file of files) {
      n++;
      note(txt`„${file.name}“ wird geöffnet …${files.length > 1 ? txt` (${n} von ${files.length})` : ''}`);
      try {
        const { media, file: f } = await importFile(file);
        if (!ed.movie || hooks.docId() !== doc) return note(''); // never into another movie
        addClips([media]);
        if (f.warn) errors.push(txt`„${file.name}“: ${f.warn}`);
      } catch (e) { errors.push(e.message); }
    }
    note('');
    renderNote();
    if (errors.length) alert(errors.join('\n\n'));
  }
  /** Put opened media into the movie as one step. */
  function addClips(list) {
    const p = ed.movie;
    const first = !p.clips.length;
    let last = null;
    for (const m of list) {
      p.media.push(m);
      if (m.kind === 'audio') { last = newMusic(m, Math.min(player.t, Math.max(0, duration(p) - 1))); p.music.push(last); }
      else {
        // The first picture decides the shape of the movie.
        if (first && !p.clips.length && m.w && m.h && !ed.fixedShape) shapeLike(m);
        last = newClip(m);
        p.clips.push(last);
      }
    }
    ed.selected = last?.id ?? null;
    ed.commit(list.length > 1 ? txt('Dateien hinzugefügt') : list[0].kind === 'audio' ? txt('Musik hinzugefügt') : list[0].kind === 'image' ? txt('Foto hinzugefügt') : txt('Video hinzugefügt'));
    if (last && p.clips.includes(last)) ed.seek(layout(p).at(-1).start);
    hooks.added();
  }
  function shapeLike(m) {
    const k = Math.min(1, 3840 / Math.max(m.w, m.h));
    ed.movie.w = Math.max(16, Math.round((m.w * k) / 2) * 2);
    ed.movie.h = Math.max(16, Math.round((m.h * k) / 2) * 2);
  }
  function addTitle() {
    const p = ed.movie;
    const end = duration(p);
    if (!end) return ed.toast(txt('Füge zuerst ein Video oder Foto hinzu'));
    const start = Math.min(player.t, Math.max(0, end - 1));
    const t = newTitle(start, Math.min(3, Math.max(0.5, end - start)));
    p.titles.push(t);
    ed.selected = t.id;
    ed.commit(txt('Titel hinzugefügt'));
    ed.seek(Math.min(start + t.dur / 2, end));
    openPanels(true);
    setTimeout(() => { const a = $('props').querySelector('textarea'); a?.focus(); a?.select(); }, 40);
  }

  // ---------------------------------------------------------------- edits

  function split() {
    const s = item();
    const p = ed.movie;
    if (s?.kind === 'music') {
      const m = splitMusic(p, s.x.id, player.t);
      if (!m) return ed.toast(txt('Setze die Abspielposition in die Musik'));
      ed.selected = m.id;
      return ed.commit(txt('Musik geteilt'));
    }
    const c = splitAt(p, player.t, s?.x.id);
    if (!c) return ed.toast(txt('Setze die Abspielposition dorthin, wo geschnitten werden soll'));
    ed.selected = c.id;
    ed.commit(txt('Geteilt'));
  }
  function remove() {
    const s = item();
    if (!s) return ed.toast(txt('Wähle zuerst etwas in der Zeitleiste aus'));
    removeItem(ed.movie, s.x.id);
    ed.selected = null;
    ed.commit({ clip: txt('Clip gelöscht'), title: txt('Titel gelöscht'), music: txt('Musik gelöscht') }[s.kind]);
  }
  function duplicate() {
    const s = item();
    if (!s) return ed.toast(txt('Wähle zuerst etwas in der Zeitleiste aus'));
    ed.selected = duplicateItem(ed.movie, s.x.id).id;
    ed.commit(txt('Dupliziert'));
  }
  /** Cut off what lies before (side 'in') or after ('out') the playhead. */
  function cutTo(side) {
    const s = item();
    const p = ed.movie, t = player.t;
    if (s?.kind === 'title') return ed.toast(txt('Wähle einen Clip oder Musik aus'));
    if (s?.kind === 'music') {
      if (t <= s.x.start || t >= s.x.start + lengthOf(s.x)) return ed.toast(txt('Setze die Abspielposition in die Musik'));
      const at = s.x.in + t - s.x.start;
      trim(p, s.x, side, at);
      if (side === 'in') s.x.start = t;
      return ed.commit(side === 'in' ? txt('Anfang abgeschnitten') : txt('Ende abgeschnitten'));
    }
    const lay = layout(p);
    const e = lay.find((x) => x.clip.id === s?.x.id && t > x.start && t < x.end) || lay.findLast((x) => t > x.start && t < x.end);
    if (!e) return ed.toast(txt('Setze die Abspielposition in einen Clip'));
    trim(p, e.clip, side, e.clip.in + t - e.start);
    ed.selected = e.clip.id;
    ed.commit(side === 'in' ? txt('Anfang abgeschnitten') : txt('Ende abgeschnitten'));
    if (side === 'in') { const n = layout(p).find((x) => x.clip === e.clip || x.clip.id === e.clip.id); ed.seek(n.start + n.tin); }
  }
  function move(dir) {
    const s = item();
    if (s?.kind !== 'clip') return ed.toast(txt('Wähle zuerst einen Clip aus'));
    const i = ed.movie.clips.indexOf(s.x);
    if (moveClip(ed.movie, s.x.id, i + dir)) ed.commit(txt('Clip verschoben'));
  }
  function allTransitions(type) {
    if (ed.movie.clips.length < 2) return ed.toast(txt('Dafür braucht es mindestens zwei Clips'));
    ed.movie.clips.forEach((c, i) => { if (i) c.trans = { type, dur: c.trans.dur || 1 }; });
    ed.commit(type === 'none' ? txt('Übergänge entfernt') : txt('Übergänge gesetzt'));
  }
  /** The whole movie comes out of black and goes back into it; again takes that away. */
  function fadeMovie() {
    const a = ed.movie.clips[0], b = ed.movie.clips.at(-1);
    if (!a) return ed.toast(txt('Füge zuerst ein Video oder Foto hinzu'));
    const on = !(a.fadeIn && b.fadeOut);
    a.fadeIn = on ? a.fadeIn || 1 : 0;
    b.fadeOut = on ? b.fadeOut || 1 : 0;
    ed.commit(on ? txt('Film ein- und ausgeblendet') : txt('Blenden am Anfang und Ende entfernt'));
    ed.toast(on ? txt('Der Film beginnt und endet jetzt mit einer Blende') : txt('Blenden am Anfang und Ende entfernt'));
  }
  function still() {
    if (!duration(ed.movie)) return;
    player.canvas.toBlob((b) => b && hooks.download(b, 'png'), 'image/png');
  }

  // ---------------------------------------------------------------- tool column

  const needSel = () => !item();
  const TOOLS = [
    ['add', txt('Video oder Foto hinzufügen'), 'I', '<rect x="3.5" y="6" width="12" height="12" rx="2"/><path d="M15.5 10.5l5-2.5v8l-5-2.5M9.5 9.5v5M7 12h5"/>', () => $('media-file').click()],
    ['title', txt('Titel hinzufügen'), 'T', '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>', addTitle],
    ['music', txt('Musik hinzufügen'), 'M', '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>', () => $('music-file').click()],
    null,
    ['split', txt('An der Abspielposition teilen'), 'S', '<path d="M12 3v18" stroke-dasharray="2.5 2.5"/><path d="M9 7H5a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 5 17h4M15 7h4a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 17h-4"/>', split],
    ['cutin', txt('Alles davor abschneiden'), 'Q', '<path d="M10 4v16M10 7h8.5a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H10"/><path d="M4 9.5l3 5M7 9.5l-3 5"/>', () => cutTo('in')],
    ['cutout', txt('Alles danach abschneiden'), 'W', '<path d="M14 4v16M14 7H5.5A1.5 1.5 0 0 0 4 8.5v7A1.5 1.5 0 0 0 5.5 17H14"/><path d="M17 9.5l3 5M20 9.5l-3 5"/>', () => cutTo('out')],
    null,
    ['left', txt('Clip nach vorn'), null, '<path d="M19 12H5M11 6l-6 6 6 6"/>', () => move(-1), () => item()?.kind !== 'clip' || ed.movie.clips[0] === item().x],
    ['right', txt('Clip nach hinten'), null, '<path d="M5 12h14M13 6l6 6-6 6"/>', () => move(1), () => item()?.kind !== 'clip' || ed.movie.clips.at(-1) === item().x],
    ['dup', txt('Duplizieren'), `${MOD}D`, '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>', duplicate, needSel],
    ['del', txt('Löschen'), txt('Entf'), '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 10.5v6M13.5 10.5v6"/>', remove, needSel],
  ];
  $('tools').replaceChildren(...TOOLS.map((t) => (t ? el('button', { type: 'button', class: 'tool', 'data-tool': t[0], 'data-tip': t[1], 'data-key': t[2], 'aria-label': t[1], onclick: () => ed.movie && t[4]() }, svg(t[3])) : el('hr'))));
  attachTooltips($('tools'));

  function updateButtons() {
    if (!ed.movie) return;
    $('btn-undo').disabled = history.at <= 0;
    $('btn-redo').disabled = history.at >= history.list.length - 1;
    $('btn-export').disabled = !ed.movie.clips.length;
    for (const t of TOOLS) if (t?.[5]) $('tools').querySelector(`[data-tool="${t[0]}"]`).disabled = t[5]();
    $('tl-hint').textContent = !ed.movie.clips.length ? '' : item() ? txt('Rote Ränder ziehen: kürzen · Clip ziehen: verschieben') : txt('Rote Linie ziehen: Stelle suchen · Clip antippen: auswählen');
  }

  // ---------------------------------------------------------------- settings of the selection

  const prop = (label, ...c) => el('label', { class: 'prop' }, el('span', {}, label), el('span', { class: 'slider' }, ...c));
  /** Live changes: set() while moving, one history step per control. */
  function slider(label, min, max, step, value, fmt, set, name) {
    const out = el('output', {}, fmt(value));
    const r = el('input', { type: 'range', min, max, step, value, 'aria-label': label });
    r.addEventListener('input', () => { set(Number(r.value)); out.textContent = fmt(Number(r.value)); ed.changed(); });
    r.addEventListener('change', () => ed.commit(name));
    return prop(label, r, out);
  }
  function number(label, value, set, { min = 0, max = 86400, step = 0.1, unit = 's', name = txt('Zeit geändert') } = {}) {
    const i = el('input', { type: 'number', class: 'num', min, max, step, value: Math.round(value * 100) / 100, 'aria-label': label });
    i.addEventListener('change', () => { const v = Number(i.value); if (Number.isFinite(v)) set(Math.min(max, Math.max(min, v))); ed.commit(name); renderProps(); });
    return prop(label, i, el('span', { class: 'unit' }, unit));
  }
  const choice = (label, options, value, set, name) => { const s = select({ 'aria-label': label, onchange: () => { set(s.value); ed.commit(name); renderProps(); } }, options, String(value)); return prop(label, s); };
  const check = (label, value, set, name) => { const c = el('input', { type: 'checkbox', checked: value, onchange: () => { set(c.checked); ed.commit(name); } }); return prop(label, c); };
  const color = (label, value, set, name) => { const c = el('input', { type: 'color', value, 'aria-label': label }); c.addEventListener('input', () => { set(c.value); ed.changed(); }); c.addEventListener('change', () => ed.commit(name)); return prop(label, c); };
  const pct = (v) => `${Math.round(v * 100)}${PCT}`;
  const secs = (v) => `${v.toLocaleString(LOCALE, { maximumFractionDigits: 1 })} s`;

  function renderProps() {
    const p = ed.movie;
    if (!p) return;
    const s = item();
    const x = s?.x;
    let list;
    if (!s) {
      const shape = SHAPES.find(([, , w, h]) => Math.abs(p.w / p.h - w / h) < 0.005)?.[0] || 'eigen';
      const first = p.clips[0] && mediaOf(p, p.clips[0]);
      const rates = p.media.map((m) => { const t = fileOf(m)?.tracks?.find((k) => k.kind === 'video'); return t ? rateOf(t) : 0; });
      list = [
        el('h3', {}, 'Film'),
        choice('Format', [...SHAPES.map(([id, label]) => [id, label]), ...(shape === 'eigen' ? [['eigen', `${p.w} × ${p.h}`]] : []), ...(first ? [['clip', txt('Wie der erste Clip')]] : [])], shape, (v) => {
          if (v === 'clip') return shapeLike(first);
          const f = SHAPES.find(([id]) => id === v);
          if (f) { p.w = f[2]; p.h = f[3]; }
        }, txt('Format geändert')),
        color(txt('Hintergrund'), p.bg, (v) => { p.bg = v; }, txt('Hintergrund geändert')),
        choice(txt('Bilder pro Sekunde'), [['0', txt`Automatisch (${autoFps(rates)})`], ['24', '24'], ['25', '25'], ['30', '30'], ['50', '50'], ['60', '60']], p.fps, (v) => { p.fps = Number(v); }, txt('Bildrate geändert')),
        el('p', {}, p.clips.length ? txt('Wähle in der Zeitleiste einen Clip, Titel oder Musik aus, um sie einzustellen.') : txt('Das Format richtet sich nach dem ersten Video.')),
      ];
    } else if (s.kind === 'clip') {
      const m = mediaOf(p, x);
      const i = p.clips.indexOf(x);
      const image = m.kind === 'image';
      const next = p.clips[i + 1];
      list = [
        el('h3', {}, m.name),
        image ? number(txt('Dauer'), lengthOf(x), (v) => { x.in = 0; x.out = v; }, { min: 0.1, max: 3600, name: txt('Dauer geändert') }) : null,
        image ? null : number(txt('Von'), x.in, (v) => trim(p, x, 'in', v), { max: m.dur, name: txt('Länge geändert') }),
        image ? null : number(txt('Bis'), x.out, (v) => trim(p, x, 'out', v), { max: m.dur, name: txt('Länge geändert') }),
        image ? null : slider(txt('Lautstärke'), 0, 2, 0.05, x.vol, pct, (v) => { x.vol = v; }, txt('Lautstärke geändert')),
        i ? choice(txt('Übergang davor'), TRANSITIONS, x.trans.type, (v) => { x.trans = { type: v, dur: x.trans.dur || 1 }; }, txt('Übergang geändert')) : null,
        i && x.trans.type !== 'none' ? slider(txt('Dauer des Übergangs'), 0.2, 3, 0.1, x.trans.dur, secs, (v) => { x.trans.dur = v; }, txt('Übergang geändert')) : null,
        // Where a transition joins two clips there is nothing to fade.
        i && x.trans.type !== 'none' ? null : slider(txt('Einblenden§fade'), 0, 5, 0.1, x.fadeIn || 0, secs, (v) => { x.fadeIn = v; }, txt('Einblenden geändert')),
        next && next.trans.type !== 'none' ? null : slider(txt('Ausblenden§fade'), 0, 5, 0.1, x.fadeOut || 0, secs, (v) => { x.fadeOut = v; }, txt('Ausblenden geändert')),
        choice(txt('Bild einpassen'), [['contain', txt('Ganz zeigen')], ['cover', txt('Fläche füllen')]], x.fit, (v) => { x.fit = v; }, txt('Bild eingepasst')),
        el('div', { class: 'prop-actions' },
          el('button', { type: 'button', class: 'pill small', onclick: () => { x.rot = (x.rot + 90) % 360; ed.commit(txt('Gedreht')); } }, txt('Um 90° drehen')),
          image ? null : el('button', { type: 'button', class: 'pill small', onclick: () => { x.vol = x.vol ? 0 : 1; ed.commit(x.vol ? txt('Ton an') : txt('Ton aus')); renderProps(); } }, x.vol ? txt('Ton aus') : txt('Ton an'))),
      ];
    } else if (s.kind === 'title') {
      const area = el('textarea', { class: 'title-text', maxlength: 1000, 'aria-label': txt('Text des Titels') });
      area.value = x.text;
      area.addEventListener('input', () => { x.text = area.value; ed.changed(); });
      area.addEventListener('change', () => ed.commit(txt('Text geändert')));
      const font = Object.entries(FONTS).map(([name, css]) => [css, name]);
      list = [
        el('h3', {}, txt('Titel')), area,
        choice('Position', [['top', txt('Oben')], ['center', txt('Mitte')], ['bottom', txt('Unten')]], x.pos, (v) => { x.pos = v; }, txt('Titel geändert')),
        slider(txt('Größe'), 3, 25, 0.5, x.size, (v) => v.toLocaleString(LOCALE), (v) => { x.size = v; }, txt('Titel geändert')),
        choice(txt('Schrift'), font, x.font, (v) => { x.font = v; }, txt('Titel geändert')),
        color(txt('Farbe'), x.color, (v) => { x.color = v; }, txt('Titel geändert')),
        choice(txt('Hintergrund'), [['none', txt('Keiner')], ['box', txt('Balken')], ['black', txt('Schwarzes Bild')]], x.bg, (v) => { x.bg = v; }, txt('Titel geändert')),
        check(txt('Weich ein- und ausblenden'), x.fade, (v) => { x.fade = v; }, txt('Titel geändert')),
        number(txt('Beginn'), x.start, (v) => { x.start = v; }, { name: txt('Titel verschoben') }),
        number(txt('Dauer'), x.dur, (v) => { x.dur = v; }, { min: 0.2, max: 3600, name: txt('Dauer geändert') }),
      ];
    } else {
      const m = mediaOf(p, x);
      list = [
        el('h3', {}, m.name),
        slider(txt('Lautstärke'), 0, 2, 0.05, x.vol, pct, (v) => { x.vol = v; }, txt('Lautstärke geändert')),
        slider(txt('Einblenden§fade'), 0, 8, 0.5, x.fadeIn, secs, (v) => { x.fadeIn = v; }, txt('Musik geändert')),
        slider(txt('Ausblenden§fade'), 0, 8, 0.5, x.fadeOut, secs, (v) => { x.fadeOut = v; }, txt('Musik geändert')),
        number(txt('Beginn im Film'), x.start, (v) => { x.start = v; }, { name: txt('Musik verschoben') }),
        number(txt('Ab Stelle im Stück'), x.in, (v) => trim(p, x, 'in', v), { max: m.dur, name: txt('Länge geändert') }),
        el('p', {}, txt('Die Musik endet spätestens mit dem Film.')),
      ];
    }
    $('props').replaceChildren(...list.filter(Boolean));
  }

  // ---------------------------------------------------------------- files

  let relinkTarget = null;
  function renderMedia() {
    const p = ed.movie;
    if (!p) return;
    const used = usedMedia(p);
    if (!used.length) { $('media').replaceChildren(el('li', { class: 'muted' }, txt('Noch keine Dateien.'))); return; }
    $('media').replaceChildren(...used.map((m) => {
      const f = fileOf(m);
      const up = uploads.get(m.key);
      const where = m.src ? txt('gespeichert') : txt('wird gespeichert …');
      return el('li', {},
        el('span', { class: 'm-name', title: m.name }, m.name),
        el('span', { class: 'm-meta' }, [m.kind === 'image' ? `${m.w} × ${m.h}` : fmtTime(m.dur, false), fmtSize(m.size), where].join(' · ')),
        f?.warn ? el('span', { class: 'm-warn' }, f.warn) : null,
        typeof up === 'string' && !m.src ? el('span', { class: 'm-warn' }, up) : null,
        state(m).failed ? el('span', { class: 'm-warn' }, state(m).failed) : null,
        !f && state(m).failed ? el('button', { type: 'button', class: 'pill small', onclick: () => { relinkTarget = m; $('relink-file').click(); } }, txt('Datei auswählen …')) : null);
    }));
  }
  $('relink-file').addEventListener('change', (e) => {
    const file = e.target.files[0], m = relinkTarget;
    e.target.value = '';
    if (file && m) track(replaceFile(m, file));
  });
  async function replaceFile(m, file) {
    const doc = hooks.docId();
    note(txt`„${file.name}“ wird geöffnet …`);
    try {
      const n = await relink(m, file);
      const cur = hooks.docId() === doc && ed.movie?.media.find((k) => k.id === m.id);
      if (!cur) return note('');
      Object.assign(cur, { ...n, id: cur.id });
      for (const c of [...ed.movie.clips, ...ed.movie.music]) if (c.media === cur.id && cur.kind !== 'image') c.out = Math.min(c.out, cur.dur);
      ed.commit(txt('Datei ersetzt'));
      hooks.added();
    } catch (err) { alert(err.message); }
    note('');
    renderNote();
  }

  let busyNote = '';
  function note(text) { busyNote = text; renderNote(); }
  function renderNote() {
    const p = ed.movie;
    if (!p) return;
    $('stage-empty').hidden = p.clips.length > 0 || !!busyNote;
    const missing = usedMedia(p).filter((m) => !fileOf(m));
    const loading = missing.filter((m) => !state(m).failed);
    const msg = busyNote || (loading.length ? txt`${loading.length === 1 ? txt`„${loading[0].name}“ wird` : txt`${loading.length} Dateien werden`} geladen …${state(loading[0]).progress ? ` ${Math.round(state(loading[0]).progress * 100)}${PCT}` : ''}` : missing.length ? txt`${missing.length === 1 ? txt('Eine Datei fehlt') : txt`${missing.length} Dateien fehlen`} auf diesem Gerät – unter Einstellungen → Dateien auswählen` : '');
    $('stage-note').textContent = msg;
    $('stage-note').hidden = !msg;
  }
  ed.note = note;

  function renderHistory() {
    const list = $('history');
    list.replaceChildren(...history.list.map((h, i) => el('li', { class: i === history.at ? 'on' : i > history.at ? 'undone' : '', onclick: () => ed.jump(i) }, h.label)));
    const on = list.querySelector('.on');
    if (on) list.scrollTop = on.offsetTop - list.offsetTop - list.clientHeight / 2;
  }

  // ---------------------------------------------------------------- menus

  const MENUS = [
    [txt('Datei'), [
      [txt('Neuer Film …'), () => hooks.newMovie()],
      [txt('Video als neuen Film öffnen …'), () => hooks.openVideo()],
      '-',
      [txt('Video oder Foto hinzufügen …'), () => $('media-file').click(), 'I'],
      [txt('Musik hinzufügen …'), () => $('music-file').click(), 'M'],
      [txt('Aus Office hinzufügen …'), () => hooks.office()],
      '-',
      [txt('Exportieren …'), () => hooks.export(), `${MOD}E`],
      [txt('Dieses Bild als PNG speichern'), still],
      '-',
      [txt('Versionen …'), () => hooks.versions()],
      [txt('Speichern unter …'), () => hooks.saveAs()],
    ]],
    [txt('Bearbeiten'), [
      [txt('Rückgängig'), () => ed.undo(), `${MOD}Z`],
      [txt('Wiederholen'), () => ed.redo(), isMac ? '⇧⌘Z' : txt('Strg+Y')],
      '-',
      [txt('An der Abspielposition teilen'), split, 'S'],
      [txt('Alles davor abschneiden'), () => cutTo('in'), 'Q'],
      [txt('Alles danach abschneiden'), () => cutTo('out'), 'W'],
      '-',
      [txt('Duplizieren'), duplicate, `${MOD}D`],
      [txt('Löschen'), remove, txt('Entf')],
      '-',
      [txt('Clip nach vorn'), () => move(-1)],
      [txt('Clip nach hinten'), () => move(1)],
    ]],
    ['Film', [
      [txt('Titel hinzufügen'), addTitle, 'T'],
      '-',
      [txt('Format und Hintergrund …'), () => { ed.select(null); openPanels(true); }],
      [txt('Alle Clips überblenden'), () => allTransitions('fade')],
      [txt('Alle Clips verwandeln'), () => allTransitions('morph')],
      [txt('Alle Übergänge entfernen'), () => allTransitions('none')],
      '-',
      [txt('Film ein- und ausblenden (an/aus)'), fadeMovie],
    ]],
    [txt('Ansicht'), [
      [txt('Zeitleiste vergrößern'), () => tl.zoom(1.6), '+'],
      [txt('Zeitleiste verkleinern'), () => tl.zoom(1 / 1.6), '−'],
      [txt('Ganzer Film'), () => tl.fit(), '0'],
      '-',
      [txt('Einstellungen, Dateien und Verlauf ein/aus'), () => togglePanels()],
    ]],
  ];
  const closers = [];
  $('menus').replaceChildren(...MENUS.map(([title, items]) => {
    const btn = el('button', { type: 'button', class: 'menubtn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, title);
    const list = el('div', { class: 'popmenu', role: 'menu', hidden: true }, ...items.map((it) => (it === '-' ? el('hr') : el('button', { type: 'button', role: 'menuitem', onclick: () => ed.movie && it[1]() }, it[0], it[2] ? el('kbd', {}, it[2]) : null))));
    const close = () => { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    closers.push(close);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => { const open = list.hidden; for (const c of closers) c(); if (open) { list.hidden = false; btn.setAttribute('aria-expanded', 'true'); } });
    list.addEventListener('click', (e) => e.target.closest('button') && close());
    addEventListener('pointerdown', (e) => !btn.parentElement.contains(e.target) && close(), true);
    addEventListener('keydown', (e) => e.key === 'Escape' && close());
    return el('div', { class: 'filemenu' }, btn, list);
  }));

  function openPanels(open) {
    document.body.classList.toggle('panels-closed', !open);
    $('btn-panels').setAttribute('aria-expanded', String(open));
    requestAnimationFrame(() => player.resize());
  }
  const togglePanels = () => openPanels(document.body.classList.contains('panels-closed'));
  openPanels(innerWidth >= 900);
  $('btn-panels').addEventListener('click', togglePanels);

  // ---------------------------------------------------------------- buttons, drop, keyboard

  $('btn-undo').addEventListener('click', () => ed.undo());
  $('btn-redo').addEventListener('click', () => ed.redo());
  $('btn-export').addEventListener('click', () => hooks.export());
  $('tr-play').addEventListener('click', () => player.toggle());
  $('tr-start').addEventListener('click', () => ed.seek(0));
  $('tr-end').addEventListener('click', () => ed.seek(player.total));
  $('stage').addEventListener('click', () => player.toggle());
  $('empty-add').addEventListener('click', () => $('media-file').click());
  for (const id of ['media-file', 'music-file']) $(id).addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length && ed.movie) ed.addFiles(files); });
  new ResizeObserver(() => ed.movie && player.resize()).observe($('stage-wrap'));

  const view = $('film-view');
  let depth = 0;
  const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
  view.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; $('drop').hidden = false; } });
  view.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
  view.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
  view.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('drop').hidden = true; if (ed.movie) ed.addFiles([...e.dataTransfer.files]); });

  addEventListener('keydown', (e) => {
    if (document.body.dataset.view !== 'film' || !ed.movie || document.querySelector('dialog[open]')) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && (/TEXTAREA|SELECT/.test(t.tagName) || (t.tagName === 'INPUT' && !['range', 'checkbox', 'color'].includes(t.type)));
    if (typing) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const run = (fn) => { e.preventDefault(); fn(); };
    if (mod) {
      if (key === 'z') return run(() => (e.shiftKey ? ed.redo() : ed.undo()));
      if (key === 'y') return run(() => ed.redo());
      if (key === 'd') return run(duplicate);
      if (key === 'e') return run(() => hooks.export());
      return;
    }
    if (e.altKey) return;
    if (key === ' ') { if (t.tagName === 'BUTTON' && t.id !== 'tr-play') t.blur(); return run(() => player.toggle()); }
    const range = t.tagName === 'INPUT';
    const map = {
      s: split, q: () => cutTo('in'), w: () => cutTo('out'), t: addTitle, i: () => $('media-file').click(), m: () => $('music-file').click(),
      delete: remove, backspace: remove, home: () => ed.seek(0), end: () => ed.seek(player.total), escape: () => ed.select(null),
      '+': () => tl.zoom(1.6), '=': () => tl.zoom(1.6), '-': () => tl.zoom(1 / 1.6), 0: () => tl.fit(),
      ...(range ? {} : { arrowleft: () => ed.seek(player.t - (e.shiftKey ? 1 : 1 / 30)), arrowright: () => ed.seek(player.t + (e.shiftKey ? 1 : 1 / 30)) }),
    };
    if (map[key]) run(map[key]);
  });
  return ed;
}
