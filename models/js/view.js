/**
 * The 3D view (three.js): the evaluated solid with its edges, faint cut parts, flat sketches and
 * rooms, glass, the ground grid and axes, tool previews, and labels. Z is up. The camera orbits
 * around a pivot; mouse: middle or right button orbits, Shift pans, the wheel zooms to the cursor;
 * touch: two fingers pan and pinch, one finger orbits in the orbit tool.
 */
import * as THREE from 'three';
import { featureEdges, adjacency } from './faces.js';

const SEL = new THREE.Color('#2f7cf6');
const HOVER = new THREE.Color('#5aa0ff');
const tmpC = new THREE.Color();

export class Viewport {
  constructor(canvas, labels) {
    this.canvas = canvas;
    this.labelsEl = labels;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera(35, 1, 1, 1e7);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e7, 1e7);
    for (const c of [this.persp, this.ortho]) c.up.set(0, 0, 1);
    this.camera = this.persp;
    this.target = new THREE.Vector3(0, 0, 0);
    this.dist = 3000;
    this.theta = -Math.PI / 4; // around Z, from +X
    this.phi = Math.PI / 3.2;  // from +Z down
    this.orthoMode = false;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6f747d, 0.85));
    this.sun = new THREE.DirectionalLight(0xffffff, 3.2);
    this.scene.add(this.sun, this.sun.target);

    this.solidMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    this.solid = new THREE.Mesh(new THREE.BufferGeometry(), this.solidMat);
    this.edges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x1d2024 }));
    this.selEdges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: SEL }));
    this.selEdges.renderOrder = 5;
    this.ghosts = new THREE.Group();
    this.flats = new THREE.Group();
    this.extras = new THREE.Group();
    this.loose = new THREE.Group();
    this.overlay = new THREE.Group(); // tool previews
    this.overlay.renderOrder = 10;
    this.grid = new THREE.Group();
    this.axes = new THREE.Group();
    this.dims = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x3b4048 }));
    this.dimSel = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: SEL, depthTest: false, transparent: true }));
    this.scene.add(this.grid, this.axes, this.solid, this.edges, this.selEdges, this.ghosts, this.flats, this.extras, this.loose, this.overlay, this.dims, this.dimSel);
    this.hoverFace = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: HOVER, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.scene.add(this.hoverFace);

    this.result = null;
    this.selection = new Set();
    this.showCuts = false;
    this.section = null; // z of a horizontal section, or null
    this.labels = [];
    this.raycaster = new THREE.Raycaster();
    this.width = 1;
    this.height = 1;
    this.dark = false;
    this.needs = true;
    this.buildAxes();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    const loop = () => { if (this.needs) { this.needs = false; this.draw(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  render() { this.needs = true; }

  setDark(dark) {
    this.dark = dark;
    this.renderer.setClearColor(dark ? 0x141e38 : 0xf4f5f7, 1);
    this.edges.material.color.set(dark ? 0x080d1b : 0x1d2024);
    this.buildGrid(this.gridInfo);
    this.render();
  }

  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.width = r.width;
    this.height = r.height;
    this.renderer.setSize(r.width, r.height, false);
    this.updateCamera();
  }

  // ---------------------------------------------------------------- camera

  updateCamera() {
    const aspect = this.width / this.height;
    if (this.walk) return this.walkCamera(aspect);
    const dir = new THREE.Vector3(Math.sin(this.phi) * Math.cos(this.theta), Math.sin(this.phi) * Math.sin(this.theta), Math.cos(this.phi));
    const eye = this.target.clone().addScaledVector(dir, this.dist);
    this.persp.aspect = aspect;
    this.persp.near = Math.max(this.dist / 2000, 0.05);
    this.persp.far = this.dist * 200;
    this.persp.position.copy(eye);
    this.persp.lookAt(this.target);
    this.persp.updateProjectionMatrix();
    const h = this.dist * Math.tan((this.persp.fov * Math.PI) / 360);
    Object.assign(this.ortho, { left: -h * aspect, right: h * aspect, top: h, bottom: -h, near: -this.dist * 100, far: this.dist * 100 });
    this.ortho.position.copy(eye);
    this.ortho.lookAt(this.target);
    this.ortho.updateProjectionMatrix();
    this.camera = this.orthoMode ? this.ortho : this.persp;
    // The sun comes from over the viewer's left shoulder, so faces turned different ways shade differently.
    const right = new THREE.Vector3().crossVectors(dir.clone().negate(), new THREE.Vector3(0, 0, 1));
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    this.sun.position.copy(eye).addScaledVector(right, -this.dist * 0.7).add(new THREE.Vector3(0, 0, this.dist * 0.9));
    this.sun.target.position.copy(this.target);
    this.render();
  }

  /** Rundgang: a perspective camera at the walker's eye, looking along yaw and pitch. */
  walkCamera(aspect) {
    const { pos, yaw, pitch } = this.walk;
    const c = this.persp;
    c.aspect = aspect;
    // A wide view like the eye's: about 75° across, at most 70° up and down.
    c.fov = Math.min(70, (2 * Math.atan(Math.tan((75 * Math.PI) / 360) / aspect) * 180) / Math.PI);
    c.near = 30;
    c.far = 1e6;
    c.position.set(...pos);
    c.lookAt(pos[0] + Math.cos(yaw) * Math.cos(pitch), pos[1] + Math.sin(yaw) * Math.cos(pitch), pos[2] + Math.sin(pitch));
    c.updateProjectionMatrix();
    this.camera = c;
    this.sun.position.set(pos[0] - 20000, pos[1] - 30000, pos[2] + 40000);
    this.sun.target.position.set(...pos);
    for (const g of [this.grid, this.axes, this.dims, this.dimSel]) g.visible = false;
    if (!this.ground) {
      this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial({ color: 0xa9b89a }));
      this.ground.scale.set(400000, 400000, 1);
      this.scene.add(this.ground);
    }
    // Just under the floors, so terraces and slabs show above it.
    this.ground.position.set(pos[0], pos[1], -30);
    this.ground.visible = true;
    this.renderer.setClearColor(0xcfe0ee, 1);
    this.render();
  }

  /** Back from the Rundgang to the orbit camera. */
  set walk(w) {
    this._walk = w;
    if (w) return;
    for (const g of [this.grid, this.axes, this.dims, this.dimSel]) g.visible = true;
    if (this.ground) this.ground.visible = false;
    this.persp.fov = 35;
    this.setDark(this.dark);
  }
  get walk() { return this._walk || null; }

  get eye() { return this.camera.position.clone(); }

  orbit(dx, dy) {
    this.theta -= dx * 0.008;
    this.phi = Math.min(Math.max(this.phi - dy * 0.008, 0.001), Math.PI - 0.001);
    this.updateCamera();
  }

  /** Orbit around a point (keeps that point where it is on screen as far as possible). */
  orbitAround(p, dx, dy) {
    if (!p) return this.orbit(dx, dy);
    const before = this.target.clone();
    const off = before.clone().sub(p);
    const rz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -dx * 0.008);
    const newPhi = Math.min(Math.max(this.phi - dy * 0.008, 0.001), Math.PI - 0.001);
    const right = new THREE.Vector3(Math.cos(this.theta + Math.PI / 2), Math.sin(this.theta + Math.PI / 2), 0);
    const rx = new THREE.Quaternion().setFromAxisAngle(right, -(newPhi - this.phi));
    off.applyQuaternion(rz).applyQuaternion(rx);
    this.target.copy(p).add(off);
    this.theta -= dx * 0.008;
    this.phi = newPhi;
    this.updateCamera();
  }

  /** Pan by screen pixels. */
  pan(dx, dy) {
    const k = (2 * this.dist * Math.tan((this.persp.fov * Math.PI) / 360)) / this.height;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
    this.updateCamera();
  }

  /** Zoom by factor (< 1 closer) towards the point under screen position (sx, sy). */
  zoomAt(factor, sx, sy) {
    const hit = this.pickPoint(sx, sy);
    const next = Math.min(Math.max(this.dist * factor, 1), 5e6);
    if (hit) {
      // Move the pivot towards the point so it stays under the cursor.
      this.target.lerp(hit, 1 - next / this.dist);
    }
    this.dist = next;
    this.updateCamera();
  }

  /** Look at the whole box (or the model). */
  fit(bbox) {
    if (!bbox) bbox = this.result?.bbox;
    if (!bbox || !Number.isFinite(bbox.min[0])) bbox = { min: [-500, -500, 0], max: [500, 500, 500] };
    const c = new THREE.Vector3((bbox.min[0] + bbox.max[0]) / 2, (bbox.min[1] + bbox.max[1]) / 2, (bbox.min[2] + bbox.max[2]) / 2);
    const r = Math.max(10, Math.hypot(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2]) / 2);
    this.target.copy(c);
    const fov = (this.persp.fov * Math.PI) / 180;
    const aspect = this.width / this.height;
    this.dist = (r / Math.sin(Math.min(fov, fov * aspect) / 2)) * 1.05;
    this.updateCamera();
  }

  setView(name) {
    const views = { top: [-Math.PI / 2, 0.0001], bottom: [-Math.PI / 2, Math.PI - 0.0001], front: [-Math.PI / 2, Math.PI / 2], back: [Math.PI / 2, Math.PI / 2], right: [0, Math.PI / 2], left: [Math.PI, Math.PI / 2], iso: [-Math.PI / 4, Math.PI / 3.2] };
    const v = views[name];
    if (!v) return;
    [this.theta, this.phi] = v;
    this.updateCamera();
    this.fit();
  }

  setOrtho(on) { this.orthoMode = on; this.updateCamera(); }

  viewState() { return { t: [this.target.x, this.target.y, this.target.z], d: this.dist, th: this.theta, ph: this.phi, o: this.orthoMode }; }
  setViewState(s) {
    if (!s) return false;
    this.target.set(...s.t);
    this.dist = s.d;
    this.theta = s.th;
    this.phi = s.ph;
    this.orthoMode = !!s.o;
    this.updateCamera();
    return true;
  }

  // ---------------------------------------------------------------- screen ↔ world

  ray(sx, sy) {
    const ndc = new THREE.Vector2((sx / this.width) * 2 - 1, -(sy / this.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray.clone();
  }

  toScreen(p) {
    const v = new THREE.Vector3(...(Array.isArray(p) ? p : [p.x, p.y, p.z])).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, behind: v.z > 1 };
  }

  /** Where the ray meets the plane through point o with normal n, or null. */
  onPlane(sx, sy, o, n) {
    const r = this.ray(sx, sy);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...n), new THREE.Vector3(...o));
    const p = r.intersectPlane(plane, new THREE.Vector3());
    return p ? [p.x, p.y, p.z] : null;
  }

  /** Closest point on the 3D line (o + t·d) to the ray through the screen point. */
  onLine(sx, sy, o, d) {
    const r = this.ray(sx, sy);
    const p = new THREE.Vector3(...o), u = new THREE.Vector3(...d).normalize();
    const w0 = p.clone().sub(r.origin);
    const a = u.dot(u), b = u.dot(r.direction), c = r.direction.dot(r.direction), dd = u.dot(w0), e = r.direction.dot(w0);
    const den = a * c - b * b;
    const t = Math.abs(den) < 1e-9 ? 0 : (b * e - c * dd) / den;
    return [p.x + u.x * t, p.y + u.y * t, p.z + u.z * t];
  }

  /**
   * What is under the screen point: { kind: 'solid'|'flat'|'ghost'|'loose'|'extra', id, tri, point,
   * normal } or null. Ghosts only count while cuts are shown or a cut is selected.
   */
  pick(sx, sy, { ghosts = true } = {}) {
    const ndc = new THREE.Vector2((sx / this.width) * 2 - 1, -(sy / this.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = [this.solid, ...this.flats.children, ...this.loose.children, ...this.extras.children];
    if (ghosts) targets.push(...this.ghosts.children.filter((g) => g.visible));
    const hits = this.raycaster.intersectObjects(targets, false).filter((h) => !this.clipped(h.point));
    if (!hits.length) return null;
    // A sketch drawn on a face lies exactly on it: the sketch wins.
    const eps = hits[0].distance * 1e-4 + 1e-3;
    const h = hits.find((x) => x.object.userData.kind === 'flat' && x.distance <= hits[0].distance + eps) || hits[0];
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 0, 1);
    // Faces are drawn from both sides: report the side facing the viewer.
    if (n.dot(this.raycaster.ray.direction) > 0 && h.object !== this.solid) n.negate();
    const point = [h.point.x, h.point.y, h.point.z];
    if (h.object === this.solid) {
      const tri = h.faceIndex;
      const k = this.result.solid.owner[tri];
      return { kind: 'solid', id: k >= 0 ? this.result.ids[k] : null, tri, point, normal: [n.x, n.y, n.z], back: this.result.solid.back[tri] };
    }
    return { kind: h.object.userData.kind, id: h.object.userData.id, tri: h.faceIndex, point, normal: [n.x, n.y, n.z] };
  }

  /** A point under the cursor on anything, or on the ground. */
  pickPoint(sx, sy) {
    const h = this.pick(sx, sy);
    if (h) return new THREE.Vector3(...h.point);
    const p = this.onPlane(sx, sy, [0, 0, this.groundZ || 0], [0, 0, 1]);
    if (p && new THREE.Vector3(...p).distanceTo(this.eye) < this.dist * 20) return new THREE.Vector3(...p);
    return null;
  }

  /** Distance from o along direction d to the first surface of the solid, or null. */
  castSolid(o, d) {
    this.raycaster.set(new THREE.Vector3(...o), new THREE.Vector3(...d).normalize());
    const hits = this.raycaster.intersectObject(this.solid, false);
    return hits.length ? hits[0].distance : null;
  }

  clipped(p) { return this.section !== null && p.z > this.section + 0.5; }

  // ---------------------------------------------------------------- content

  /** Show an evaluation result (see geom.evaluate) with these colours per object id. */
  setResult(result, colorOf) {
    this.result = result;
    this.colorOf = colorOf;
    const { pos, tri } = result.solid;
    // Non-indexed: every triangle gets its own corners, so shading is flat like SketchUp.
    const n = tri.length;
    const p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const v = tri[i] * 3; p[i * 3] = pos[v]; p[i * 3 + 1] = pos[v + 1]; p[i * 3 + 2] = pos[v + 2]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    this.solid.geometry.dispose();
    this.solid.geometry = g;
    this.adj = adjacency(tri);
    const e = new THREE.BufferGeometry();
    this.edgePos = featureEdges(result.solid, 20, this.adj);
    e.setAttribute('position', new THREE.BufferAttribute(this.edgePos, 3));
    this.edges.geometry.dispose();
    this.edges.geometry = e;

    const rebuild = (group, list, make) => {
      for (const c of group.children) { c.geometry.dispose(); c.material.dispose?.(); }
      group.clear();
      for (const item of list) group.add(make(item));
    };
    const geo = (item) => {
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', new THREE.BufferAttribute(item.pos, 3));
      gg.setIndex(new THREE.BufferAttribute(item.tri, 1));
      gg.computeVertexNormals();
      return gg;
    };
    rebuild(this.ghosts, result.ghosts, (it) => {
      const m = new THREE.Mesh(geo(it), new THREE.MeshBasicMaterial({ color: 0xff7043, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
      m.userData = { kind: 'ghost', id: it.id };
      const w = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), new THREE.LineBasicMaterial({ color: 0xff7043, transparent: true, opacity: 0.8 }));
      w.raycast = () => {};
      m.add(w);
      return m;
    });
    rebuild(this.flats, result.flats, (it) => {
      const m = new THREE.Mesh(geo(it), new THREE.MeshBasicMaterial({ color: it.color || '#dddddd', transparent: true, opacity: it.kind === 'room' ? 0.45 : 0.7, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      m.userData = { kind: 'flat', id: it.id };
      const pts = [];
      for (const loop of it.outline) for (let i = 0; i < loop.length; i++) pts.push(...loop[i], ...loop[(i + 1) % loop.length]);
      const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: it.kind === 'room' ? 0x8a6d2b : 0x1d2024 }));
      l.raycast = () => {};
      m.add(l);
      return m;
    });
    rebuild(this.extras, result.extras, (it) => {
      const m = new THREE.Mesh(geo(it), new THREE.MeshLambertMaterial({ color: it.color, transparent: true, opacity: it.opacity ?? 0.4, depthWrite: false, side: THREE.DoubleSide }));
      m.userData = { kind: 'extra', id: it.id };
      return m;
    });
    rebuild(this.loose, result.loose, (it) => {
      const gg = geo(it);
      const m = new THREE.Mesh(gg, new THREE.MeshLambertMaterial({ color: it.color || '#cccccc', side: THREE.DoubleSide }));
      m.userData = { kind: 'loose', id: it.id };
      const w = new THREE.LineSegments(new THREE.EdgesGeometry(gg, 25), new THREE.LineBasicMaterial({ color: 0x1d2024 }));
      w.raycast = () => {};
      m.add(w);
      return m;
    });
    this.paint();
  }

  /** Recolour: object colours, selection tint, which cut parts show. */
  paint() {
    const r = this.result;
    if (!r) return;
    const col = this.solid.geometry.getAttribute('color');
    const owner = r.solid.owner;
    const cache = new Map();
    const colorFor = (k) => {
      let c = cache.get(k);
      if (c) return c;
      const id = k >= 0 ? r.ids[k] : null;
      tmpC.set(id ? this.colorOf(id) || '#d9dee5' : '#d9dee5');
      if (id && this.selection.has(id)) tmpC.lerp(SEL, 0.38);
      c = [tmpC.r, tmpC.g, tmpC.b];
      cache.set(k, c);
      return c;
    };
    for (let t = 0; t < owner.length; t++) {
      const c = colorFor(owner[t]);
      for (let k = 0; k < 3; k++) col.setXYZ(t * 3 + k, c[0], c[1], c[2]);
    }
    col.needsUpdate = true;
    // Selected objects get their edges drawn on top in blue.
    const selPts = [];
    if (this.selection.size) {
      const { pos, tri } = r.solid;
      for (let t = 0; t < owner.length; t++) {
        const id = owner[t] >= 0 ? r.ids[owner[t]] : null;
        if (!id || !this.selection.has(id)) continue;
        for (let k = 0; k < 3; k++) {
          const a = tri[t * 3 + k], b = tri[t * 3 + ((k + 1) % 3)];
          const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
          const ts = this.adj.get(key) || [];
          // Only the outline of the selection: edges where the neighbour is not selected, or bent edges.
          const other = ts.find((x) => x !== t);
          const otherSel = other !== undefined && owner[other] >= 0 && this.selection.has(r.ids[owner[other]]);
          if (otherSel && !this.isFeature(t, other)) continue;
          if (otherSel && a > b) continue;
          selPts.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
        }
      }
    }
    for (const g of [...this.ghosts.children, ...this.flats.children, ...this.extras.children, ...this.loose.children]) {
      const sel = this.selection.has(g.userData.id);
      if (g.userData.kind === 'ghost') g.visible = this.showCuts || sel;
      if (g.userData.kind === 'ghost') g.material.opacity = sel ? 0.3 : 0.14;
      if (g.userData.kind === 'flat' || g.userData.kind === 'loose') g.material.color.set(sel ? '#7fb0ff' : this.colorOf(g.userData.id) || '#dddddd');
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(selPts, 3));
    this.selEdges.geometry.dispose();
    this.selEdges.geometry = sg;
    this.render();
  }

  isFeature(t1, t2) {
    const p = this.solid.geometry.getAttribute('normal');
    const a = new THREE.Vector3().fromBufferAttribute(p, t1 * 3), b = new THREE.Vector3().fromBufferAttribute(p, t2 * 3);
    return a.dot(b) < Math.cos((20 * Math.PI) / 180);
  }

  setSelection(ids) { this.selection = new Set(ids); this.paint(); }

  /** Dimension lines: flat list of segments [[a, b] …]; selected ones drawn blue. */
  setDims(segs, selected = []) {
    const mk = (list) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap(([a, b]) => [...a, ...b]), 3));
    this.dims.geometry.dispose();
    this.dims.geometry = mk(segs);
    this.dimSel.geometry.dispose();
    this.dimSel.geometry = mk(selected);
    this.render();
  }

  /** Highlight a face (set of triangle indices of the solid), or nothing. */
  highlightFace(tris) {
    this.hoverFace.geometry.dispose();
    const g = new THREE.BufferGeometry();
    if (tris?.size && this.result) {
      const { pos, tri } = this.result.solid;
      const p = new Float32Array(tris.size * 9);
      let i = 0;
      for (const t of tris) for (let k = 0; k < 3; k++) { const v = tri[t * 3 + k] * 3; p[i++] = pos[v]; p[i++] = pos[v + 1]; p[i++] = pos[v + 2]; }
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    }
    this.hoverFace.geometry = g;
    this.render();
  }

  // ---------------------------------------------------------------- grid, axes, section

  buildAxes() {
    this.axes.clear();
    const L = 1e6;
    const line = (a, b, color, dashed) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 200, gapSize: 200, transparent: true, opacity: 0.6 }) : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
      const l = new THREE.Line(g, m);
      if (dashed) l.computeLineDistances();
      l.raycast = () => {};
      return l;
    };
    this.axes.add(line([0, 0, 0], [L, 0, 0], 0xd33b3b), line([0, 0, 0], [-L, 0, 0], 0xd33b3b, true));
    this.axes.add(line([0, 0, 0], [0, L, 0], 0x2f9e44), line([0, 0, 0], [0, -L, 0], 0x2f9e44, true));
    this.axes.add(line([0, 0, 0], [0, 0, L], 0x2f6fd3), line([0, 0, 0], [0, 0, -L], 0x2f6fd3, true));
  }

  /** A ground grid at height z with the given step (mm), sized to cover `extent` mm. */
  buildGrid(info) {
    this.gridInfo = info;
    for (const c of this.grid.children) { c.geometry.dispose(); c.material.dispose(); }
    this.grid.clear();
    if (!info) return;
    const { z, step, extent } = info;
    this.groundZ = z;
    const major = step * 10;
    const half = Math.ceil(extent / major) * major;
    const minor = [], majors = [];
    const count = (2 * half) / step;
    if (count <= 600) {
      for (let x = -half; x <= half + 1e-6; x += step) {
        const isMajor = Math.abs(Math.round(x / major) * major - x) < step / 2;
        (isMajor ? majors : minor).push(x, -half, z, x, half, z, -half, x, z, half, x, z);
      }
    } else {
      for (let x = -half; x <= half + 1e-6; x += major) majors.push(x, -half, z, x, half, z, -half, x, z, half, x, z);
    }
    const mk = (pts, opacity) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: this.dark ? 0xffffff : 0x000000, transparent: true, opacity, depthWrite: false }));
      l.raycast = () => {};
      return l;
    };
    this.grid.add(mk(minor, this.dark ? 0.05 : 0.05), mk(majors, this.dark ? 0.11 : 0.11));
    this.render();
  }

  setSection(z) {
    this.section = z;
    const planes = z === null ? [] : [new THREE.Plane(new THREE.Vector3(0, 0, -1), z)];
    for (const m of [this.solidMat, this.edges.material, this.selEdges.material]) { m.clippingPlanes = planes; m.needsUpdate = true; }
    for (const g of [this.ghosts, this.flats, this.extras, this.loose]) g.traverse((o) => { if (o.material) { o.material.clippingPlanes = planes; o.material.needsUpdate = true; } });
    this.renderer.localClippingEnabled = z !== null;
    this.render();
  }

  // ---------------------------------------------------------------- tool previews and labels

  clearOverlay() {
    for (const c of this.overlay.children) { c.geometry?.dispose(); c.material?.dispose(); }
    this.overlay.clear();
    this.render();
  }

  /** Lines: [[a, b, color?, dashed?] …]; points: [[p, color] …]; faces: [{ pos, tri, color, opacity }]. */
  drawOverlay({ lines = [], points = [], faces = [], meshes = [] } = {}) {
    this.clearOverlay();
    for (const [a, b, color = 0x111111, dashed = false] of lines) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: this.dist / 120, gapSize: this.dist / 160, depthTest: false, transparent: true }) : new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true });
      const l = new THREE.Line(g, m);
      if (dashed) l.computeLineDistances();
      l.renderOrder = 20;
      this.overlay.add(l);
    }
    for (const f of faces) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(f.pos instanceof Float32Array ? f.pos : new Float32Array(f.pos), 3));
      if (f.tri) g.setIndex(new THREE.BufferAttribute(f.tri instanceof Uint32Array ? f.tri : new Uint32Array(f.tri), 1));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: f.color || 0x5aa0ff, transparent: true, opacity: f.opacity ?? 0.45, side: THREE.DoubleSide, depthWrite: false }));
      m.renderOrder = 15;
      this.overlay.add(m);
      if (f.edges) {
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), new THREE.LineBasicMaterial({ color: f.edgeColor || 0x1d2024, transparent: true, opacity: 0.9 }));
        e.renderOrder = 16;
        this.overlay.add(e);
      }
    }
    for (const mesh of meshes) this.overlay.add(mesh);
    for (const [p, color = 0x111111] of points) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...p)]);
      const m = new THREE.PointsMaterial({ color, size: 9, sizeAttenuation: false, depthTest: false, transparent: true });
      const pt = new THREE.Points(g, m);
      pt.renderOrder = 30;
      this.overlay.add(pt);
    }
    this.render();
  }

  /** Labels in the model: [{ p: [x, y, z], text, cls }]; placed in screen space every frame. */
  setLabels(list) { this.labels = list; this.render(); }

  /** Resize handles on the selection: [{ p: [x, y, z], corner: bool, on: bool }] or a function giving them (asked every frame). */
  setHandles(list) { this.handles = list; this.render(); }

  draw() {
    this.renderer.render(this.scene, this.camera);
    const el = this.labelsEl;
    if (!el) return;
    const kids = [];
    if (this.walk) { el.replaceChildren(); return; }
    for (const l of this.labels) {
      if (this.section !== null && l.p[2] > this.section + 1) continue;
      const s = this.toScreen(l.p);
      if (s.behind || s.x < -50 || s.y < -50 || s.x > this.width + 50 || s.y > this.height + 50) continue;
      const d = document.createElement('div');
      d.className = `lbl ${l.cls || ''}`;
      d.textContent = l.text;
      d.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(-50%, -50%)`;
      kids.push(d);
    }
    for (const h of (typeof this.handles === 'function' ? this.handles() : this.handles) || []) {
      const s = this.toScreen(h.p);
      if (s.behind) continue;
      const d = document.createElement('div');
      d.className = `handle${h.corner ? ' corner' : ''}${h.on ? ' on' : ''}`;
      d.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(-50%, -50%)`;
      kids.push(d);
    }
    el.replaceChildren(...kids);
  }

  /** A small picture of the view (PNG data URL source canvas) for the list. */
  snapshot(size = 320) {
    this.draw();
    const c = document.createElement('canvas');
    const k = size / Math.max(this.canvas.width, this.canvas.height);
    c.width = Math.round(this.canvas.width * k);
    c.height = Math.round(this.canvas.height * k);
    c.getContext('2d').drawImage(this.canvas, 0, 0, c.width, c.height);
    return c;
  }
}
