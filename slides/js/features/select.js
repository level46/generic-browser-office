/**
 * Several elements at once: a frame dragged over empty slide selects everything it touches,
 * Shift adds; the selection can be aligned, spread evenly and grouped (⌘G / ⌘⇧G).
 */
import { H, uid } from '../deck.js';
import { bounds } from '../editor.js';

export const select = {
  /** Drag over empty slide: a frame; what it touches gets selected. */
  dragFrame(e) {
    const start = this.toSlide(e);
    const keep = e.shiftKey ? new Set([this.selected, ...this.multi].filter(Boolean)) : new Set();
    let frame = null;
    const move = (ev) => {
      const p = this.toSlide(ev);
      const x = Math.min(start.x, p.x);
      const y = Math.min(start.y, p.y);
      const w = Math.abs(p.x - start.x);
      const h = Math.abs(p.y - start.y);
      if (!frame && Math.hypot(w, h) * this.scale < 4) return;
      if (!frame) {
        frame = document.createElement('div');
        frame.className = 'marquee';
        frame.style.setProperty('--k', 1 / this.scale);
        this.overlay.append(frame);
      }
      Object.assign(frame.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
      const hit = this.slide.els.filter((el) => el.x < x + w && el.x + el.w > x && el.y < y + h && el.y + Math.max(el.h, 1) > y);
      const ids = new Set(keep);
      for (const el of hit) for (const id of this.groupOf(el.id)) ids.add(id);
      const list = [...ids];
      this.selected = list[0] ?? null;
      this.multi = new Set(list.slice(1));
      this.drawSelection();
      this.overlay.append(frame);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      frame?.remove();
      this.onState();
      this.stage.focus({ preventScroll: true });
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  },

  /** Align the selection: left, center, right, top, middle, bottom (to each other; one element: to the slide). */
  align(how) {
    const sel = this.selection();
    if (!sel.length) return;
    const bb = sel.length > 1 ? bounds(sel) : { x: 0, y: 0, w: this.W, h: H };
    this.mutate(() => {
      for (const el of sel) {
        if (how === 'left') el.x = bb.x;
        else if (how === 'center') el.x = Math.round(bb.x + (bb.w - el.w) / 2);
        else if (how === 'right') el.x = bb.x + bb.w - el.w;
        else if (how === 'top') el.y = bb.y;
        else if (how === 'middle') el.y = Math.round(bb.y + (bb.h - el.h) / 2);
        else if (how === 'bottom') el.y = bb.y + bb.h - el.h;
      }
    });
    this.drawSelection();
  },

  /** Spread three or more elements evenly (equal gaps), across or down. */
  distribute(axis) {
    const sel = this.selection();
    if (sel.length < 3) return;
    const pos = axis === 'x' ? 'x' : 'y';
    const size = axis === 'x' ? 'w' : 'h';
    const sorted = [...sel].sort((a, b) => a[pos] - b[pos]);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const total = sorted.reduce((n, e) => n + e[size], 0);
    const gap = (last[pos] + last[size] - first[pos] - total) / (sorted.length - 1);
    this.mutate(() => {
      let at = first[pos];
      for (const e of sorted) {
        e[pos] = Math.round(at);
        at += e[size] + gap;
      }
    });
    this.drawSelection();
  },

  group() {
    const sel = this.selection();
    if (sel.length < 2) return;
    const g = uid();
    this.mutate(() => {
      for (const el of sel) el.group = g;
    });
    this.drawSelection();
  },

  ungroup() {
    const sel = this.selection();
    if (!sel.some((e) => e.group)) return;
    this.mutate(() => {
      for (const el of sel) delete el.group;
    });
    this.drawSelection();
  },
};
