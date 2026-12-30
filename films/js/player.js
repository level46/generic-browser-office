/**
 * The preview: plays the movie on a canvas with two <video> elements taking turns (one shows the
 * current clip, the other waits on the next one or takes part in the transition) and an <audio>
 * element per piece of music. The export does not use this; it decodes every picture itself.
 */
import { at, clipGain, duration, layout, mediaOf, musicGain } from './timeline.js';
import { drawMoment } from './compose.js';
import { fileOf, onFirstPicture } from './media.js';

export class Player {
  /** hooks: { time(t), state(playing) } */
  constructor(canvas, hooks) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    this.hooks = hooks;
    this.p = null;
    this.lay = [];
    this.total = 0;
    this.t = 0;
    this.playing = false;
    this.slots = [0, 1].map(() => {
      const el = document.createElement('video');
      el.playsInline = true;
      el.preload = 'auto';
      const s = { el, entry: null, key: null, gain: null, want: null };
      el.addEventListener('seeked', () => {
        // Show this picture even when the next jump is already waiting, so a drag shows what it passes.
        if (el.readyState >= 2) { s.fresh = true; this.draw(); }
        if (s.want !== null) this.go(s);
      });
      el.addEventListener('error', () => { s.fresh = true; this.draw(); });
      return s;
    });
    this.music = new Map(); // item id → { el, key, gain }
    this.loop = this.loop.bind(this);
  }

  /** The movie changed (or another one was opened). */
  setMovie(p) {
    this.p = p;
    this.refresh();
  }
  refresh() {
    const p = this.p;
    if (!p) return;
    this.lay = layout(p);
    this.total = duration(p);
    for (const [id, m] of this.music) if (!p.music.some((x) => x.id === id)) { m.el.pause(); m.el.removeAttribute('src'); this.music.delete(id); }
    // The entries are new objects each time: find the ones the players were on.
    for (const s of this.slots) if (s.entry) s.entry = this.lay.find((e) => e.clip.id === s.entry.clip.id) || null;
    this.seek(Math.min(this.t, this.total));
  }
  /** Fit the canvas to the room it has. */
  resize() {
    const p = this.p;
    const box = this.canvas.parentElement.getBoundingClientRect();
    if (!p || !box.width || !box.height) return;
    const k = Math.min(box.width / p.w, box.height / p.h);
    const w = Math.max(1, Math.floor(p.w * k)), h = Math.max(1, Math.floor(p.h * k));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    const d = Math.min(2, devicePixelRatio || 1);
    const cw = Math.min(p.w, Math.round(w * d)), chh = Math.min(p.h, Math.round(h * d));
    if (this.canvas.width !== cw || this.canvas.height !== chh) { this.canvas.width = cw; this.canvas.height = chh; }
    this.draw();
  }

  // ---------------------------------------------------------------- the video elements

  /** Neighbouring clips use different players, so both can show at once. */
  slotFor(e) { return this.slots[e.i % 2]; }
  source(t, e) { return Math.min(Math.max(e.clip.in + (t - e.start), 0), Math.max(0, e.clip.out - 0.02)); }
  /** Put clip e on its player; false when it is no video or its file is missing. */
  load(e) {
    const m = mediaOf(this.p, e.clip);
    const f = m && fileOf(m);
    if (!f || f.kind !== 'video') return null;
    const s = this.slotFor(e);
    if (s.key !== m.key || s.el.src !== f.url) {
      s.key = m.key;
      s.fresh = false;
      s.want = null;
      s.ready = false;
      s.stop?.();
      s.el.src = f.url;
      s.stop = onFirstPicture(s.el, () => { s.ready = true; this.go(s); });
      s.el.load();
    }
    s.entry = e;
    return s;
  }
  go(s) {
    const w = s.want ?? s.el.currentTime;
    s.want = null;
    s.el.currentTime = w;
  }
  seekSlot(s, time) {
    if (s.ready && Math.abs(s.el.currentTime - time) < 0.004 && s.el.readyState >= 2 && !s.el.seeking) { s.fresh = true; return; }
    // One jump at a time: while dragging the playhead only the last place counts.
    if (s.el.seeking || !s.ready) { s.want = time; return; }
    s.el.currentTime = time;
  }
  active() {
    const now = at(this.lay, Math.min(this.t, this.total - 1e-6));
    return now ? [now.a, now.b].filter(Boolean) : [];
  }

  seek(t) {
    this.t = Math.min(Math.max(0, t), this.total);
    this.last = performance.now();
    for (const e of this.active()) { const s = this.load(e); if (s) this.seekSlot(s, this.source(this.t, e)); }
    if (this.playing) this.sync(true); else this.draw();
    this.hooks.time?.(this.t);
  }

  draw() {
    if (!this.p) return;
    // While a video is still loading or jumping, the last picture stays (it would be black otherwise).
    if (this.active().some((e) => {
      const s = this.slotFor(e);
      if (fileOf(mediaOf(this.p, e.clip) || {})?.kind !== 'video' || s.entry?.clip.id !== e.clip.id) return false;
      return !s.fresh || (s.el.readyState < 2 && !s.el.error);
    })) return;
    const t = Math.min(this.t, Math.max(0, this.total - 1e-6));
    drawMoment(this.g, this.canvas.width, this.canvas.height, this.p, this.lay, t, (e) => {
      const m = mediaOf(this.p, e.clip);
      const f = m && fileOf(m);
      if (!f) return null;
      if (f.kind === 'image') return { img: f.bitmap, w: f.w, h: f.h, rot: 0 };
      const s = this.slotFor(e);
      if (s.entry?.clip.id !== e.clip.id || s.el.readyState < 2) return null;
      return { img: s.el, w: s.el.videoWidth, h: s.el.videoHeight, rot: 0 };
    });
  }

  // ---------------------------------------------------------------- playing

  /** Sound goes through Web Audio: only so can it be louder than the file, or quieter on iPhones. */
  wire(target) {
    if (!this.ctx) this.ctx = new AudioContext();
    if (target.gain) return;
    const node = this.ctx.createMediaElementSource(target.el);
    target.gain = this.ctx.createGain();
    node.connect(target.gain).connect(this.ctx.destination);
  }
  musicFor(x) {
    const f = fileOf(mediaOf(this.p, x) || {});
    if (!f) return null;
    let m = this.music.get(x.id);
    if (!m) { m = { el: new Audio(), gain: null, url: null }; m.el.preload = 'auto'; this.music.set(x.id, m); }
    if (m.url !== f.url) { m.url = f.url; m.el.src = f.url; }
    return m;
  }
  play() {
    if (this.playing || !this.total) return;
    if (this.t >= this.total - 0.05) this.seek(0);
    // All players start inside the click, also one without a clip yet: phones only let sound begin
    // there. sync() below stops those that are not needed at once.
    for (const s of this.slots) { this.wire(s); s.el.play().catch(() => {}); }
    for (const x of this.p.music) { const m = this.musicFor(x); if (m) { this.wire(m); m.gain.gain.value = 0; m.el.play().catch(() => {}); } }
    this.ctx.resume();
    this.playing = true;
    this.last = performance.now();
    this.sync(true);
    this.hooks.state?.(true);
    requestAnimationFrame(this.loop);
  }
  pause() {
    if (!this.playing) return;
    this.playing = false;
    for (const s of this.slots) s.el.pause();
    for (const m of this.music.values()) m.el.pause();
    this.hooks.state?.(false);
    this.seek(this.t);
  }
  toggle() { if (this.playing) this.pause(); else this.play(); }

  /** Bring every player to where the movie is: running, waiting or silent. */
  sync(jump = false) {
    const on = this.active();
    const t = this.t;
    for (const e of on) {
      const s = this.load(e);
      if (!s) continue;
      const want = this.source(t, e);
      // The first one leads (see loop); a second one is only corrected when it drifts visibly.
      const off = Math.abs(s.el.currentTime - want);
      if ((jump && off > 0.05) || off > 0.25) this.seekSlot(s, want);
      if (s.el.paused && want < e.clip.out - 0.03) s.el.play().catch(() => {});
      if (s.gain) s.gain.gain.value = clipGain(e, t);
    }
    // The other player gets the next clip ready.
    const last = on.at(-1);
    for (const s of this.slots) if (!on.some((e) => this.slotFor(e) === s && s.entry?.clip.id === e.clip.id)) { s.el.pause(); if (s.gain) s.gain.gain.value = 0; }
    const next = last && this.lay[last.i + 1];
    if (next && on.length === 1) {
      const s = this.slotFor(next);
      if (s.entry?.clip.id !== next.clip.id) { const x = this.load(next); if (x) this.seekSlot(x, next.clip.in); }
    }
    for (const x of this.p.music) {
      const m = this.musicFor(x);
      if (!m) continue;
      const g = musicGain(x, t, this.total);
      const inside = t >= x.start && t < Math.min(x.start + x.out - x.in, this.total);
      if (m.gain) m.gain.gain.value = g;
      if (!inside) { if (!m.el.paused) m.el.pause(); continue; }
      const want = x.in + t - x.start;
      if (Math.abs(m.el.currentTime - want) > (jump ? 0.05 : 0.2)) m.el.currentTime = want;
      if (m.el.paused) m.el.play().catch(() => {});
    }
  }

  loop(now) {
    if (!this.playing) return;
    const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const [e] = this.active();
    const s = e && this.slotFor(e);
    const m = e && mediaOf(this.p, e.clip);
    if (s && m?.kind === 'video' && fileOf(m) && s.entry?.clip.id === e.clip.id) {
      // The picture leads: when the video has to wait for data, the movie waits too.
      if (!s.el.seeking && s.el.readyState >= 3 && !s.el.paused) {
        const lead = e.start + (s.el.currentTime - e.clip.in);
        this.t = s.el.ended ? this.t + dt : Math.max(this.t, Math.min(lead, this.t + 0.5));
      } else if (s.el.ended || s.el.currentTime >= e.clip.out - 0.03) this.t += dt;
    } else this.t += dt;
    if (this.t >= this.total) {
      this.t = this.total;
      this.pause();
      return;
    }
    this.sync();
    this.draw();
    this.hooks.time?.(this.t);
    requestAnimationFrame(this.loop);
  }

  /** Let go of the files (when the editor is left). */
  release() {
    this.pause();
    for (const s of this.slots) { s.stop?.(); s.el.removeAttribute('src'); s.el.load(); s.key = null; s.entry = null; }
    for (const m of this.music.values()) { m.el.removeAttribute('src'); m.el.load(); }
    this.music.clear();
    this.p = null;
  }
}
