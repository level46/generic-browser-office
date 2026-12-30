/**
 * Presenting: the slides full screen – hidden slides skipped, transitions between slides,
 * elements appearing click by click, videos and sounds, advancing on its own with music if
 * set; a laser pointer (L), drawing on the slide (D, E erases), an overview of all slides (G),
 * a number and Enter to jump. The presenter view – current and next slide, notes, a clock and
 * a timer – runs in a second window; both stay on the same slide and click through a
 * BroadcastChannel, and its pointer becomes the laser on the big screen.
 */
import { txt, txh, LOCALE } from '../../shared/lang.js';
import { H, animSteps, shownSlides, widthOf } from './deck.js';
import { renderSlide, scaledSlide } from './render.js';

const NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n']);
const PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p']);

export const channelName = (id) => `praesentation-${id}`;

/** The element ids not shown yet at click `step` of a slide. */
function hiddenAt(slide, step) {
  return new Set(animSteps(slide).slice(step).flat());
}

/** A slide node scaled to fit (w × h px). */
function fitted(deck, slide, w, h, opts) {
  const W = widthOf(deck);
  const s = Math.min(w / W, h / H);
  const node = renderSlide(deck, slide, opts);
  node.style.transform = `scale(${s})`;
  return { node, s };
}

/** Full-screen show in this window. Returns { go, close }. */
export function startShow(deck, index, { id, onEnd } = {}) {
  const W = widthOf(deck);
  const order = shownSlides(deck).map(([, i]) => i);
  if (!order.length) order.push(index);
  const root = document.createElement('div');
  root.id = 'show';
  root.tabIndex = 0;
  root.innerHTML = txh`
    <div class="show-frame"></div>
    <canvas class="show-ink"></canvas>
    <div class="show-laser" hidden></div>
    <div class="show-counter"></div>
    <div class="show-tools" role="toolbar" aria-label="Vorführen">
      <button type="button" data-t="prev" title="Zurück (←)">◀</button>
      <button type="button" data-t="next" title="Weiter (→)">▶</button>
      <button type="button" data-t="laser" title="Laserpointer (L)">●</button>
      <button type="button" data-t="pen" title="Zeichnen (D)">✎</button>
      <button type="button" data-t="erase" title="Zeichnung löschen (E)">⌫</button>
      <button type="button" data-t="grid" title="Alle Folien (G)">▦</button>
      <button type="button" data-t="end" title="Beenden (Esc)">✕</button>
    </div>
    <div class="show-grid" hidden></div>
    <div class="show-black" hidden></div>`;
  document.body.append(root);
  const q = (s) => root.querySelector(s);
  const frame = q('.show-frame');
  const ink = q('.show-ink');
  const laser = q('.show-laser');
  const counter = q('.show-counter');
  const black = q('.show-black');
  const grid = q('.show-grid');
  const channel = id ? new BroadcastChannel(channelName(id)) : null;
  let pos = order.indexOf(index);
  if (pos < 0) pos = Math.max(0, order.findIndex((i) => i > index));
  let step = 0;
  let ended = false;
  let mode = null; // 'laser' | 'pen'
  let scale = 1;
  let autoTimer = 0;
  let typed = '';
  let strokes = [];
  let drawing = null;
  const music = deck.music?.src ? Object.assign(new Audio(deck.music.src), { loop: true }) : null;
  music?.play().catch(() => {});

  const slideAt = (p) => deck.slides[order[p]];
  const steps = () => animSteps(slideAt(pos)).length;
  const fit = () => {
    scale = Math.min(innerWidth / W, innerHeight / H);
    frame.style.width = `${W * scale}px`;
    frame.style.height = `${H * scale}px`;
    for (const l of frame.querySelectorAll('.slide')) l.style.transform = `scale(${scale})`;
    const r = frame.getBoundingClientRect();
    Object.assign(ink.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    ink.width = Math.max(1, Math.round(r.width * devicePixelRatio));
    ink.height = Math.max(1, Math.round(r.height * devicePixelRatio));
    redrawInk();
  };
  const tell = () => channel?.postMessage({ type: 'go', index: ended ? -1 : order[pos], step });

  /** Draw slide `p` at click `s`; with its transition when it is new. */
  const draw = (p, s, transition) => {
    clearTimeout(autoTimer);
    ended = false;
    pos = p;
    step = s;
    strokes = [];
    redrawInk();
    const slide = slideAt(p);
    const node = renderSlide(deck, slide, { hide: hiddenAt(slide, s), live: true });
    node.style.transform = `scale(${scale})`;
    const layer = document.createElement('div');
    layer.className = 'show-layer';
    layer.append(node);
    const old = [...frame.children];
    if (transition && slide.trans) {
      layer.style.setProperty('--dur', `${slide.trans.dur}ms`);
      layer.classList.add('tr-in', `tr-${slide.trans.type}`);
      for (const o of old) {
        o.style.setProperty('--dur', `${slide.trans.dur}ms`);
        o.classList.add('tr-out', `tr-${slide.trans.type}`);
        for (const m of o.querySelectorAll('video, audio')) m.pause();
      }
      frame.append(layer);
      setTimeout(() => old.forEach((o) => o.remove()), slide.trans.dur + 50);
    } else frame.replaceChildren(layer);
    for (const m of layer.querySelectorAll('[data-autoplay="1"]')) if (!m.closest('.anim-hidden')) m.play().catch(() => {});
    counter.textContent = `${order[p] + 1} / ${deck.slides.length}`;
    scheduleAuto();
    tell();
  };

  /** The next click: the next animation, or the next slide. */
  const next = () => {
    if (ended) return close();
    if (step < steps()) {
      const ids = animSteps(slideAt(pos))[step];
      step++;
      for (const elId of ids) {
        const n = frame.lastElementChild?.querySelector(`.el[data-id="${elId}"]`);
        const el = slideAt(pos).els.find((e) => e.id === elId);
        if (!n || !el) continue;
        n.classList.remove('anim-hidden');
        n.style.setProperty('--fly', { up: '0 60%', down: '0 -60%', left: '60% 0', right: '-60% 0' }[el.anim.dir ?? 'up']);
        n.classList.add('anim-in', `anim-${el.anim.type}`);
        n.querySelector('[data-autoplay="1"]')?.play().catch(() => {});
      }
      scheduleAuto();
      tell();
      return;
    }
    if (pos + 1 < order.length) return draw(pos + 1, 0, true);
    if (deck.auto?.loop) return draw(0, 0, true);
    // One step past the end: a black "end" screen, then leave.
    ended = true;
    clearTimeout(autoTimer);
    for (const m of frame.querySelectorAll('video, audio')) m.pause();
    frame.replaceChildren();
    counter.textContent = txt('Ende – noch einmal weiter zum Beenden');
    tell();
  };
  const prev = () => {
    if (ended) return draw(pos, steps(), false);
    if (step > 0) return draw(pos, step - 1, false);
    if (pos > 0) draw(pos - 1, animSteps(slideAt(pos - 1)).length, false);
  };
  const go = (deckIndex, s = 0) => {
    const p = order.indexOf(deckIndex);
    if (p >= 0) draw(p, s, false);
  };

  /** Advancing on its own: a slide's own seconds, or the deck's. Animations come one per second. */
  function scheduleAuto() {
    clearTimeout(autoTimer);
    const sec = slideAt(pos)?.auto ?? deck.auto?.sec;
    if (!sec || ended) return;
    autoTimer = setTimeout(next, step < steps() ? 1000 : sec * 1000);
  }

  // ---- drawing on the slide (in slide units, so it survives resizing)
  function redrawInk() {
    const c = ink.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, ink.width, ink.height);
    const k = ink.width / W || 1;
    c.setTransform(k, 0, 0, k, 0, 0);
    c.lineCap = c.lineJoin = 'round';
    c.strokeStyle = '#ff2d2d';
    c.lineWidth = 6;
    for (const s of strokes) {
      c.beginPath();
      s.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.stroke();
    }
  }
  const toSlide = (e) => {
    const r = frame.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  ink.addEventListener('pointerdown', (e) => {
    if (mode !== 'pen') return;
    e.preventDefault();
    e.stopPropagation();
    drawing = [toSlide(e)];
    strokes.push(drawing);
    ink.setPointerCapture(e.pointerId);
  });
  ink.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    drawing.push(toSlide(e));
    redrawInk();
  });
  ink.addEventListener('pointerup', () => (drawing = null));
  ink.addEventListener('click', (e) => mode === 'pen' && e.stopPropagation());

  const setMode = (m) => {
    mode = mode === m ? null : m;
    root.classList.toggle('mode-pen', mode === 'pen');
    root.classList.toggle('mode-laser', mode === 'laser');
    laser.hidden = mode !== 'laser';
    for (const b of root.querySelectorAll('[data-t="laser"], [data-t="pen"]')) b.classList.toggle('on', b.dataset.t === mode);
  };
  const placeLaser = (x, y) => {
    const r = frame.getBoundingClientRect();
    laser.style.left = `${r.left + (x / W) * r.width}px`;
    laser.style.top = `${r.top + (y / H) * r.height}px`;
  };

  // ---- overview of all slides
  const toggleGrid = (on = grid.hidden) => {
    grid.hidden = !on;
    if (!on) return root.focus();
    const size = Math.max(160, Math.min(320, Math.floor(innerWidth / 5) - 20));
    grid.replaceChildren(...order.map((i, p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `show-tile${p === pos ? ' on' : ''}`;
      b.append(scaledSlide(deck, deck.slides[i], size), Object.assign(document.createElement('span'), { textContent: String(i + 1) }));
      b.onclick = (e) => {
        e.stopPropagation();
        toggleGrid(false);
        draw(p, 0, false);
      };
      return b;
    }));
    grid.querySelector('.on')?.focus();
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!grid.hidden) return toggleGrid(false);
      if (mode) return setMode(mode);
      return close();
    }
    if (!grid.hidden) return;
    if (/^\d$/.test(e.key)) {
      typed += e.key;
      return;
    }
    if (e.key === 'Enter' && typed) {
      e.preventDefault();
      go(Number(typed) - 1);
      typed = '';
      return;
    }
    typed = '';
    if (NEXT.has(e.key)) next();
    else if (PREV.has(e.key)) prev();
    else if (e.key === 'Home') draw(0, 0, false);
    else if (e.key === 'End') draw(order.length - 1, 0, false);
    else if (e.key === 'b' || e.key === '.') black.hidden = !black.hidden;
    else if (e.key === 'l' || e.key === 'L') setMode('laser');
    else if (e.key === 'd' || e.key === 'D') setMode('pen');
    else if (e.key === 'e' || e.key === 'E') {
      strokes = [];
      redrawInk();
    } else if (e.key === 'g' || e.key === 'G') toggleGrid();
    else return;
    e.preventDefault();
  };
  // Click or tap: right two thirds forward, left third back. Swipes too.
  let touchX = null;
  const onClick = (e) => {
    if (e.target.closest('a, button, video, audio, .show-grid') || mode) return;
    if (e.clientX < innerWidth / 3) prev();
    else next();
  };
  q('.show-tools').addEventListener('click', (e) => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    if (!t) return;
    e.stopPropagation();
    if (t === 'prev') prev();
    else if (t === 'next') next();
    else if (t === 'laser' || t === 'pen') setMode(t);
    else if (t === 'erase') {
      strokes = [];
      redrawInk();
    } else if (t === 'grid') toggleGrid();
    else if (t === 'end') close();
  });
  const onTouchStart = (e) => (touchX = mode ? null : e.touches[0].clientX);
  const onTouchEnd = (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 50) {
      e.preventDefault();
      dx < 0 ? next() : prev();
    }
  };
  let hideTimer = 0;
  const onMove = (e) => {
    root.classList.add('pointer');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => root.classList.remove('pointer'), 1800);
    if (mode === 'laser') {
      laser.style.left = `${e.clientX}px`;
      laser.style.top = `${e.clientY}px`;
    }
  };
  const onFullscreen = () => {
    if (!document.fullscreenElement && !closing) close();
  };
  if (channel) {
    channel.onmessage = (e) => {
      const d = e.data;
      if (d?.type === 'go') {
        if (d.index < 0) {
          if (!ended) next();
        } else go(d.index, d.step ?? 0);
      } else if (d?.type === 'next') next();
      else if (d?.type === 'prev') prev();
      else if (d?.type === 'end') close(false);
      else if (d?.type === 'hello') tell();
      else if (d?.type === 'laser') {
        if (d.x === null) {
          if (mode !== 'laser') laser.hidden = true;
        } else {
          laser.hidden = false;
          placeLaser(d.x, d.y);
        }
      }
    };
  }

  let closing = false;
  function close(tellOthers = true) {
    if (closing) return;
    closing = true;
    clearTimeout(autoTimer);
    music?.pause();
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', fit);
    document.removeEventListener('fullscreenchange', onFullscreen);
    if (tellOthers) channel?.postMessage({ type: 'end' });
    channel?.close();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    root.remove();
    onEnd?.(order[Math.min(pos, order.length - 1)]);
  }

  addEventListener('keydown', onKey, true);
  addEventListener('resize', fit);
  document.addEventListener('fullscreenchange', onFullscreen);
  root.addEventListener('click', onClick);
  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchend', onTouchEnd);
  root.addEventListener('pointermove', onMove);
  fit();
  draw(pos, 0, false);
  root.focus();
  return { go, close };
}

/** The presenter view, filling `root`: current and next slide, notes, clock, timer, controls. */
export function startPresenter(root, deck, { id, name, index = 0 }) {
  const channel = new BroadcastChannel(channelName(id));
  const order = shownSlides(deck).map(([, i]) => i);
  let current = Math.max(0, order.indexOf(index));
  let step = 0;
  let ended = false;
  const started = Date.now();
  root.innerHTML = txh`
    <header class="pv-head">
      <strong class="pv-name"></strong>
      <span class="pv-count"></span>
      <span class="pv-timer" title="Seit Beginn">0:00</span>
      <span class="pv-clock"></span>
    </header>
    <div class="pv-main">
      <div class="pv-now"><div class="pv-label">Jetzt <span class="pv-step"></span> · der Zeiger hier ist der Laserpointer</div><div class="pv-slide pv-cur"></div></div>
      <div class="pv-side">
        <div class="pv-label">Als Nächstes</div><div class="pv-slide pv-next"></div>
        <div class="pv-label">Notizen</div><div class="pv-notes" tabindex="0"></div>
      </div>
    </div>
    <footer class="pv-foot">
      <button type="button" class="pill" data-go="-1">← Zurück</button>
      <button type="button" class="pill primary" data-go="1">Weiter →</button>
      <span class="pv-hint">Pfeiltasten, Leertaste · im Vortragsfenster: B schwarz, L Laser, D zeichnen, G Übersicht</span>
      <button type="button" class="pill" data-end>Vortrag beenden</button>
    </footer>`;
  root.querySelector('.pv-name').textContent = name;
  const q = (s) => root.querySelector(s);
  const W = widthOf(deck);

  const place = (box, slide, opts) => {
    box.replaceChildren();
    if (!slide) {
      box.classList.add('empty');
      box.textContent = txt('Ende');
      return;
    }
    box.classList.remove('empty');
    const r = box.getBoundingClientRect();
    const { node, s } = fitted(deck, slide, r.width, r.height || r.width * (H / W), opts);
    const wrap = document.createElement('div');
    wrap.className = 'slide-box';
    wrap.style.width = `${W * s}px`;
    wrap.style.height = `${H * s}px`;
    wrap.append(node);
    box.append(wrap);
  };
  const draw = () => {
    const slide = ended ? null : deck.slides[order[current]];
    const steps = slide ? animSteps(slide).length : 0;
    place(q('.pv-cur'), slide, slide && { hide: hiddenAt(slide, step) });
    // Next: what the next click shows (more of this slide, or the next one).
    if (slide && step < steps) place(q('.pv-next'), slide, { hide: hiddenAt(slide, step + 1) });
    else place(q('.pv-next'), ended ? null : deck.slides[order[current + 1]]);
    q('.pv-count').textContent = slide ? txt`Folie ${order[current] + 1} von ${deck.slides.length}` : txt('Ende');
    q('.pv-step').textContent = steps ? txt`(Klick ${step} von ${steps})` : '';
    const notes = slide?.notes?.trim();
    q('.pv-notes').textContent = notes || txt('Keine Notizen zu dieser Folie.');
    q('.pv-notes').classList.toggle('none', !notes);
  };
  channel.onmessage = (e) => {
    const d = e.data;
    if (d?.type === 'go') {
      ended = d.index < 0;
      if (!ended) {
        current = Math.max(0, order.indexOf(d.index));
        step = d.step ?? 0;
      }
      draw();
    } else if (d?.type === 'end') q('.pv-count').textContent = txt('Vortrag beendet');
  };
  channel.postMessage({ type: 'hello' });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.go) channel.postMessage({ type: Number(b.dataset.go) > 0 ? 'next' : 'prev' });
    if (b.hasAttribute('data-end')) {
      channel.postMessage({ type: 'end' });
      window.close();
    }
  });
  // The pointer over the current slide is the laser pointer on the big screen.
  const cur = q('.pv-cur');
  cur.addEventListener('pointermove', (e) => {
    const box = cur.querySelector('.slide-box')?.getBoundingClientRect();
    if (!box) return;
    const x = ((e.clientX - box.left) / box.width) * W;
    const y = ((e.clientY - box.top) / box.height) * H;
    channel.postMessage(x < 0 || y < 0 || x > W || y > H ? { type: 'laser', x: null } : { type: 'laser', x, y });
  });
  cur.addEventListener('pointerleave', () => channel.postMessage({ type: 'laser', x: null }));
  addEventListener('keydown', (e) => {
    if (NEXT.has(e.key)) channel.postMessage({ type: 'next' });
    else if (PREV.has(e.key)) channel.postMessage({ type: 'prev' });
    else return;
    e.preventDefault();
  });
  addEventListener('resize', draw);
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    q('.pv-timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    q('.pv-clock').textContent = new Date().toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  };
  setInterval(tick, 1000);
  tick();
  requestAnimationFrame(draw);
}
