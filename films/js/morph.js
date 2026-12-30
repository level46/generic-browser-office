/**
 * The "Verwandeln" transition: finds where each part of one picture went in the other, then bends
 * both towards each other while one fades into the other. A person who sits a little differently
 * after a cut moves over instead of appearing twice; unlike pictures flow into each other.
 * findFlow() is plain computing (tested in test/films/), createMorph() draws with WebGL.
 */

/** The longer side of the small pictures the movement is searched in. */
const GRID = 72;
const LEVELS = 4, WARPS = 3, ROUNDS = 16;
/** How evenly the movement spreads: more is calmer, less follows details. */
const SMOOTH = 0.12;
/** No part moves further than this share of the picture's shorter side. */
const FAR = 0.3;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function sample(img, w, h, x, y) {
  const cx = clamp(x, 0, w - 1), cy = clamp(y, 0, h - 1);
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const top = img[y0 * w + x0] * (1 - fx) + img[y0 * w + x1] * fx;
  const low = img[y1 * w + x0] * (1 - fx) + img[y1 * w + x1] * fx;
  return top * (1 - fy) + low * fy;
}
function blur(img, w, h) {
  const mid = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mid[y * w + x] = (img[y * w + Math.max(0, x - 1)] + 2 * img[y * w + x] + img[y * w + Math.min(w - 1, x + 1)]) / 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = (mid[Math.max(0, y - 1) * w + x] + 2 * mid[y * w + x] + mid[Math.min(h - 1, y + 1) * w + x]) / 4;
  return out;
}
function resize(img, w, h, nw, nh) {
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) out[y * nw + x] = sample(img, w, h, ((x + 0.5) * w) / nw - 0.5, ((y + 0.5) * h) / nh - 0.5);
  return out;
}
/** Same average and contrast for both, so a brighter picture is not taken for movement. */
function normalize(img) {
  let sum = 0, sq = 0;
  for (const v of img) { sum += v; sq += v * v; }
  const mean = sum / img.length, dev = Math.sqrt(Math.max(0, sq / img.length - mean * mean));
  return img.map((v) => (v - mean) / Math.max(dev, 4));
}

/**
 * The movement from picture a to b, both w × h brightness values (0 … 255): { u, v } in pixels, seen
 * from halfway, so that a(x − u/2) looks like b(x + u/2). Coarse to fine, after Horn and Schunck.
 */
export function findFlow(a, b, w, h) {
  const steps = [{ a: blur(normalize(a), w, h), b: blur(normalize(b), w, h), w, h }];
  while (steps.length < LEVELS && Math.min(steps[0].w, steps[0].h) >= 12) {
    const s = steps[0], nw = Math.round(s.w / 2), nh = Math.round(s.h / 2);
    steps.unshift({ a: resize(blur(s.a, s.w, s.h), s.w, s.h, nw, nh), b: resize(blur(s.b, s.w, s.h), s.w, s.h, nw, nh), w: nw, h: nh });
  }
  let u = null, v = null, pw = 0, ph = 0;
  for (const s of steps) {
    const { w: sw, h: sh } = s, n = sw * sh;
    if (!u) { u = new Float32Array(n); v = new Float32Array(n); } else {
      u = resize(u, pw, ph, sw, sh).map((k) => (k * sw) / pw);
      v = resize(v, pw, ph, sw, sh).map((k) => (k * sh) / ph);
    }
    pw = sw; ph = sh;
    const far = Math.min(sw, sh) * FAR;
    const ix = new Float32Array(n), iy = new Float32Array(n), rest = new Float32Array(n);
    const wa = new Float32Array(n), wb = new Float32Array(n);
    for (let k = 0; k < WARPS; k++) {
      for (let y = 0, i = 0; y < sh; y++) for (let x = 0; x < sw; x++, i++) {
        wa[i] = sample(s.a, sw, sh, x - u[i] / 2, y - v[i] / 2);
        wb[i] = sample(s.b, sw, sh, x + u[i] / 2, y + v[i] / 2);
      }
      for (let y = 0, i = 0; y < sh; y++) for (let x = 0; x < sw; x++, i++) {
        const l = x ? i - 1 : i, r = x < sw - 1 ? i + 1 : i, t = y ? i - sw : i, d = y < sh - 1 ? i + sw : i;
        ix[i] = (wa[r] - wa[l] + wb[r] - wb[l]) / 4;
        iy[i] = (wa[d] - wa[t] + wb[d] - wb[t]) / 4;
        rest[i] = wb[i] - wa[i] - ix[i] * u[i] - iy[i] * v[i];
      }
      for (let j = 0; j < ROUNDS; j++) {
        for (let y = 0, i = 0; y < sh; y++) for (let x = 0; x < sw; x++, i++) {
          const l = x ? i - 1 : i, r = x < sw - 1 ? i + 1 : i, t = y ? i - sw : i, d = y < sh - 1 ? i + sw : i;
          const mu = (u[l] + u[r] + u[t] + u[d]) / 4, mv = (v[l] + v[r] + v[t] + v[d]) / 4;
          const q = (rest[i] + ix[i] * mu + iy[i] * mv) / (SMOOTH + ix[i] * ix[i] + iy[i] * iy[i]);
          u[i] = clamp(mu - ix[i] * q, -far, far);
          v[i] = clamp(mv - iy[i] * q, -far, far);
        }
      }
    }
  }
  return { u, v };
}

const VERTEX = `
attribute vec2 at; attribute vec2 flow;
uniform float mixed; varying vec2 pa; varying vec2 pb;
void main() {
  pa = at - flow * mixed;
  pb = at + flow * (1.0 - mixed);
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`;
const FRAGMENT = `
precision highp float;
uniform sampler2D a; uniform sampler2D b; uniform float mixed;
varying vec2 pa; varying vec2 pb;
void main() { gl_FragColor = vec4(mix(texture2D(a, pa).rgb, texture2D(b, pb).rgb, mixed), 1.0); }`;

const newCanvas = (w, h) => {
  if (!globalThis.document) return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
};

/**
 * morph(a, b, w, h, mix) → a canvas with the picture between canvases a and b (mix 0 … 1), to be used
 * at once; null when this device has no WebGL.
 */
export function createMorph() {
  let gl = null, canvas = null, loc = null, grid = null, tries = 0;
  const small = newCanvas(1, 1);
  const sg = small.getContext('2d', { willReadFrequently: true });

  function start() {
    if (gl && !gl.isContextLost()) return true;
    if (tries++ > 3) return false;
    grid = null;
    canvas = newCanvas(1, 1);
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false });
    if (!gl) return false;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl = null; return false; }
    gl.useProgram(prog);
    loc = { at: gl.getAttribLocation(prog, 'at'), flow: gl.getAttribLocation(prog, 'flow'), mixed: gl.getUniformLocation(prog, 'mixed') };
    ['a', 'b'].forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.uniform1i(gl.getUniformLocation(prog, name), i);
    });
    return true;
  }
  /** A net over the picture with one point per pixel of the small pictures. */
  function net(w, h) {
    if (grid?.w === w && grid.h === h) return;
    const at = new Float32Array(w * h * 2), index = new Uint16Array((w - 1) * (h - 1) * 6);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) { at[i++] = x / (w - 1); at[i++] = y / (h - 1); }
    for (let y = 0, i = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const p = y * w + x; for (const k of [p, p + 1, p + w, p + 1, p + w + 1, p + w]) index[i++] = k; }
    grid = { w, h, n: index.length, flow: gl.createBuffer(), data: new Float32Array(w * h * 2) };
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, at, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc.at);
    gl.vertexAttribPointer(loc.at, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, grid.flow);
    gl.enableVertexAttribArray(loc.flow);
    gl.vertexAttribPointer(loc.flow, 2, gl.FLOAT, false, 0, 0);
  }
  function brightness(src, w, h) {
    sg.imageSmoothingQuality = 'high';
    sg.drawImage(src, 0, 0, w, h);
    const d = sg.getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
    return out;
  }

  return (a, b, w, h, mix) => {
    if (!start()) return null;
    const k = GRID / Math.max(w, h);
    const sw = Math.max(8, Math.round(w * k)), sh = Math.max(8, Math.round(h * k));
    if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
    const { u, v } = findFlow(brightness(a, sw, sh), brightness(b, sw, sh), sw, sh);
    net(sw, sh);
    // The picture's edges stay where they are: towards them the movement across them ends.
    const hold = (i, n) => { const d = Math.min(1, Math.min(i, n - 1 - i) / (n * 0.1)); return d * d * (3 - 2 * d); };
    for (let y = 0, i = 0; y < sh; y++) for (let x = 0; x < sw; x++, i++) { grid.data[i * 2] = (u[i] / sw) * hold(x, sw); grid.data[i * 2 + 1] = (v[i] / sh) * hold(y, sh); }
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.bufferData(gl.ARRAY_BUFFER, grid.data, gl.DYNAMIC_DRAW);
    [a, b].forEach((src, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src); });
    // Slow at both ends, so the movement neither starts nor stops with a jerk.
    gl.uniform1f(loc.mixed, mix * mix * (3 - 2 * mix));
    gl.drawElements(gl.TRIANGLES, grid.n, gl.UNSIGNED_SHORT, 0);
    if (gl.isContextLost()) return null;
    tries = 0;
    return canvas;
  };
}
