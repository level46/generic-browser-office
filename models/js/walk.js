/**
 * Rundgang: walk through the model at eye height. W A S D or the arrow keys walk (Shift: faster),
 * dragging looks around, the wheel steps forward and back, a double click walks to that spot.
 * On touch screens the pad at the bottom left walks and dragging elsewhere looks around. Walls
 * stop you; doors and open glass doors let you through. An overlay over the view takes every
 * pointer event while walking, so no tool reacts.
 */
import { txt, txh } from '../../shared/lang.js';
import { applyMat4, worldMatrix, isHidden } from './model.js';
import { roomArea } from './arch.js';
import { formatArea } from './units.js';

const EYE = 1650;        // eye height above the floor (mm)
const BODY = 1000;       // height at which walls are felt
const REACH = 300;       // how close you get to a wall
const SPEED = 1400;      // mm per second; Shift ×2.5
const TURN = 0.0045;     // radians per dragged pixel

export function createWalk(app, view, wrap) {
  let st = null; // { pos [x,y,z], yaw, pitch, saved, keys, pad, last, raf, ui }

  const forward = () => [Math.cos(st.yaw), Math.sin(st.yaw)];

  function place() {
    view.walk = { pos: st.pos, yaw: st.yaw, pitch: st.pitch };
    view.updateCamera();
    const r = roomAt(st.pos);
    st.ui.room.textContent = r ? `${r.name} · ${formatArea(roomArea(r.pts), 'm')}` : txt('Draußen');
  }

  /** The room (on a shown storey) whose floor plan holds the point. */
  function roomAt([x, y]) {
    for (const o of app.model.objects) {
      if (o.type !== 'room' || isHidden(app.model, o, app.hiddenStoreys)) continue;
      const m = worldMatrix(app.model, o.id);
      const pts = o.pts.map((p) => applyMat4(m, [p[0], p[1], 0]));
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) return o;
    }
    return null;
  }

  /** Move by (dx, dy) in the plan unless a wall is in the way; slide along walls. */
  function step(dx, dy) {
    const free = (ax, ay) => {
      const l = Math.hypot(ax, ay);
      if (l < 1e-6) return true;
      const d = view.castSolid([st.pos[0], st.pos[1], st.floor + BODY], [ax / l, ay / l, 0]);
      return d === null || d > l + REACH;
    };
    if (free(dx, dy)) { st.pos[0] += dx; st.pos[1] += dy; return; }
    if (free(dx, 0)) st.pos[0] += dx;
    else if (free(0, dy)) st.pos[1] += dy;
  }

  function tick(t) {
    if (!st) return;
    const dt = Math.min((t - (st.last || t)) / 1000, 0.1);
    st.last = t;
    const k = st.keys;
    let fw = (k.has('w') || k.has('ArrowUp') ? 1 : 0) - (k.has('s') || k.has('ArrowDown') ? 1 : 0);
    let side = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
    let turn = (k.has('ArrowRight') || k.has('e') ? 1 : 0) - (k.has('ArrowLeft') || k.has('q') ? 1 : 0);
    if (st.pad) { fw -= st.pad.y; side += st.pad.x; }
    if (st.goal) {
      const gx = st.goal[0] - st.pos[0], gy = st.goal[1] - st.pos[1], l = Math.hypot(gx, gy);
      if (l < 60 || fw || side) st.goal = null;
      else {
        const s = Math.min(l, SPEED * 1.8 * dt);
        const before = [...st.pos];
        step((gx / l) * s, (gy / l) * s);
        if (Math.hypot(st.pos[0] - before[0], st.pos[1] - before[1]) < 1) st.goal = null;
      }
    }
    if (turn) st.yaw -= turn * 1.6 * dt;
    if (fw || side) {
      const [fx, fy] = forward();
      const v = SPEED * (k.has('Shift') ? 2.5 : 1) * dt;
      const l = Math.max(1, Math.hypot(fw, side));
      step(((fx * fw + fy * side) / l) * v, ((fy * fw - fx * side) / l) * v);
    }
    if (fw || side || turn || st.goal) place();
    st.raf = requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- the overlay

  function buildUI() {
    const root = document.createElement('div');
    root.className = 'walk';
    root.tabIndex = -1;
    root.innerHTML = txh`
      <div class="walk-top"><span class="walk-room"></span><button type="button" class="pill small walk-exit">Rundgang beenden</button></div>
      <div class="walk-hint">W A S D oder Pfeiltasten: gehen · Ziehen: umsehen · Doppelklick: dorthin gehen · Esc: beenden</div>
      <div class="walk-pad" aria-label="Gehen"><div class="walk-knob"></div></div>`;
    wrap.append(root);
    const ui = { root, room: root.querySelector('.walk-room'), pad: root.querySelector('.walk-pad'), knob: root.querySelector('.walk-knob') };
    root.querySelector('.walk-exit').addEventListener('click', () => exit());

    // Looking around: drag anywhere but the pad. Two fingers or a second drag do the same.
    let look = null;
    root.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.walk-pad, button')) return;
      e.preventDefault();
      try { root.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      look = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    root.addEventListener('pointermove', (e) => {
      if (!look || e.pointerId !== look.id) return;
      // Like grabbing the scene: drag left and the view turns right.
      st.yaw += (e.clientX - look.x) * TURN;
      st.pitch = Math.max(-1.3, Math.min(1.3, st.pitch + (e.clientY - look.y) * TURN));
      look.x = e.clientX; look.y = e.clientY;
      place();
    });
    const lookEnd = (e) => { if (look?.id === e.pointerId) look = null; };
    root.addEventListener('pointerup', lookEnd);
    root.addEventListener('pointercancel', lookEnd);
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [fx, fy] = forward();
      const d = Math.max(-600, Math.min(600, -e.deltaY * (e.deltaMode ? 30 : 1.5)));
      step(fx * d, fy * d);
      place();
    }, { passive: false });
    // Walk to a spot: double click (or double tap) on a floor or the ground.
    let lastTap = 0;
    const goTo = (e) => {
      const r = view.canvas.getBoundingClientRect();
      const h = view.pick(e.clientX - r.left, e.clientY - r.top, { ghosts: false });
      let p = h && Math.abs(h.normal[2]) > 0.7 && h.point[2] < st.floor + EYE ? h.point : null;
      if (!p) p = view.onPlane(e.clientX - r.left, e.clientY - r.top, [0, 0, st.floor], [0, 0, 1]);
      if (!p || Math.hypot(p[0] - st.pos[0], p[1] - st.pos[1]) > 60000) return;
      // Only ahead: a point "behind" the plane is the sky.
      const [fx, fy] = forward();
      if ((p[0] - st.pos[0]) * fx + (p[1] - st.pos[1]) * fy < 0) return;
      st.goal = [p[0], p[1]];
    };
    root.addEventListener('dblclick', goTo);
    root.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || e.target.closest('.walk-pad, button')) return;
      const now = Date.now();
      if (now - lastTap < 320) { goTo(e); lastTap = 0; } else lastTap = now;
    });

    // The pad: a thumb stick. Up walks forward, sideways steps sideways.
    let padId = null;
    const padMove = (e) => {
      const r = ui.pad.getBoundingClientRect();
      const R = r.width / 2;
      let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R;
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      st.pad = { x: Math.abs(x) < 0.15 ? 0 : x, y: Math.abs(y) < 0.15 ? 0 : y };
      ui.knob.style.transform = `translate(${x * R * 0.6}px, ${y * R * 0.6}px)`;
    };
    ui.pad.addEventListener('pointerdown', (e) => { e.preventDefault(); padId = e.pointerId; try { ui.pad.setPointerCapture(e.pointerId); } catch { /* synthetic */ } padMove(e); });
    ui.pad.addEventListener('pointermove', (e) => { if (e.pointerId === padId) padMove(e); });
    const padEnd = (e) => { if (e.pointerId !== padId) return; padId = null; st.pad = null; ui.knob.style.transform = ''; };
    ui.pad.addEventListener('pointerup', padEnd);
    ui.pad.addEventListener('pointercancel', padEnd);
    return ui;
  }

  // Keys go to the walk first (capture), and stop there, so tools and shortcuts stay quiet.
  const KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Shift']);
  const norm = (k) => (k.length === 1 ? k.toLowerCase() : k);
  function onKey(e) {
    if (!st || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = norm(e.key);
    if (e.type === 'keydown' && (k === 'Escape' || (k === 'g' && !e.ctrlKey && !e.metaKey))) { e.preventDefault(); e.stopImmediatePropagation(); exit(); return; }
    if (!KEYS.has(k) || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'keydown') st.keys.add(k); else st.keys.delete(k);
  }
  const blur = () => st?.keys.clear();

  // ---------------------------------------------------------------- start and stop

  function enter() {
    if (st || document.body.dataset.view !== 'model') return;
    const z = app.storeyZ();
    const bb = app.result?.bbox;
    // Start in front of the model (on the −Y side, like the "Vorne" view), looking at its middle.
    let pos = [0, -5000, z + EYE], yaw = Math.PI / 2;
    if (bb && Number.isFinite(bb.min[0])) {
      const cx = (bb.min[0] + bb.max[0]) / 2, cy = (bb.min[1] + bb.max[1]) / 2;
      pos = [cx, bb.min[1] - 4000, z + EYE];
      yaw = Math.atan2(cy - pos[1], cx - pos[0]);
    }
    st = { pos, yaw, pitch: -0.05, floor: z, saved: view.viewState(), keys: new Set(), pad: null, goal: null, last: 0 };
    st.ui = buildUI();
    document.body.classList.add('walking');
    addEventListener('keydown', onKey, true);
    addEventListener('keyup', onKey, true);
    addEventListener('blur', blur);
    st.ui.root.focus({ preventScroll: true });
    place();
    st.raf = requestAnimationFrame(tick);
    app.toast(txt('Rundgang: Esc beendet ihn'));
  }

  function exit() {
    if (!st) return;
    cancelAnimationFrame(st.raf);
    removeEventListener('keydown', onKey, true);
    removeEventListener('keyup', onKey, true);
    removeEventListener('blur', blur);
    st.ui.root.remove();
    document.body.classList.remove('walking');
    const saved = st.saved;
    st = null;
    view.walk = null;
    if (!view.setViewState(saved)) view.updateCamera();
  }

  return {
    get active() { return !!st; },
    toggle() { if (st) exit(); else enter(); },
    enter,
    exit,
    /** The storey changed: stand on its floor. */
    refloor() { if (!st) return; st.floor = app.storeyZ(); st.pos[2] = st.floor + EYE; place(); },
  };
}
