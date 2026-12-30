/** Small helpers for the editor's dialogs and popups, built from plain DOM. */
import { txt } from '../../shared/lang.js';


/** el('div', { class: 'x', onclick() {} }, child, 'text', …) */
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = String(v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}

/** A select with [value, label] options. */
export const select = (props, options = [], value) => {
  const s = el('select', props, ...options.map(([v, label]) => el('option', { value: v }, label)));
  if (value !== undefined) s.value = value;
  return s;
};

/**
 * A modal dialog. body: elements; actions: [{ label, primary?, onclick(close) → false keeps it open }].
 * Returns { dlg, close }. The dialog removes itself when closed.
 */
export function dialog(title, body, actions = [{ label: txt('Fertig'), primary: true }], opts = {}) {
  const close = () => dlg.close();
  const buttons = actions.map((a) =>
    el('button', {
      type: 'button',
      class: 'pill' + (a.primary ? ' primary' : ''),
      onclick: () => {
        if (a.onclick?.(close) !== false) close();
      },
    }, a.label),
  );
  const dlg = el('dialog', { class: 'tdlg' + (opts.wide ? ' wide' : ''), 'aria-label': title },
    el('h2', {}, title),
    el('div', { class: 'tdlg-body' }, ...[body].flat()),
    el('div', { class: 'share-actions' }, ...buttons),
  );
  dlg.addEventListener('close', () => {
    dlg.remove();
    opts.onclose?.();
  });
  // Enter in a text field presses the main button.
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') {
      const i = actions.findIndex((a) => a.primary);
      if (i >= 0) {
        e.preventDefault();
        buttons[i].click();
      }
    }
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  return { dlg, close };
}

/** A labelled row: label text on the left, control on the right. */
export const row = (label, control) => el('label', { class: 'tdlg-row' }, el('span', {}, label), control);
