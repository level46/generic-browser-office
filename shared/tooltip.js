/**
 * Tooltips for tool columns (Zeichnen, Modellieren): the name of the tool and its key, beside the
 * button. Shows after a short pause with a mouse or pen (at once while moving along the column),
 * on keyboard focus, and on a long press with a finger. Buttons carry data-tip and data-key.
 */
let tip = null;
let timer = 0, hideTimer = 0, warm = 0;

function ensure() {
  if (tip) return tip;
  const style = document.createElement('style');
  style.textContent = `
.tooltip {
  position: fixed; z-index: 1000; pointer-events: none; display: flex; align-items: center; gap: 8px;
  padding: 6px 10px; border-radius: 8px; background: #1d2024; color: #fff; font: 500 12px/1.2 system-ui, sans-serif;
  box-shadow: 0 4px 14px rgb(0 0 0 / 22%); white-space: nowrap; opacity: 0; transform: translateX(-4px);
  transition: opacity .12s, transform .12s;
}
.tooltip.show { opacity: 1; transform: none; }
.tooltip::before {
  content: ''; position: absolute; left: -5px; top: 50%; margin-top: -5px;
  border: 5px solid transparent; border-left: 0; border-right-color: #1d2024;
}
.tooltip kbd {
  font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 1px 6px; border-radius: 5px;
  background: rgb(255 255 255 / 16%); color: #fff;
}
[data-theme="dark"] .tooltip { background: #f2f2f2; color: #111; }
[data-theme="dark"] .tooltip::before { border-right-color: #f2f2f2; }
[data-theme="dark"] .tooltip kbd { background: rgb(0 0 0 / 10%); color: #111; }`;
  document.head.append(style);
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.id = 'tool-tooltip';
  document.body.append(tip);
  return tip;
}

function show(btn) {
  const t = ensure();
  t.replaceChildren(document.createTextNode(btn.dataset.tip));
  if (btn.dataset.key) {
    const k = document.createElement('kbd');
    k.textContent = btn.dataset.key;
    t.append(k);
  }
  const r = btn.getBoundingClientRect();
  t.style.left = `${Math.round(r.right + 10)}px`;
  t.style.top = '0px';
  t.classList.add('show');
  const h = t.offsetHeight;
  t.style.top = `${Math.round(Math.min(Math.max(r.top + r.height / 2 - h / 2, 4), innerHeight - h - 4))}px`;
  btn.setAttribute('aria-describedby', t.id);
  warm = Date.now();
}

export function hideTooltip() {
  clearTimeout(timer);
  clearTimeout(hideTimer);
  if (tip?.classList.contains('show')) warm = Date.now();
  tip?.classList.remove('show');
}

/** Tooltips for every [data-tip] button inside container (now and later). */
export function attachTooltips(container) {
  const target = (e) => e.target.closest?.('[data-tip]');
  container.addEventListener('pointerover', (e) => {
    const btn = target(e);
    if (!btn || e.pointerType === 'touch') return;
    clearTimeout(timer);
    // Moving along the column: the next tip comes at once.
    const delay = Date.now() - warm < 600 ? 0 : 350;
    timer = setTimeout(() => show(btn), delay);
  });
  container.addEventListener('pointerout', (e) => {
    const btn = target(e);
    if (!btn || btn.contains(e.relatedTarget)) return;
    hideTooltip();
  });
  container.addEventListener('pointerdown', (e) => {
    hideTooltip();
    const btn = target(e);
    // A long press with a finger shows the tip until the finger lifts.
    if (btn && e.pointerType === 'touch') timer = setTimeout(() => show(btn), 450);
  });
  const release = (e) => { if (e.pointerType === 'touch') { clearTimeout(timer); hideTimer = setTimeout(hideTooltip, 900); } };
  container.addEventListener('pointerup', release);
  container.addEventListener('pointercancel', release);
  // Long press would also open the browser's menu on some phones.
  container.addEventListener('contextmenu', (e) => { if (target(e)) e.preventDefault(); });
  container.addEventListener('focusin', (e) => { const btn = target(e); if (btn && btn.matches(':focus-visible')) show(btn); });
  container.addEventListener('focusout', hideTooltip);
  container.addEventListener('scroll', hideTooltip, { passive: true });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTooltip(); });
}
