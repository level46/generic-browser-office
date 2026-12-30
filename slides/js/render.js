/**
 * Draws a slide as HTML at its own size (W × 900 slide units); callers scale it with CSS.
 * The same drawing is used by the editor, the thumbnails, the presentation, the presenter
 * view and printing, so they always look alike.
 */
import { LOCALE, PCT } from '../../shared/lang.js';
import { sanitize } from '../../texts/js/sanitize.js';
import { GEOMS, H, ROLES, chartColors, colorOf, isLine, themeOf, widthOf } from './deck.js';
import { FONTS } from '../../tables/js/fonts.js';

const cleanCache = new Map();
/** Element HTML through the allowlist (cached: the same text is drawn many times). */
export function clean(html) {
  if (!html) return '';
  let out = cleanCache.get(html);
  if (out === undefined) {
    out = sanitize(html);
    if (cleanCache.size > 2000) cleanCache.clear();
    cleanCache.set(html, out);
  }
  return out;
}

export const fontStack = (name) => (name ? FONTS[name] ?? `"${name.replace(/["\\]/g, '')}", sans-serif` : null);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const SAFE_SRC = /^\.\.\/files\/(img|media)\/[0-9a-f-]{36}$/;
const safeSrc = (src) => (SAFE_SRC.test(src || '') || /^(blob:|data:image\/)/.test(src || '') ? src : '');

/** The design with the deck's own fonts (Folienmaster) applied. */
export function deckTheme(deck) {
  const theme = themeOf(deck);
  const m = deck.master;
  if (!m?.font && !m?.titleFont) return theme;
  return {
    ...theme,
    font: fontStack(m.font) ?? theme.font,
    titleFont: fontStack(m.titleFont) ?? (m.font ? fontStack(m.font) : theme.titleFont),
    pptFont: m.font ?? theme.pptFont,
    pptTitleFont: m.titleFont ?? m.font ?? theme.pptTitleFont,
  };
}

/** The text style an element ends up with (its own settings over its role's and the design's). */
export function textStyle(el, theme) {
  const role = ROLES[el.role] ?? ROLES.body;
  return {
    size: el.size ?? role.size,
    font: fontStack(el.font) ?? (el.role === 'title' || el.role === 'subtitle' ? theme.titleFont : theme.font),
    color: colorOf(el.color, theme) ?? (el.role === 'title' ? theme.title : theme.text),
    bold: el.role === 'title' && el.bold !== false,
    upper: el.role === 'title' && theme.upper,
    align: el.align ?? 'left',
    valign: el.valign ?? (el.type === 'shape' ? 'middle' : 'top'),
  };
}

const SHADOW = 'drop-shadow(0 6px 14px rgb(0 0 0 / 35%))';

/** One element as a positioned div. opts.live: videos and sounds can be played (the show). */
export function renderElement(el, theme, opts = {}) {
  const d = document.createElement('div');
  d.className = `el el-${el.type}`;
  d.dataset.id = el.id;
  d.style.cssText = `left:${el.x}px;top:${el.y}px;width:${Math.max(el.w, 1)}px;height:${Math.max(el.h, 1)}px;`;
  const tf = [];
  if (el.rot) tf.push(`rotate(${el.rot}deg)`);
  if (el.type === 'image' && el.flipH) tf.push('scaleX(-1)');
  if (tf.length) d.style.transform = tf.join(' ');
  if (el.opacity !== undefined && el.opacity < 1) d.style.opacity = String(el.opacity);
  if (el.shadow) d.style.filter = SHADOW;

  if (el.type === 'image') return renderImage(d, el, theme);
  if (el.type === 'table') return renderTable(d, el, theme);
  if (el.type === 'chart') {
    d.innerHTML = chartSvg(el, theme);
    return d;
  }
  if (el.type === 'media') return renderMedia(d, el, theme, opts);

  if (el.type === 'shape') {
    const fill = colorOf(el.fill ?? 'accent', theme);
    const stroke = colorOf(el.stroke ?? 'none', theme);
    const sw = el.strokeW ?? 4;
    const ns = 'http://www.w3.org/2000/svg';
    if (isLine(el)) {
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'geom');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.style.overflow = 'visible';
      const [x1, x2] = el.flipH ? [el.w, 0] : [0, el.w];
      const [y1, y2] = el.flipV ? [el.h, 0] : [0, el.h];
      const line = document.createElementNS(ns, 'line');
      for (const [k, v] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(k, v);
      line.setAttribute('stroke', stroke ?? fill ?? theme.text);
      line.setAttribute('stroke-width', sw || 4);
      line.setAttribute('stroke-linecap', 'round');
      svg.append(line);
      if (el.geom === 'arrow') {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const len = Math.max(16, (sw || 4) * 4);
        const pts = [
          [x2, y2],
          [x2 - len * Math.cos(ang - 0.45), y2 - len * Math.sin(ang - 0.45)],
          [x2 - len * Math.cos(ang + 0.45), y2 - len * Math.sin(ang + 0.45)],
        ];
        const head = document.createElementNS(ns, 'polygon');
        head.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
        head.setAttribute('fill', stroke ?? fill ?? theme.text);
        svg.append(head);
      }
      d.append(svg);
      return d;
    }
    const path = GEOMS[el.geom]?.path;
    if (path) {
      // Outline shapes: a path in a 100 × 100 box, stretched to the element.
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'geom');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.style.overflow = 'visible';
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', path);
      p.setAttribute('fill', fill ?? 'none');
      if (stroke && sw) {
        p.setAttribute('stroke', stroke);
        p.setAttribute('stroke-width', sw);
        p.setAttribute('vector-effect', 'non-scaling-stroke');
        p.setAttribute('stroke-linejoin', 'round');
      }
      svg.append(p);
      d.append(svg);
    } else {
      const box = document.createElement('div');
      box.className = 'geom';
      box.style.background = fill ?? 'transparent';
      box.style.border = stroke && sw ? `${sw}px solid ${stroke}` : 'none';
      const r = el.radius ?? (el.geom === 'roundRect' ? Math.min(el.w, el.h) * 0.16 : 0);
      box.style.borderRadius = el.geom === 'ellipse' ? '50%' : `${r}px`;
      d.append(box);
    }
  }

  const st = textStyle(el, theme);
  const txt = document.createElement('div');
  txt.className = `txt va-${st.valign}`;
  txt.style.cssText = `font-size:${st.size}px;font-family:${st.font};color:${st.color};text-align:${st.align};${st.bold ? 'font-weight:700;' : ''}${st.upper ? 'text-transform:uppercase;' : ''}`;
  if (el.type === 'shape' && ['triangle', 'star5', 'heart', 'pentagon'].includes(el.geom)) txt.style.padding = '18% 14% 6%';
  if (el.geom === 'bubble') txt.style.padding = '0 8% 24%';
  const inner = document.createElement('div');
  inner.className = 'inner';
  inner.innerHTML = clean(el.html || '');
  txt.append(inner);
  d.append(txt);
  return d;
}

/** Pictures: crop, rounded corners or a circle, a frame. */
function renderImage(d, el, theme) {
  const frame = document.createElement('div');
  frame.className = 'pic';
  const r = el.radius === 'circle' ? '50%' : el.radius ? `${el.radius}px` : '';
  if (r) frame.style.borderRadius = r;
  const img = document.createElement('img');
  const src = safeSrc(el.src);
  if (src) img.src = src;
  img.alt = '';
  img.draggable = false;
  const c = el.crop;
  if (c && (c.l || c.t || c.r || c.b)) {
    // The visible part fills the box; the rest of the picture is cut off.
    const fw = 1 - c.l - c.r;
    const fh = 1 - c.t - c.b;
    img.style.cssText = `position:absolute;width:${(100 / fw).toFixed(3)}%;height:${(100 / fh).toFixed(3)}%;left:${(-(c.l / fw) * 100).toFixed(3)}%;top:${(-(c.t / fh) * 100).toFixed(3)}%;`;
  }
  frame.append(img);
  if (el.border?.w) {
    // The frame lies over the picture.
    const b = document.createElement('div');
    b.className = 'pic-border';
    b.style.cssText = `border-radius:${r || 0};box-shadow:inset 0 0 0 ${el.border.w}px ${colorOf(el.border.color, theme) ?? '#fff'}`;
    frame.append(b);
  }
  d.append(frame);
  return d;
}

/** Tables: a header row in the accent colour, stripes or plain lines. */
function renderTable(d, el, theme) {
  const t = document.createElement('table');
  t.className = `tbl tbl-${el.tstyle ?? 'accent'}${el.header ? ' has-head' : ''}`;
  t.style.cssText = `font-size:${el.size ?? 30}px;font-family:${fontStack(el.font) ?? theme.font};color:${colorOf(el.color, theme) ?? theme.text};--acc:${theme.accent};--line:${theme.dark ? 'rgb(255 255 255 / 28%)' : 'rgb(0 0 0 / 22%)'};--stripe:${theme.dark ? 'rgb(255 255 255 / 7%)' : 'rgb(0 0 0 / 5%)'};--head-text:${theme.dark ? '#000' : '#fff'}`;
  const cg = document.createElement('colgroup');
  for (const w of el.cols ?? []) {
    const c = document.createElement('col');
    c.style.width = `${(w * 100).toFixed(3)}%`;
    cg.append(c);
  }
  t.append(cg);
  const body = document.createElement('tbody');
  el.rows.forEach((row, r) => {
    const tr = document.createElement('tr');
    row.forEach((cell, c) => {
      const td = document.createElement(r === 0 && el.header ? 'th' : 'td');
      td.dataset.r = r;
      td.dataset.c = c;
      const inner = document.createElement('div');
      inner.className = 'inner';
      inner.innerHTML = clean(cell.html || '');
      td.append(inner);
      tr.append(td);
    });
    body.append(tr);
  });
  t.append(body);
  d.append(t);
  return d;
}

/** Videos and sounds: a still (and a play mark) while editing, the player in the show. */
function renderMedia(d, el, theme, opts) {
  const src = safeSrc(el.src);
  if (el.media === 'audio') {
    d.classList.add('el-audio');
    if (opts.live && src) {
      const a = document.createElement('audio');
      a.src = src;
      a.controls = true;
      a.preload = 'metadata';
      if (el.loop) a.loop = true;
      a.dataset.autoplay = el.autoplay ? '1' : '';
      d.append(a);
    } else d.innerHTML = `<svg viewBox="0 0 24 24" class="media-icon" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="${theme.accent}"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="${theme.accent}" stroke-width="2" stroke-linecap="round"/></svg>`;
    return d;
  }
  const v = document.createElement('video');
  if (src) v.src = `${src}#t=0.1`;
  v.preload = 'metadata';
  v.playsInline = true;
  v.muted = !opts.live;
  if (opts.live) {
    v.controls = true;
    if (el.loop) v.loop = true;
    v.dataset.autoplay = el.autoplay ? '1' : '';
  } else {
    v.tabIndex = -1;
    const play = document.createElement('div');
    play.className = 'media-play';
    d.append(v, play);
    return d;
  }
  d.append(v);
  return d;
}

// ---------------------------------------------------------------- charts

/** Round numbers for an axis from 0 (or below) to max. */
export function niceTicks(min, max, count = 5) {
  if (max === min) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v * 1e9) / 1e9);
  return out;
}

const fmtNum = (v) => v.toLocaleString(LOCALE, { maximumFractionDigits: 2 });

/** A chart as SVG in the element's own size (slide units). */
export function chartSvg(el, theme) {
  const { kind, labels, series, legend } = el.chart;
  const W = Math.max(40, el.w);
  const Hh = Math.max(40, el.h);
  const colors = chartColors(theme);
  const fs = Math.max(14, Math.min(28, Math.round(Math.min(W, Hh) / 18)));
  const font = `font-family="${esc(theme.font.replace(/"/g, "'"))}" font-size="${fs}" fill="${theme.text}"`;
  const muted = theme.dark ? 'rgb(255 255 255 / 25%)' : 'rgb(0 0 0 / 14%)';
  let out = `<svg class="pchart" width="${W}" height="${Hh}" viewBox="0 0 ${W} ${Hh}" xmlns="http://www.w3.org/2000/svg">`;
  const pie = kind === 'pie' || kind === 'doughnut';
  const legendItems = pie ? labels.map((l, i) => [l, colors[i % colors.length]]) : series.map((s, i) => [s.name, colors[i % colors.length]]);
  const showLegend = legend && (pie || series.length > 1);
  const legendH = showLegend ? fs * 2 : 0;
  // Legend: one row under the chart.
  if (showLegend) {
    let x = 0;
    const items = legendItems.map(([name, c]) => {
      const w = fs * 1.4 + name.length * fs * 0.55 + fs;
      const part = `<rect x="${x}" y="${Hh - fs * 1.3}" width="${fs * 0.9}" height="${fs * 0.9}" rx="${fs * 0.2}" fill="${c}"/><text x="${x + fs * 1.3}" y="${Hh - fs * 0.5}" ${font}>${esc(name)}</text>`;
      x += w;
      return part;
    });
    out += `<g transform="translate(${Math.max(0, (W - x) / 2)},0)">${items.join('')}</g>`;
  }
  const ph = Hh - legendH;
  if (pie) {
    const vals = labels.map((_, i) => Math.max(0, series[0]?.values[i] ?? 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const r = Math.min(W, ph) / 2 - 4;
    const cx = W / 2;
    const cy = ph / 2;
    let a0 = -Math.PI / 2;
    vals.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
      const [x0, y0] = p(a0);
      const [x1, y1] = p(a1 - (v === total ? 0.0001 : 0));
      if (v > 0) out += `<path d="M${cx} ${cy}L${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}Z" fill="${colors[i % colors.length]}" stroke="${theme.bg}" stroke-width="3"/>`;
      // Share in the slice when it is big enough.
      if (v / total > 0.06) {
        const mid = (a0 + a1) / 2;
        const lr = kind === 'doughnut' ? r * 0.78 : r * 0.62;
        out += `<text x="${(cx + lr * Math.cos(mid)).toFixed(1)}" y="${(cy + lr * Math.sin(mid) + fs * 0.35).toFixed(1)}" text-anchor="middle" font-family="${esc(theme.font.replace(/"/g, "'"))}" font-size="${fs}" font-weight="700" fill="#fff">${Math.round((v / total) * 100)}${PCT}</text>`;
      }
      a0 = a1;
    });
    if (kind === 'doughnut') out += `<circle cx="${cx}" cy="${cy}" r="${r * 0.55}" fill="${theme.bg}"/>`;
    return out + '</svg>';
  }
  const all = series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all, 1));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const labelW = Math.max(...ticks.map((t) => fmtNum(t).length)) * fs * 0.6 + fs * 0.6;
  const horizontal = kind === 'bar';
  const catLabelW = horizontal ? Math.min(W * 0.3, Math.max(...labels.map((l) => l.length), 1) * fs * 0.55 + fs * 0.6) : 0;
  const left = horizontal ? catLabelW : labelW;
  const bottom = horizontal ? fs * 1.8 : fs * 1.9;
  const top = fs * 0.6;
  const pw = W - left - fs * 0.5;
  const plotH = ph - top - bottom;
  const n = Math.max(1, labels.length);
  if (horizontal) {
    const x = (v) => left + ((v - lo) / (hi - lo)) * pw;
    for (const t of ticks) out += `<line x1="${x(t)}" x2="${x(t)}" y1="${top}" y2="${top + plotH}" stroke="${muted}" stroke-width="1.5"/><text x="${x(t)}" y="${top + plotH + fs * 1.3}" text-anchor="middle" ${font}>${fmtNum(t)}</text>`;
    const band = plotH / n;
    const bh = (band * 0.7) / series.length;
    labels.forEach((l, i) => {
      out += `<text x="${left - fs * 0.4}" y="${top + band * (i + 0.5) + fs * 0.35}" text-anchor="end" ${font}>${esc(l)}</text>`;
      series.forEach((s, k) => {
        const v = s.values[i] ?? 0;
        const y = top + band * i + band * 0.15 + k * bh;
        out += `<rect x="${Math.min(x(0), x(v))}" y="${y}" width="${Math.abs(x(v) - x(0))}" height="${Math.max(1, bh - 2)}" rx="3" fill="${colors[k % colors.length]}"><title>${esc(`${s.name}, ${l}: ${fmtNum(v)}`)}</title></rect>`;
      });
    });
    return out + '</svg>';
  }
  const y = (v) => top + plotH - ((v - lo) / (hi - lo)) * plotH;
  for (const t of ticks) out += `<line x1="${left}" x2="${left + pw}" y1="${y(t)}" y2="${y(t)}" stroke="${muted}" stroke-width="1.5"/><text x="${left - fs * 0.4}" y="${y(t) + fs * 0.35}" text-anchor="end" ${font}>${fmtNum(t)}</text>`;
  const band = pw / n;
  labels.forEach((l, i) => {
    out += `<text x="${left + band * (i + 0.5)}" y="${top + plotH + fs * 1.4}" text-anchor="middle" ${font}>${esc(l)}</text>`;
  });
  if (kind === 'line') {
    series.forEach((s, k) => {
      const pts = labels.map((_, i) => [left + band * (i + 0.5), y(s.values[i] ?? 0)]);
      out += `<polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="${colors[k % colors.length]}" stroke-width="${Math.max(3, fs / 5)}" stroke-linejoin="round" stroke-linecap="round"/>`;
      for (const [i, [px, py]] of pts.entries()) out += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${Math.max(5, fs / 3)}" fill="${colors[k % colors.length]}" stroke="${theme.bg}" stroke-width="2"><title>${esc(`${s.name}, ${labels[i]}: ${fmtNum(s.values[i] ?? 0)}`)}</title></circle>`;
    });
    return out + '</svg>';
  }
  const bw = (band * 0.7) / series.length;
  labels.forEach((l, i) => {
    series.forEach((s, k) => {
      const v = s.values[i] ?? 0;
      const x = left + band * i + band * 0.15 + k * bw;
      out += `<rect x="${x.toFixed(1)}" y="${Math.min(y(0), y(v)).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${Math.abs(y(v) - y(0)).toFixed(1)}" rx="3" fill="${colors[k % colors.length]}"><title>${esc(`${s.name}, ${l}: ${fmtNum(v)}`)}</title></rect>`;
    });
  });
  return out + '</svg>';
}

// ---------------------------------------------------------------- slides

/** Footer, slide number, date and logo from the Folienmaster. */
function renderMaster(deck, slide, s, theme, W) {
  const m = deck.master;
  const index = deck.slides.indexOf(slide);
  if (!m || (m.skipFirst && index === 0)) return;
  const layer = document.createElement('div');
  layer.className = 'master';
  layer.style.cssText = `font-family:${theme.font};color:${theme.text};`;
  const line = (cls, text) => {
    const d = document.createElement('div');
    d.className = `m-${cls}`;
    d.textContent = text;
    layer.append(d);
  };
  if (m.date) line('date', new Date().toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' }));
  if (m.footer) line('footer', m.footer);
  if (m.num) line('num', String(index + 1));
  if (m.logo?.src) {
    const img = document.createElement('img');
    img.className = `m-logo m-${m.logo.corner}`;
    img.src = safeSrc(m.logo.src);
    img.style.width = `${m.logo.size}px`;
    img.alt = '';
    img.draggable = false;
    layer.append(img);
  }
  s.append(layer);
}

/**
 * A whole slide: a W × 900 box with the design's background, the master and all elements.
 * opts.hide: element ids not shown yet (animations); opts.live: playable videos and sounds.
 */
export function renderSlide(deck, slide, opts = {}) {
  const theme = deckTheme(deck);
  const W = widthOf(deck);
  const s = document.createElement('div');
  s.className = `slide${theme.dots ? ' dots' : ''}`;
  s.style.width = `${W}px`;
  s.style.height = `${H}px`;
  s.style.background = slide.bg ?? theme.bg;
  s.style.setProperty('--accent', theme.accent);
  renderMaster(deck, slide, s, theme, W);
  for (const el of slide.els) {
    const node = renderElement(el, theme, opts);
    if (opts.hide?.has(el.id)) node.classList.add('anim-hidden');
    s.append(node);
  }
  return s;
}

/**
 * A slide scaled into a box of the given pixel width (thumbnails, presenting, printing).
 * Returns the outer box; the slide inside is scaled with a CSS transform.
 */
export function scaledSlide(deck, slide, width, opts) {
  const W = widthOf(deck);
  const scale = width / W;
  const outer = document.createElement('div');
  outer.className = 'slide-box';
  outer.style.width = `${width}px`;
  outer.style.height = `${(H * scale).toFixed(2)}px`;
  const s = renderSlide(deck, slide, opts);
  s.style.transform = `scale(${scale})`;
  outer.append(s);
  return outer;
}
