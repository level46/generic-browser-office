/** "Exportieren": choose format, size and quality, watch the progress, save the finished file. */
import { txt } from '../../shared/lang.js';
import { FORMATS, GIF_SIZES, QUALITIES, SIZES, Cancelled, estimate, exportMovie, support } from './export.js';
import { duration, fileName, fmtTime, outputSize, usedMedia } from './timeline.js';
import { fileOf } from './media.js';
import { fmtSize } from './editor.js';
import { dialog, el, row, select } from '../../tables/js/ui.js';

const KEY = 'gbof.films.export';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };

/** Another file name chosen for a movie, kept while it is open: { name, title }. */
const chosen = new WeakMap();

/** title: the movie's name, offered as the file's name. */
export async function openExport(p, title, save) {
  const missing = usedMedia(p).filter((m) => !fileOf(m));
  if (missing.length) { alert(txt`Zum Exportieren fehlt auf diesem Gerät: ${missing.map((m) => txt`„${m.name}“`).join(', ')}.\n\nWähle die Datei unter Einstellungen → Dateien aus.`); return; }
  const can = await support();
  const saved = load();
  const o = { format: can[saved.format]?.ok ? saved.format : FORMATS.find((f) => can[f.id].ok)?.id || 'mp4', size: 1080, quality: saved.quality || 'high', fps: p.fps };
  // No larger than the movie's own pictures, which would only make the file bigger.
  const own = Math.max(Math.min(p.w, p.h), 0);
  const sizes = SIZES.filter((s, i) => s <= own * 1.05 || i === SIZES.length - 1);
  o.size = sizes.includes(saved.size) ? saved.size : sizes.find((s) => s <= 1080) || sizes[0];

  const before = chosen.get(p);
  const name = el('input', { type: 'text', maxlength: 120, value: fileName(before?.title === title ? before.name : title), 'aria-label': txt('Name der Datei'), autocomplete: 'off', enterkeyhint: 'done' });
  // On phones the keyboard would cover the window, so it does not start in the name.
  const format = select({ 'aria-label': 'Format', autofocus: true }, FORMATS.map((f) => [f.id, `${f.label}${can[f.id].ok ? '' : txt(' – geht hier nicht')}`]), o.format);
  const size = el('select', { 'aria-label': txt('Größe') });
  const quality = select({ 'aria-label': txt('Qualität') }, QUALITIES.map(([id, label]) => [id, label]), o.quality);
  const sizeRow = row(txt('Größe'), size), qualityRow = row(txt('Qualität'), quality);
  const hint = el('p', { class: 'ex-note' }), info = el('p', { class: 'ex-note' }), warn = el('p', { class: 'ex-warn', role: 'alert' });
  let startBtn = null;
  const label = (s) => { const { w, h } = outputSize(p, s); return `${{ 2160: '4K', 1080: 'Full HD', 720: 'HD' }[s] ? `${{ 2160: '4K', 1080: 'Full HD', 720: 'HD' }[s]} · ` : ''}${w} × ${h}`; };
  const render = () => {
    const f = FORMATS.find((x) => x.id === format.value);
    const gif = f.id === 'gif';
    const list = gif ? GIF_SIZES : sizes;
    if (gif !== (size.dataset.gif === '1') || !size.options.length) {
      size.dataset.gif = gif ? '1' : '0';
      size.replaceChildren(...list.map((s) => el('option', { value: s }, label(s))));
      size.value = gif ? 360 : o.size;
    }
    o.format = f.id; o.size = Number(size.value); o.quality = quality.value;
    sizeRow.hidden = !f.video;
    qualityRow.hidden = gif || f.id === 'wav';
    const c = can[f.id];
    hint.textContent = c.note ? `${f.hint} ${c.note}` : f.hint;
    const len = duration(p);
    const bytes = estimate(p, o);
    warn.textContent = !c.ok ? c.why : gif && len > 30 ? txt('GIFs über 30 Sekunden werden sehr groß. Für längere Filme ist MP4 besser.') : bytes > 1.8e9 ? txt('Die Datei wird sehr groß. Auf dem Handy kann der Speicher dafür zu klein sein; eine kleinere Größe wählen.') : '';
    warn.hidden = !warn.textContent;
    info.textContent = txt`Länge ${fmtTime(len, false)}${bytes ? txt` · ungefähr ${fmtSize(bytes)}` : ''}. Der Film wird auf diesem Gerät gerechnet; lass die Seite dabei offen.`;
    if (startBtn) startBtn.disabled = !c.ok;
  };
  for (const s of [format, size, quality]) s.addEventListener('change', render);
  render();
  const { dlg } = dialog(txt('Exportieren'), [row('Name', name), row('Format', format), hint, sizeRow, qualityRow, warn, info], [
    { label: txt('Abbrechen') },
    { label: txt('Exportieren'), primary: true, onclick: () => {
      if (!can[o.format].ok) return false;
      const gif = o.format === 'gif';
      try { localStorage.setItem(KEY, JSON.stringify({ format: o.format, quality: o.quality, size: gif ? saved.size : o.size })); } catch { /* private */ }
      const file = fileName(name.value.trim() || title);
      chosen.set(p, { name: file, title });
      runExport(p, file, { ...o }, save);
      return true;
    } },
  ]);
  startBtn = dlg.querySelector('.share-actions .primary');
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (matchMedia('(pointer: coarse)').matches) name.blur(); else startBtn.click(); } });
  render();
}

async function runExport(p, name, o, save) {
  const f = FORMATS.find((x) => x.id === o.format);
  const ctl = new AbortController();
  const bar = el('i'), text = el('p', { class: 'ex-note', role: 'status' }, txt('Wird vorbereitet …'));
  const progress = el('div', { class: 'bar', role: 'progressbar', 'aria-label': txt('Fortschritt'), 'aria-valuemin': 0, 'aria-valuemax': 100 }, bar);
  let finished = false;
  const { dlg, close } = dialog(txt('Film wird exportiert'), [progress, text], [{ label: txt('Abbrechen') }], { onclose: () => { if (!finished) ctl.abort(); } });
  // The screen would go dark on a phone, and the work would stop with it.
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not here */ }
  const start = performance.now();
  let shown = 0;
  try {
    // Work on a copy: nothing the export reads may change meanwhile.
    const { blob, notes } = await exportMovie(structuredClone(p), o, (m) => fileOf(m), (v) => {
      const now = performance.now();
      if (now - shown < 150 && v < 1) return;
      shown = now;
      bar.style.width = `${(v * 100).toFixed(1)}%`;
      progress.setAttribute('aria-valuenow', Math.round(v * 100));
      const left = ((now - start) / Math.max(v, 0.001)) * (1 - v) / 1000;
      text.textContent = `${Math.round(v * 100)} %${now - start > 2500 && v > 0.02 ? txt` · noch etwa ${left > 90 ? txt`${Math.round(left / 60)} Minuten` : txt`${Math.max(1, Math.round(left))} Sekunden`}` : ''}`;
    }, ctl.signal);
    finished = true;
    close();
    showResult(blob, `${name}.${f.ext}`, f, notes, save);
  } catch (e) {
    const cancelled = e instanceof Cancelled || ctl.signal.aborted;
    finished = true;
    if (dlg.open) close();
    if (!cancelled) { console.error(e); dialog(txt('Exportieren hat nicht geklappt'), [el('p', { class: 'ex-warn' }, e.message)], [{ label: txt('Schließen'), primary: true }]); }
  } finally {
    lock?.release().catch(() => {});
  }
}

function showResult(blob, filename, f, notes, save) {
  const url = URL.createObjectURL(blob);
  const show = f.id === 'gif' ? el('img', { class: 'ex-result', src: url, alt: txt('Vorschau') }) : f.video ? el('video', { class: 'ex-result', src: url, controls: true, playsinline: true }) : el('audio', { class: 'ex-result', src: url, controls: true });
  const file = new File([blob], filename, { type: blob.type });
  // On phones the share sheet is the way into the photo library.
  const share = matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] });
  dialog(txt('Fertig'), [show, el('p', { class: 'ex-note' }, `${filename} · ${fmtSize(blob.size)}`), ...notes.map((n) => el('p', { class: 'ex-warn' }, n))], [
    { label: txt('Schließen') },
    ...(share ? [{ label: txt('Teilen oder sichern …'), onclick: () => { navigator.share({ files: [file] }).catch((e) => { if (e.name !== 'AbortError') alert(txt('Das Teilen hat nicht geklappt. Nimm „Herunterladen“.')); }); return false; } }] : []),
    { label: txt('Herunterladen'), primary: true, onclick: () => { save(blob, filename); return false; } },
  ], { wide: true, onclose: () => setTimeout(() => URL.revokeObjectURL(url), 60000) });
}
