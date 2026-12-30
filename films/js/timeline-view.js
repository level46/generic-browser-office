/**
 * The timeline on screen: ruler, titles, clips and music, the playhead; dragging to move, the red
 * grips to trim. With a finger the timeline scrolls until something is selected, then it drags that.
 */
import { txt } from '../../shared/lang.js';
import { MIN_CLIP, fmtTime, layout, lengthOf, mediaOf, trim } from './timeline.js';
import { fileOf, peaks, strip } from './media.js';
import { el } from '../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
// Room before second 0; on phones more, because a swipe from the screen's edge means "back".
const COARSE = matchMedia('(pointer: coarse)').matches;
const PAD = COARSE ? 32 : 12;
const RULER = COARSE ? 36 : 24; // its height; --ruler in style.css is the same

/**
 * ed: { movie, selected, time, select(id), seek(t), begin(), commit(label), cancel(), changed() }.
 * Dragging changes the movie directly between begin() and commit().
 */
export function createTimeline(ed) {
  const scroll = $('tl-scroll'), body = $('tl-body'), ruler = $('tl-ruler');
  let pps = 40; // pixels per second
  let fitted = true;
  let busy = false; // something is being dragged
  // While a clip's start is dragged, it and the clips after it stay where they are: { i, dx }, dx in pixels.
  let hold = null;
  const x = (t) => PAD + t * pps;
  const total = () => { const l = layout(ed.movie); const end = l.length ? l.at(-1).end : 0; return Math.max(end, ...ed.movie.titles.map((t) => t.start + t.dur), 0); };

  // ---------------------------------------------------------------- drawing

  let queued = false;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; if (ed.movie) render(); }); } };

  function drawRuler() {
    const w = scroll.clientWidth, d = devicePixelRatio || 1;
    ruler.width = w * d; ruler.height = RULER * d;
    ruler.style.width = `${w}px`;
    const g = ruler.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    g.scale(d, d);
    g.fillStyle = css.getPropertyValue('--muted');
    g.font = `10px ${css.getPropertyValue('--mono')}`;
    const step = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1800].find((s) => s * pps >= 64) || 3600;
    const from = Math.max(0, Math.floor((scroll.scrollLeft - PAD) / pps / step) * step);
    for (let t = from; x(t) - scroll.scrollLeft < w; t += step) {
      const px = x(t) - scroll.scrollLeft;
      g.fillRect(px, RULER - 10, 1, 10);
      g.fillText(fmtTime(t, step < 1), px + 4, RULER - 12);
      for (let k = 1; k < 5; k++) g.fillRect(px + (k * step * pps) / 5, RULER - 4, 1, 4);
    }
  }

  const stripKey = new WeakMap();
  /** Pictures from the video along a clip; only the visible part is drawn. */
  function paintStrip(node, c, left, width) {
    const m = mediaOf(ed.movie, c);
    const s = strip(m, later);
    if (!s || !s.list.length) return;
    const a = Math.max(0, scroll.scrollLeft - left - 100), b = Math.min(width, scroll.scrollLeft + scroll.clientWidth - left + 100);
    if (b <= a) return;
    const cv = node.querySelector('canvas');
    const key = `${s.list.length}|${Math.round(a)}|${Math.round(b)}|${c.in}|${pps}`;
    if (stripKey.get(cv) === key) return;
    stripKey.set(cv, key);
    cv.style.left = `${a}px`; cv.style.width = `${b - a}px`; cv.style.right = 'auto';
    cv.width = Math.round(b - a); cv.height = 62;
    const g = cv.getContext('2d');
    const h = 62, w = (s.w * h) / s.h;
    for (let px = Math.floor(a / w) * w; px < b; px += w) {
      const t = m.kind === 'image' ? 0 : c.in + (px + w / 2) / pps;
      const img = s.list[Math.min(s.list.length - 1, Math.max(0, Math.floor(t / s.step)))];
      g.drawImage(img, px - a, 0, w, h);
    }
  }
  function paintWave(node, item, left, width) {
    const m = mediaOf(ed.movie, item);
    peaks(m).then((pk) => {
      if (!pk || !node.isConnected) return;
      const cv = node.querySelector('canvas');
      const a = Math.max(0, scroll.scrollLeft - left - 100), b = Math.min(width, scroll.scrollLeft + scroll.clientWidth - left + 100);
      if (b <= a) return;
      cv.style.left = `${a}px`; cv.style.width = `${b - a}px`; cv.style.right = 'auto';
      cv.width = Math.round(b - a); cv.height = 38;
      const g = cv.getContext('2d');
      g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--muted');
      g.globalAlpha = 0.45;
      for (let px = 0; px < cv.width; px += 2) {
        const i = Math.floor((item.in + (px + a) / pps) * 50), n = Math.max(1, Math.ceil((2 / pps) * 50));
        let v = 0;
        for (let k = i; k < i + n; k++) if (pk[k] > v) v = pk[k];
        const hh = Math.max(1, v * 34);
        g.fillRect(px, 19 - hh / 2, 1.4, hh);
      }
    }).catch(() => {});
  }

  /** Reuse the nodes already there, so a drag is not interrupted by drawing. */
  function lane(box, list) {
    const old = new Map([...box.children].map((n) => [n.dataset.id, n]));
    list.forEach((it, i) => {
      let n = old.get(it.id);
      if (!n) {
        n = el('div', { class: 'item', role: 'button', tabindex: 0, 'data-id': it.id }, el('canvas'), el('span', { class: 'trans', hidden: true }), el('span', { class: 'fade l', hidden: true }), el('span', { class: 'fade r', hidden: true }), el('span', { class: 'cap' }), el('span', { class: 'grip l' }), el('span', { class: 'grip r' }));
      }
      old.delete(it.id);
      if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null);
      n.style.left = `${it.left}px`;
      n.style.width = `${Math.max(6, it.width)}px`;
      n.classList.toggle('on', ed.selected === it.id);
      n.classList.toggle('missing', !!it.missing);
      n.setAttribute('aria-pressed', String(ed.selected === it.id));
      n.setAttribute('aria-label', it.label);
      n.querySelector('.cap').textContent = it.cap;
      const tr = n.querySelector('.trans');
      tr.hidden = !it.tin;
      if (it.tin) tr.style.width = `${it.tin * pps}px`;
      for (const [side, sec] of [['l', it.fadeIn], ['r', it.fadeOut]]) {
        const f = n.querySelector(`.fade.${side}`);
        f.hidden = !sec;
        if (sec) f.style.width = `${Math.min(it.width, sec * pps)}px`;
      }
      it.paint?.(n);
    });
    for (const n of old.values()) n.remove();
  }

  function render() {
    const p = ed.movie;
    if (!p) return;
    if (fitted) fitScale();
    const lay = layout(p);
    body.style.width = `${Math.max(scroll.clientWidth, x(total()) + 120)}px`;
    lane($('lane-clips'), lay.map((e) => {
      const m = mediaOf(p, e.clip), left = x(e.start) + (hold && e.i >= hold.i ? hold.dx : 0), width = lengthOf(e.clip) * pps;
      return { id: e.clip.id, left, width, tin: e.tin, fadeIn: e.tin ? 0 : e.clip.fadeIn, fadeOut: e.tout ? 0 : e.clip.fadeOut, missing: !fileOf(m), cap: m.name.replace(/\.[^.]+$/, ''), label: `Clip ${e.i + 1}: ${m.name}, ${fmtTime(lengthOf(e.clip))}`, paint: (n) => paintStrip(n, e.clip, left, width) };
    }));
    lane($('lane-titles'), p.titles.map((t) => ({ id: t.id, left: x(t.start), width: t.dur * pps, cap: t.text.replace(/\n/g, ' ') || txt('Titel'), label: txt`Titel: ${t.text}` })));
    lane($('lane-music'), p.music.map((t) => {
      const m = mediaOf(p, t), left = x(t.start), width = lengthOf(t) * pps;
      return { id: t.id, left, width, missing: !fileOf(m), cap: m.name.replace(/\.[^.]+$/, ''), label: txt`Musik: ${m.name}`, paint: (n) => fileOf(m) && paintWave(n, t, left, width) };
    }));
    drawRuler();
    setTime(ed.time);
  }

  // ---------------------------------------------------------------- scale and position

  function fitScale() {
    const t = total();
    pps = t ? Math.min(120, Math.max(0.05, (scroll.clientWidth - PAD - 40) / t)) : 40;
  }
  function zoom(k) {
    fitted = false;
    const at = ed.time;
    const px = x(at) - scroll.scrollLeft;
    const keep = px >= 0 && px <= scroll.clientWidth ? px : scroll.clientWidth / 2;
    pps = Math.min(600, Math.max(0.05, pps * k));
    render();
    scroll.scrollLeft = x(at) - keep;
    render();
  }
  function setTime(t, follow = false) {
    const ph = $('playhead');
    ph.style.transform = `translateX(${x(t) + (hold?.dx || 0)}px)`;
    ph.setAttribute('aria-valuenow', t.toFixed(1));
    ph.setAttribute('aria-valuetext', fmtTime(t));
    if (follow) {
      const px = x(t) - scroll.scrollLeft;
      if (px > scroll.clientWidth - 30 || px < 0) scroll.scrollLeft = x(t) - 40;
    }
  }

  // ---------------------------------------------------------------- pointer

  const timeAt = (e) => Math.max(0, (e.clientX - body.getBoundingClientRect().left - PAD) / pps);
  /** Follow one pointer until it lifts. */
  function drag(target, e, move, up) {
    target.setPointerCapture(e.pointerId);
    busy = true;
    const mv = (ev) => ev.pointerId === e.pointerId && move(ev);
    const end = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      target.removeEventListener('pointermove', mv);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      busy = false;
      up?.(ev.type === 'pointercancel');
    };
    target.addEventListener('pointermove', mv);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  /**
   * Drag the playhead, by its line or anywhere in the ruler. It keeps its distance to the pointer
   * (`off`, in pixels), the timeline goes on by itself at the border of the screen, and a movie that
   * is playing waits until the pointer lifts.
   */
  function scrub(target, e, off, tap) {
    const playing = ed.player.playing, startX = e.clientX;
    let at = startX, moved = false, frame = 0, last = performance.now();
    if (playing) ed.pause();
    const apply = () => ed.seek(timeAt({ clientX: at - off }));
    const EDGE = 36;
    const push = (now) => {
      frame = requestAnimationFrame(push);
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const box = scroll.getBoundingClientRect();
      const over = at < box.left + EDGE && at < startX ? at - box.left - EDGE : at > box.right - EDGE && at > startX ? at - box.right + EDGE : 0;
      if (!moved || !over) return;
      const was = scroll.scrollLeft;
      // The further out, the faster; not past the end of the movie.
      scroll.scrollLeft = Math.min(was + Math.max(-1400, Math.min(1400, over * 30)) * dt, Math.max(was, x(ed.player.total) - scroll.clientWidth + EDGE));
      if (scroll.scrollLeft !== was) apply();
    };
    frame = requestAnimationFrame(push);
    $('playhead').classList.add('held');
    drag(target, e, (ev) => {
      if (!moved && Math.abs(ev.clientX - startX) < 2) return;
      moved = true;
      at = ev.clientX;
      apply();
    }, (cancelled) => {
      cancelAnimationFrame(frame);
      $('playhead').classList.remove('held');
      if (playing) ed.player.play();
      if (!moved && !cancelled) tap?.();
    });
  }
  ruler.addEventListener('pointerdown', (e) => { if (e.button > 0) return; ed.seek(timeAt(e)); scrub(ruler, e, 0); });
  $('playhead').addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    document.activeElement?.blur?.();
    scrub($('playhead'), e, e.clientX - body.getBoundingClientRect().left - x(ed.time), () => {
      // Only a click: it is meant for the clip under the line.
      const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n.closest('.item'));
      if (under) ed.select(under.closest('.item').dataset.id);
    });
  });

  /** Snap a time to the playhead and the edges of the clips. */
  function snap(t, own) {
    const marks = [0, ed.time];
    for (const c of layout(ed.movie)) marks.push(c.start, c.end);
    for (const o of [...ed.movie.titles, ...ed.movie.music]) if (o.id !== own) marks.push(o.start, o.start + (o.dur ?? lengthOf(o)));
    const near = marks.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
    return Math.abs(near - t) * pps < 7 ? near : t;
  }

  /**
   * Drag the start or end of a clip. The edge stays under the pointer: when the start moves, the gap
   * to the clip before closes only on letting go. At the border of the screen it goes on by itself,
   * or the start of the first clip could not be pulled out again.
   */
  function dragEdge(node, e, clip, left) {
    const p = ed.movie, side = left ? 'in' : 'out', orig = clip[side], startX = e.clientX;
    const before = layout(p).find((x) => x.clip === clip);
    let at = startX, extra = 0, moved = false, frame = 0;
    const apply = () => {
      trim(p, clip, side, orig + (at - startX) / pps + extra);
      const now = layout(p)[before.i];
      if (left) hold = { i: before.i, dx: Math.max(before.end - now.end, -now.start) * pps };
      ed.changed();
      ed.seek(left ? now.start + now.tin : now.end - 0.03);
    };
    const STEP = 3, EDGE = 36;
    const push = () => {
      frame = requestAnimationFrame(push);
      const box = scroll.getBoundingClientRect();
      const dir = at < box.left + EDGE && at < startX - 6 ? -1 : at > box.right - EDGE && at > startX + 6 ? 1 : 0;
      if (!moved || !dir) return;
      const was = clip[side];
      extra += (dir * STEP) / pps;
      apply();
      // Nothing left in the file (or of the clip): stay there.
      if (clip[side] === was) extra -= (dir * STEP) / pps;
      else scroll.scrollLeft += dir * STEP;
    };
    frame = requestAnimationFrame(push);
    drag(node, e, (ev) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      at = ev.clientX;
      apply();
    }, (cancelled) => {
      cancelAnimationFrame(frame);
      hold = null;
      if (moved && !cancelled) ed.commit(left ? txt('Anfang geändert') : txt('Ende geändert')); else ed.cancel();
    });
  }

  function onDown(e) {
    if (e.button > 0) return;
    const node = e.target.closest('.item');
    if (!node) { if (e.pointerType !== 'touch') ed.select(null); return; }
    const id = node.dataset.id;
    const p = ed.movie;
    const was = ed.selected === id;
    // A first touch only selects (on lifting, so scrolling over clips selects nothing).
    if (e.pointerType === 'touch' && !was) {
      const sx = e.clientX;
      const up = (ev) => { off(); if (Math.abs(ev.clientX - sx) < 8) ed.select(id); };
      const off = () => { removeEventListener('pointerup', up); removeEventListener('pointercancel', off); };
      addEventListener('pointerup', up);
      addEventListener('pointercancel', off);
      return;
    }
    e.preventDefault();
    node.focus({ preventScroll: true });
    ed.select(id);
    const grip = e.target.closest('.grip');
    const startX = e.clientX;
    const clip = p.clips.find((c) => c.id === id);
    const title = p.titles.find((c) => c.id === id);
    const music = p.music.find((c) => c.id === id);
    const item = clip || title || music;
    const orig = structuredClone(item);
    let moved = false;
    ed.begin();
    fitted = false; // the scale stays put while dragging

    if (grip && clip) return dragEdge(node, e, clip, grip.classList.contains('l'));
    if (grip) {
      const left = grip.classList.contains('l');
      drag(node, e, (ev) => {
        const dt = (ev.clientX - startX) / pps;
        if (!moved && Math.abs(ev.clientX - startX) < 3) return;
        moved = true;
        if (title) {
          if (left) { const s = Math.min(Math.max(0, snap(orig.start + dt, id)), orig.start + orig.dur - 0.2); title.start = s; title.dur = orig.start + orig.dur - s; } else title.dur = Math.max(0.2, snap(orig.start + orig.dur + dt, id) - orig.start);
        } else {
          if (left) { const s = Math.max(0, snap(orig.start + dt, id)); trim(p, music, 'in', orig.in + s - orig.start); music.start = Math.max(0, orig.start + music.in - orig.in); } else trim(p, music, 'out', orig.in + snap(orig.start + lengthOf(orig) + dt, id) - orig.start);
        }
        ed.changed();
      }, (cancelled) => (moved && !cancelled ? ed.commit(txt('Länge geändert')) : ed.cancel()));
      return;
    }

    if (clip) {
      let to = null;
      drag(node, e, (ev) => {
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) < 5) return;
        moved = true;
        node.classList.add('dragging');
        node.style.translate = `${dx}px 0`;
        const t = timeAt(ev);
        const others = layout(p).filter((x) => x.clip.id !== id);
        to = others.filter((x) => (x.start + x.end) / 2 < t).length;
        const mark = $('insert');
        mark.hidden = false;
        mark.style.left = `${x(to < others.length ? others[to].start : others.at(-1)?.end ?? 0)}px`;
      }, (cancelled) => {
        node.classList.remove('dragging');
        node.style.translate = '';
        $('insert').hidden = true;
        if (!moved) { ed.cancel(); return; }
        const from = p.clips.indexOf(clip);
        if (cancelled || to === null || to === from) { ed.cancel(); return; }
        p.clips.splice(from, 1);
        p.clips.splice(to, 0, clip);
        ed.commit(txt('Clip verschoben'));
      });
      return;
    }
    const len = item.dur ?? lengthOf(item);
    drag(node, e, (ev) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      node.classList.add('dragging');
      const want = orig.start + dx / pps;
      const a = snap(want, id), b = snap(want + len, id) - len;
      item.start = Math.max(0, a !== want ? a : b);
      ed.changed();
    }, (cancelled) => { node.classList.remove('dragging'); if (moved && !cancelled) ed.commit(title ? txt('Titel verschoben') : txt('Musik verschoben')); else ed.cancel(); });
  }
  for (const id of ['lane-clips', 'lane-titles', 'lane-music']) {
    const l = $(id);
    l.addEventListener('pointerdown', onDown);
    l.addEventListener('dblclick', (e) => { if (!e.target.closest('.item')) ed.seek(timeAt(e)); });
    l.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('item')) { e.preventDefault(); ed.select(e.target.dataset.id); } });
    // A click beside the clips moves the playhead there.
    l.addEventListener('click', (e) => { if (e.target === l) ed.seek(timeAt(e)); });
  }
  scroll.addEventListener('scroll', later, { passive: true });
  scroll.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.01)); }
  }, { passive: false });
  $('playhead').addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -0.1, ArrowRight: 0.1, PageUp: -5, PageDown: 5 }[e.key];
    if (d) { e.preventDefault(); e.stopPropagation(); ed.seek(ed.time + d * (e.shiftKey ? 10 : 1)); }
  });
  $('zoom-in').addEventListener('click', () => zoom(1.6));
  $('zoom-out').addEventListener('click', () => zoom(1 / 1.6));
  $('zoom-fit').addEventListener('click', () => fit());
  addEventListener('resize', later);
  function fit() { fitted = true; scroll.scrollLeft = 0; render(); }

  return { render, later, setTime, zoom, fit, get dragging() { return busy; }, MIN_CLIP };
}
