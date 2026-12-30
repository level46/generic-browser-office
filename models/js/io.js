/**
 * Files in and out: STL (binary) and 3MF for 3D printing, OBJ and glTF (GLB) for other 3D
 * programs, STL and OBJ imports, and the app's own model file (.gbmodel.json). Imported meshes are
 * kept as a small binary ("FPM1": vertex count, triangle count, float32 positions, uint32 indices).
 */
import { txt, LOCALE } from '../../shared/lang.js';
import { writeZip } from '../../tables/js/zip.js';

const enc = new TextEncoder();

// ---------------------------------------------------------------- STL

/** Binary STL of triangles (positions and indices, mm). */
export function toSTL(parts) {
  const n = parts.reduce((s, p) => s + p.tri.length / 3, 0);
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  const head = enc.encode('Generic Browser Office STL (mm)');
  new Uint8Array(buf, 0, 80).set(head.slice(0, 80));
  dv.setUint32(80, n, true);
  let o = 84;
  for (const { pos, tri } of parts) {
    for (let t = 0; t < tri.length; t += 3) {
      const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
      const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (const v of [nx, ny, nz]) { dv.setFloat32(o, v, true); o += 4; }
      for (const i of [a, b, c]) for (let k = 0; k < 3; k++) { dv.setFloat32(o, pos[i + k], true); o += 4; }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

/** STL (binary or ASCII) → { pos, tri } with shared corners merged. */
export function parseSTL(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  const n = bytes.length >= 84 ? dv.getUint32(80, true) : 0;
  const soup = [];
  if (bytes.length === 84 + n * 50) {
    for (let t = 0; t < n; t++) {
      const o = 84 + t * 50 + 12;
      for (let k = 0; k < 9; k++) soup.push(dv.getFloat32(o + k * 4, true));
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    let m;
    while ((m = re.exec(text))) soup.push(Number(m[1]), Number(m[2]), Number(m[3]));
    if (!soup.length || soup.length % 9) throw new Error(txt('Das ist keine lesbare STL-Datei'));
  }
  return weld(soup);
}

/** A triangle soup (9 numbers per triangle) → shared vertices. */
export function weld(soup, eps = 1e-4) {
  const map = new Map();
  const pos = [];
  const tri = [];
  const q = (v) => Math.round(v / eps);
  for (let i = 0; i < soup.length; i += 3) {
    const key = `${q(soup[i])},${q(soup[i + 1])},${q(soup[i + 2])}`;
    let k = map.get(key);
    if (k === undefined) { k = pos.length / 3; map.set(key, k); pos.push(soup[i], soup[i + 1], soup[i + 2]); }
    tri.push(k);
  }
  // Drop triangles that collapsed to a line.
  const out = [];
  for (let t = 0; t < tri.length; t += 3) if (tri[t] !== tri[t + 1] && tri[t + 1] !== tri[t + 2] && tri[t] !== tri[t + 2]) out.push(tri[t], tri[t + 1], tri[t + 2]);
  return { pos: new Float32Array(pos), tri: new Uint32Array(out) };
}

// ---------------------------------------------------------------- OBJ

/** OBJ text with one object per part. */
export function toOBJ(parts) {
  const lines = ['# Generic Browser Office (millimetres)'];
  let base = 1;
  for (const p of parts) {
    lines.push(`o ${p.name.replace(/\s+/g, '_')}`);
    for (let i = 0; i < p.pos.length; i += 3) lines.push(`v ${+p.pos[i].toFixed(4)} ${+p.pos[i + 1].toFixed(4)} ${+p.pos[i + 2].toFixed(4)}`);
    for (let t = 0; t < p.tri.length; t += 3) lines.push(`f ${p.tri[t] + base} ${p.tri[t + 1] + base} ${p.tri[t + 2] + base}`);
    base += p.pos.length / 3;
  }
  return lines.join('\n') + '\n';
}

/** OBJ text → { pos, tri } (all objects together; polygons fanned into triangles). */
export function parseOBJ(text) {
  const verts = [];
  const soup = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) { const [, x, y, z] = line.split(/\s+/); verts.push([Number(x), Number(y), Number(z)]); }
    else if (line.startsWith('f ')) {
      const idx = line.split(/\s+/).slice(1).map((s) => { const i = parseInt(s.split('/')[0], 10); return i < 0 ? verts.length + i : i - 1; });
      for (let k = 1; k < idx.length - 1; k++) for (const i of [idx[0], idx[k], idx[k + 1]]) { const v = verts[i]; if (!v) throw new Error(txt('Die OBJ-Datei ist unvollständig')); soup.push(...v); }
    }
  }
  if (!soup.length) throw new Error(txt('In der OBJ-Datei sind keine Flächen'));
  return weld(soup);
}

// ---------------------------------------------------------------- 3MF

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** 3MF (the 3D printing format that keeps solids solid), one object per part, with colours. */
export async function to3MF(parts, title = txt('Modell')) {
  const colors = [...new Set(parts.map((p) => (p.color || '#cccccc').toUpperCase()))];
  const objects = parts.map((p, i) => {
    const v = [];
    for (let k = 0; k < p.pos.length; k += 3) v.push(`<vertex x="${+p.pos[k].toFixed(5)}" y="${+p.pos[k + 1].toFixed(5)}" z="${+p.pos[k + 2].toFixed(5)}"/>`);
    const t = [];
    for (let k = 0; k < p.tri.length; k += 3) t.push(`<triangle v1="${p.tri[k]}" v2="${p.tri[k + 1]}" v3="${p.tri[k + 2]}"/>`);
    return `<object id="${i + 2}" name="${xmlEsc(p.name)}" type="model" pid="1" pindex="${colors.indexOf((p.color || '#cccccc').toUpperCase())}"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="${LOCALE}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${xmlEsc(title)}</metadata>
<metadata name="Application">Generic Browser Office</metadata>
<resources><basematerials id="1">${colors.map((c, i) => `<base name="${txt('Farbe')} ${i + 1}" displaycolor="${c}FF"/>`).join('')}</basematerials>
${objects.join('\n')}
</resources>
<build>${parts.map((_, i) => `<item objectid="${i + 2}"/>`).join('')}</build>
</model>`;
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
    ['3D/3dmodel.model', model],
  ]);
}

// ---------------------------------------------------------------- glTF

/** GLB of the parts with their colours (and glass), through three.js. */
export async function toGLB(parts, extras = []) {
  const THREE = await import('three');
  const { GLTFExporter } = await import('../vendor/GLTFExporter.js');
  const scene = new THREE.Scene();
  // glTF is Y up and in metres; our models are Z up in millimetres.
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  root.scale.setScalar(0.001);
  scene.add(root);
  const add = (p, mat) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p.pos), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(p.tri), 1));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.name = p.name || txt('Teil');
    root.add(m);
  };
  for (const p of parts) add(p, new THREE.MeshStandardMaterial({ color: p.color || '#cccccc', roughness: 0.8, metalness: 0 }));
  for (const x of extras) add({ ...x, name: txt('Glas') }, new THREE.MeshStandardMaterial({ color: x.color, transparent: true, opacity: x.opacity ?? 0.4, roughness: 0.1 }));
  const out = await new GLTFExporter().parseAsync(scene, { binary: true });
  return new Uint8Array(out);
}

// ---------------------------------------------------------------- stored meshes

export function packMesh(pos, tri) {
  const buf = new ArrayBuffer(12 + pos.length * 4 + tri.length * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x314d5046, true); // "FPM1"
  dv.setUint32(4, pos.length / 3, true);
  dv.setUint32(8, tri.length / 3, true);
  new Float32Array(buf, 12, pos.length).set(pos);
  new Uint32Array(buf, 12 + pos.length * 4, tri.length).set(tri);
  return new Uint8Array(buf);
}

export function unpackMesh(buffer) {
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== 0x314d5046) throw new Error(txt('Unbekanntes 3D-Format'));
  const nv = dv.getUint32(4, true), nt = dv.getUint32(8, true);
  return { pos: new Float32Array(buffer.slice(12, 12 + nv * 12)), tri: new Uint32Array(buffer.slice(12 + nv * 12, 12 + nv * 12 + nt * 12)) };
}

/** Move a mesh so it stands on the ground at the origin; returns how far it was moved. */
export function settle(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], pos[i + k]); max[k] = Math.max(max[k], pos[i + k]); }
  const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) pos[i + k] += shift[k];
  return { shift, size: max.map((v, k) => v - min[k]) };
}

export function download(bytes, filename, type = 'application/octet-stream') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
