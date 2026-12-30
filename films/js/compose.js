/**
 * Draws one moment of the movie: clips with their turn and fit, transitions, titles. The preview
 * and the export both use it, so what you see is what you get.
 */
import { at, clipFade, titleAlpha, titlesAt } from './timeline.js';
import { createMorph } from './morph.js';

/** One picture: { img, w, h, rot } with w and h as stored, rot = clockwise turn still to be made. */
function drawPicture(g, W, H, pic, clip) {
  if (!pic) return;
  const rot = ((pic.rot || 0) + clip.rot) % 360;
  const side = rot % 180 !== 0;
  const w = side ? pic.h : pic.w, h = side ? pic.w : pic.h;
  if (!w || !h) return;
  const k = clip.fit === 'cover' ? Math.max(W / w, H / h) : Math.min(W / w, H / h);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((rot * Math.PI) / 180);
  g.drawImage(pic.img, (-pic.w * k) / 2, (-pic.h * k) / 2, pic.w * k, pic.h * k);
  g.restore();
}

/** Break lines that are wider than `max`. */
function wrap(g, text, max) {
  const out = [];
  for (const line of text.split('\n')) {
    let cur = '';
    for (const word of line.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && g.measureText(next).width > max) { out.push(cur); cur = word; } else cur = next;
    }
    out.push(cur);
  }
  return out;
}

export function drawTitle(g, W, H, title, alpha = 1) {
  if (alpha <= 0) return;
  g.save();
  g.globalAlpha = alpha;
  if (title.bg === 'black') { g.fillStyle = '#000000'; g.fillRect(0, 0, W, H); }
  const size = (Math.min(W, H) * title.size) / 100;
  g.font = `700 ${size}px ${title.font}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const lines = wrap(g, title.text, W * 0.88);
  const lh = size * 1.22;
  const tall = lines.length * lh;
  const edge = Math.min(W, H) * 0.07;
  const top = title.pos === 'top' ? edge : title.pos === 'center' ? (H - tall) / 2 : H - edge - tall;
  lines.forEach((line, i) => {
    const y = top + lh * (i + 0.5);
    if (title.bg === 'box' && line) {
      const w = g.measureText(line).width + size * 0.7;
      g.fillStyle = 'rgb(0 0 0 / 62%)';
      g.fillRect((W - w) / 2, y - lh / 2, w, lh);
    } else if (title.bg === 'none') { g.shadowColor = 'rgb(0 0 0 / 65%)'; g.shadowBlur = size * 0.14; g.shadowOffsetY = size * 0.03; }
    g.fillStyle = title.color;
    g.fillText(line, W / 2, y);
    g.shadowColor = 'transparent';
  });
  g.restore();
}

/** Draw time t on a W × H canvas context. pic(entry) gives the picture of a placed clip (or null). */
export function drawMoment(g, W, H, p, lay, t, pic) {
  g.globalAlpha = 1;
  g.fillStyle = p.bg;
  g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = 'high';
  const now = at(lay, t);
  if (now) {
    const { a, b, mix, type } = now;
    const one = (e) => drawPicture(g, W, H, pic(e), e.clip);
    const darken = (alpha) => {
      if (alpha <= 0) return;
      g.globalAlpha = alpha;
      g.fillStyle = '#000000';
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
    };
    /** A picture of its own with the background, so bars don't let the other one shine through. */
    const alone = (e, i) => {
      const c = scratch(W, H, i);
      const cg = c.getContext('2d');
      cg.fillStyle = p.bg;
      cg.fillRect(0, 0, W, H);
      cg.imageSmoothingQuality = 'high';
      drawPicture(cg, W, H, pic(e), e.clip);
      return c;
    };
    if (!b) { one(a); darken(1 - clipFade(a, t)); }
    else if (type === 'black') {
      one(mix < 0.5 ? a : b);
      darken(1 - Math.abs(mix - 0.5) * 2);
    } else if (type === 'slide' || type === 'wipe') {
      const x = W * (1 - mix);
      g.save();
      if (type === 'slide') g.translate(-W * mix, 0);
      one(a);
      g.restore();
      g.save();
      g.beginPath();
      g.rect(x, 0, W - x + 1, H);
      g.clip();
      if (type === 'slide') g.translate(x, 0);
      g.fillStyle = p.bg;
      g.fillRect(0, 0, W, H);
      one(b);
      g.restore();
    } else {
      // Morphing needs both pictures and WebGL; without them it is a cross-fade.
      const bent = type === 'morph' && pic(a) && pic(b) ? (morph ||= createMorph())(alone(a, 0), alone(b, 1), W, H, mix) : null;
      if (bent) g.drawImage(bent, 0, 0, W, H);
      else {
        one(a);
        const c = alone(b, 1);
        g.globalAlpha = mix;
        g.drawImage(c, 0, 0);
        g.globalAlpha = 1;
      }
    }
  }
  for (const x of titlesAt(p, t)) drawTitle(g, W, H, x, titleAlpha(x, t));
}

let morph = null;
const spare = [];
function scratch(w, h, i) {
  const c = (spare[i] ||= globalThis.OffscreenCanvas ? new OffscreenCanvas(w, h) : document.createElement('canvas'));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return c;
}
