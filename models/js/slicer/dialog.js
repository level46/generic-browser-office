/**
 * "Für den 3D-Druck slicen": settings for the Monoprice Cadet, slicing in a worker, a 3D preview of
 * the toolpaths with a layer slider, print time and filament, and the G-code download.
 */
import { txt, LOCALE, LANG } from '../../../shared/lang.js';
import * as THREE from 'three';
import { dialog, el, row, select } from '../../../tables/js/ui.js';
import { PRINTER, MATERIALS, QUALITIES, DEFAULTS, loadSettings, saveSettings, sliceOptions } from './profile.js';

// Toolpath kinds (core.js KINDS) with the categorical palette, light and dark.
const LEGEND = [
  [txt('Außenwand'), '#257de0', '#338ced'],
  [txt('Innenwände'), '#f47230', '#e76624'],
  [txt('Boden/Deckel'), '#00b894', '#00a888'],
  [txt('Füllung'), '#f2a600', '#d28e05'],
  [txt('Stützen'), '#ee7fac', '#e24d8b'],
  [txt('Rand/Raft'), '#008a17', '#0aac23'],
];

const num = (value, attrs = {}) => el('input', { type: 'number', class: 'num', inputmode: 'decimal', value, ...attrs });
const de = (v, d = 1) => v.toLocaleString(LOCALE, { maximumFractionDigits: d });

export function openSliceDialog({ parts, name, label = '', dark }) {
  const s = loadSettings();
  const mat = () => s.materials[s.material];

  // ------------------------------------------------ settings form
  const f = {
    material: select({ 'aria-label': 'Material' }, Object.entries(MATERIALS).map(([k, m]) => [k, m.name]), s.material),
    temp: num(mat().temp, { min: 150, max: 250, step: 5 }),
    bed: num(mat().bed, { min: 0, max: 50, step: 5 }),
    fan: num(mat().fan, { min: 0, max: 100, step: 10 }),
    speed: num(mat().speed, { min: 10, max: 100, step: 5 }),
    layer: select({ 'aria-label': txt('Schichthöhe') }, QUALITIES.map(([v, l]) => [String(v), l]), String(s.layer)),
    walls: num(s.walls, { min: 1, max: 6, step: 1 }),
    shell: num(s.shell, { min: 0.2, max: 3, step: 0.2 }),
    infill: num(s.infill, { min: 0, max: 100, step: 5 }),
    support: select({ 'aria-label': txt('Stützen') }, [['none', txt('keine')], ['bed', txt('nur vom Druckbett')], ['everywhere', txt('überall')]], s.support),
    supportAngle: num(s.supportAngle, { min: 20, max: 80, step: 5 }),
    adhesion: select({ 'aria-label': txt('Haftung') }, [['skirt', txt('Skirt – Linie mit Abstand')], ['brim', txt('Brim – Rand am Teil')], ['raft', txt('Raft – Unterlage unter dem Teil')], ['none', txt('keine')]], s.adhesion),
    flat: el('input', { type: 'checkbox', checked: s.flat }),
    scale: num(s.scale, { min: 1, max: 1000, step: 1 }),
    retract: num(mat().retract, { min: 0, max: 8, step: 0.5 }),
    retractSpeed: num(mat().retractSpeed, { min: 5, max: 60, step: 5 }),
    firstLayerSpeed: num(s.firstLayerSpeed, { min: 5, max: 50, step: 5 }),
    travelSpeed: num(s.travelSpeed, { min: 20, max: 150, step: 10 }),
    minLayerTime: num(s.minLayerTime, { min: 0, max: 30, step: 1 }),
    start: el('textarea', { class: 'tdlg-text gcode-text', rows: 6, spellcheck: 'false' }),
    end: el('textarea', { class: 'tdlg-text gcode-text', rows: 6, spellcheck: 'false' }),
  };
  f.start.value = s.start;
  f.end.value = s.end;
  const angleRow = row(txt('Überhang ab (°)'), f.supportAngle);
  const fillForm = () => {
    for (const k of ['temp', 'bed', 'fan', 'speed', 'retract', 'retractSpeed']) f[k].value = mat()[k];
    angleRow.hidden = f.support.value === 'none';
  };
  const reset = el('button', { type: 'button', class: 'pill small' }, txt('Standardwerte'));
  const form = el('div', { class: 'slice-form' },
    el('h3', {}, txt`Drucker: ${PRINTER.name} (${PRINTER.bed[0]} × ${PRINTER.bed[1]} × ${PRINTER.height} mm)`),
    row('Material', f.material),
    row(txt('Düse (°C)'), f.temp),
    row(txt('Druckbett (°C, 0: aus)'), f.bed),
    row(txt('Lüfter (%)'), f.fan),
    row(txt('Geschwindigkeit (mm/s)'), f.speed),
    el('h3', {}, txt('Druck')),
    row(txt('Schichthöhe'), f.layer),
    row(txt('Wände'), f.walls),
    row(txt('Boden und Deckel (mm)'), f.shell),
    row(txt('Füllung (%)'), f.infill),
    row(txt('Stützen'), f.support),
    angleRow,
    row(txt('Haftung'), f.adhesion),
    el('h3', {}, txt('Lage')),
    el('label', { class: 'tdlg-check' }, f.flat, txt('Größte flache Seite nach unten')),
    row(txt('Maßstab (%)'), f.scale),
    el('details', { class: 'slice-more' },
      el('summary', {}, txt('Erweitert')),
      row(txt('Rückzug (mm)'), f.retract),
      row(txt('Rückzug (mm/s)'), f.retractSpeed),
      row(txt('Erste Schicht (mm/s)'), f.firstLayerSpeed),
      row(txt('Leerfahrt (mm/s)'), f.travelSpeed),
      row(txt('Mindestzeit je Schicht (s)'), f.minLayerTime),
      el('span', { class: 'tdlg-hint' }, txt('Start-G-Code (nach dem Aufheizen)')), f.start,
      el('span', { class: 'tdlg-hint' }, txt('End-G-Code')), f.end,
      reset,
    ),
  );
  fillForm();

  const read = () => {
    const m = mat();
    const n = (inp, d) => { const v = Number(String(inp.value).replace(',', '.')); return Number.isFinite(v) ? v : d; };
    m.temp = n(f.temp, m.temp); m.bed = n(f.bed, m.bed); m.fan = n(f.fan, m.fan); m.speed = n(f.speed, m.speed);
    m.retract = n(f.retract, m.retract); m.retractSpeed = n(f.retractSpeed, m.retractSpeed);
    s.layer = Number(f.layer.value); s.walls = Math.max(1, Math.round(n(f.walls, s.walls))); s.shell = n(f.shell, s.shell);
    s.infill = Math.min(100, Math.max(0, n(f.infill, s.infill))); s.support = f.support.value; s.supportAngle = n(f.supportAngle, s.supportAngle);
    s.adhesion = f.adhesion.value; s.flat = f.flat.checked; s.scale = Math.max(1, n(f.scale, s.scale));
    s.firstLayerSpeed = n(f.firstLayerSpeed, s.firstLayerSpeed); s.travelSpeed = n(f.travelSpeed, s.travelSpeed); s.minLayerTime = n(f.minLayerTime, s.minLayerTime);
    s.start = f.start.value; s.end = f.end.value;
    angleRow.hidden = s.support === 'none';
    saveSettings(s);
  };
  f.material.addEventListener('change', () => { s.material = f.material.value; fillForm(); saveSettings(s); schedule(); });
  form.addEventListener('change', (e) => { if (e.target !== f.material) { read(); schedule(); } });
  reset.addEventListener('click', () => {
    Object.assign(s, structuredClone(DEFAULTS), { materials: structuredClone(MATERIALS) });
    saveSettings(s);
    for (const k of ['layer', 'walls', 'shell', 'infill', 'support', 'supportAngle', 'adhesion', 'scale', 'firstLayerSpeed', 'travelSpeed', 'minLayerTime', 'start', 'end']) f[k].value = s[k];
    f.material.value = s.material;
    f.flat.checked = s.flat;
    fillForm();
    schedule();
  });

  // ------------------------------------------------ preview
  const canvas = el('canvas', { class: 'slice-canvas', 'aria-label': txt('Vorschau der Druckbahnen') });
  const slider = el('input', { type: 'range', min: 1, max: 1, value: 1, class: 'slice-layer', 'aria-label': txt('Schicht') });
  const layerLabel = el('span', { class: 'slice-layer-label' });
  const bar = el('div', { class: 'slice-progress' }, el('span'));
  const status = el('p', { class: 'slice-status', role: 'status' });
  const legend = el('ul', { class: 'slice-legend', 'aria-label': txt('Farben') }, ...LEGEND.map(([label, light, darkc]) => el('li', {}, el('i', { style: { background: dark() ? darkc : light } }), label)));
  const view = el('div', { class: 'slice-view' }, canvas, bar, el('div', { class: 'slice-layers' }, slider, layerLabel), legend, status);
  const hint = el('p', { class: 'tdlg-hint' }, label ? txt`Nur ${label} – ohne Auswahl wird alles gedruckt. ` : txt('Tipp: Wähle vorher ein Teil aus, um nur dieses zu drucken. '), txt('Die Datei auf die microSD-Karte des Druckers kopieren (oder über seine WLAN-Seite hochladen) und am Drucker starten.'));

  let result = null;
  const { dlg, close } = dialog(txt('3D-Druck: Slicen'), [el('div', { class: 'slice-grid' }, form, view), hint], [
    { label: txt('Schließen') },
    { label: txt('G-Code speichern'), primary: true, onclick: () => { save(); return false; } },
  ], { wide: true, onclose: () => { worker?.terminate(); renderer.dispose(); ro.disconnect(); } });
  dlg.classList.add('slice-dlg');
  const saveBtn = dlg.querySelector('.share-actions .primary');
  saveBtn.disabled = true;

  // three.js scene: bed, toolpaths (layers below dimmed, current layer bright).
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 2000);
  camera.up.set(0, 0, 1);
  const [bw, bd] = PRINTER.bed;
  const target = new THREE.Vector3(bw / 2, bd / 2, 10);
  const orbit = { theta: -Math.PI / 2 + 0.6, phi: 1.0, dist: 230 };
  const bedLines = [];
  for (let x = 0; x <= bw; x += 10) bedLines.push(x, 0, 0, x, bd, 0);
  for (let y = 0; y <= bd; y += 10) bedLines.push(0, y, 0, bw, y, 0);
  const bedGeo = new THREE.BufferGeometry();
  bedGeo.setAttribute('position', new THREE.Float32BufferAttribute(bedLines, 3));
  const bedMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.18 });
  scene.add(new THREE.LineSegments(bedGeo, bedMat));
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(bw, bd), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.08, depthWrite: false }));
  plate.position.set(bw / 2, bd / 2, -0.05);
  scene.add(plate);
  const pathGeo = new THREE.BufferGeometry(), topGeo = new THREE.BufferGeometry();
  const below = new THREE.LineSegments(pathGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 }));
  const current = new THREE.LineSegments(topGeo, new THREE.LineBasicMaterial({ vertexColors: true }));
  below.frustumCulled = current.frustumCulled = false; // their geometry changes with every slice
  scene.add(below, current);
  let starts = [0];
  let framed = '';

  const paint = () => {
    const d = dark();
    renderer.setClearColor(d ? 0x1b1d21 : 0xf4f5f7, 1);
    bedMat.color.set(d ? 0xffffff : 0x000000);
    plate.material.color.set(d ? 0xffffff : 0x000000);
    const { theta, phi, dist } = orbit;
    camera.position.set(target.x + dist * Math.sin(phi) * Math.cos(theta), target.y + dist * Math.sin(phi) * Math.sin(theta), target.z + dist * Math.cos(phi));
    camera.lookAt(target);
    renderer.render(scene, camera);
  };
  const resize = () => {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    paint();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  // Drag to turn, wheel or pinch to zoom.
  const pointers = new Map();
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); });
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      orbit.theta -= (e.clientX - p[0]) * 0.008;
      orbit.phi = Math.min(Math.PI / 2 - 0.02, Math.max(0.05, orbit.phi - (e.clientY - p[1]) * 0.008));
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const other = a === p ? b : a;
      const before = Math.hypot(p[0] - other[0], p[1] - other[1]), after = Math.hypot(e.clientX - other[0], e.clientY - other[1]);
      if (before > 0 && after > 0) orbit.dist = Math.min(600, Math.max(30, orbit.dist * (before / after)));
    }
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    paint();
  });
  const up = (e) => pointers.delete(e.pointerId);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); orbit.dist = Math.min(600, Math.max(30, orbit.dist * Math.exp(e.deltaY * 0.001))); paint(); }, { passive: false });

  const showLayer = () => {
    const L = Number(slider.value);
    const n = starts.length - 1;
    pathGeo.setDrawRange(0, starts[L - 1] * 2);
    topGeo.setDrawRange(starts[L - 1] * 2, (starts[L] - starts[L - 1]) * 2);
    layerLabel.textContent = n ? txt`Schicht ${L} von ${n} · ${de(result.preview[L - 1].z, 2)} mm` : '';
    paint();
  };
  slider.addEventListener('input', showLayer);

  const showResult = (r) => {
    result = r;
    const d = dark();
    const cols = LEGEND.map(([, l, dk]) => new THREE.Color(d ? dk : l));
    let total = 0;
    for (const l of r.preview) total += l.kinds.length;
    const pos = new Float32Array(total * 6), col = new Float32Array(total * 6);
    starts = [0];
    let k = 0;
    for (const l of r.preview) {
      for (let i = 0; i < l.kinds.length; i++, k++) {
        pos.set([l.segs[i * 4], l.segs[i * 4 + 1], l.z, l.segs[i * 4 + 2], l.segs[i * 4 + 3], l.z], k * 6);
        const c = cols[l.kinds[i]] || cols[0];
        col.set([c.r, c.g, c.b, c.r, c.g, c.b], k * 6);
      }
      starts.push(k);
    }
    for (const g of [pathGeo, topGeo]) {
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    // Frame the part (again when its size changes, e.g. with "Maßstab").
    const key = r.size.map((v) => Math.round(v)).join('x');
    if (key !== framed) {
      framed = key;
      target.z = r.size[2] / 2;
      orbit.dist = Math.min(260, Math.max(70, Math.max(...r.size) * 3.6));
    }
    slider.max = String(r.preview.length);
    slider.value = String(r.preview.length);
    const t = r.stats.time;
    const time = t >= 3600 ? `${Math.floor(t / 3600)} h ${Math.round((t % 3600) / 60)} min` : `${Math.max(1, Math.round(t / 60))} min`;
    status.textContent = txt`≈ ${time} · ${de(r.stats.grams)} g ${mat().name} (${de(r.stats.filament / 1000, 2)} m) · ${r.stats.layers} Schichten · ${r.size.map((v) => de(v)).join(' × ')} mm`;
    status.classList.remove('error');
    saveBtn.disabled = false;
    showLayer();
  };

  // ------------------------------------------------ slicing in the worker
  let worker = null, job = 0, timer = 0;
  const run = () => {
    worker?.terminate();
    worker = new Worker(new URL(`./worker.js?lang=${LANG}`, import.meta.url), { type: 'module' });
    const id = ++job;
    saveBtn.disabled = true;
    bar.hidden = false;
    bar.firstChild.style.width = '0%';
    status.textContent = txt('Wird geslict …');
    status.classList.remove('error');
    worker.onmessage = (e) => {
      if (e.data.id !== id) return;
      if (e.data.progress !== undefined) { bar.firstChild.style.width = `${Math.round(e.data.progress * 100)}%`; return; }
      bar.hidden = true;
      worker.terminate();
      worker = null;
      if (e.data.error) {
        result = null;
        status.textContent = e.data.error;
        status.classList.add('error');
        pathGeo.setDrawRange(0, 0); topGeo.setDrawRange(0, 0); layerLabel.textContent = '';
        paint();
      } else showResult(e.data.result);
    };
    worker.onerror = (e) => { bar.hidden = true; status.textContent = txt`Slicen ging nicht: ${e.message || txt('Fehler im Hintergrund')}`; status.classList.add('error'); };
    worker.postMessage({ id, parts, options: sliceOptions(s) });
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, 350); };

  const save = () => {
    if (!result) return;
    const file = `${(name || txt('Modell')).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || txt('Modell')}.gcode`;
    const blob = new Blob([result.gcode], { type: 'text/x-gcode' });
    const a = el('a', { href: URL.createObjectURL(blob), download: file });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  requestAnimationFrame(() => { resize(); run(); });
}
