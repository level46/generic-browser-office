/**
 * The top bar of the Office apps (Texte, Tabellen, Präsentationen, Zeichnen, Modellieren, Filme) on phones:
 * the title keeps its own line, and everything after it (menus, undo, share …) becomes one row to
 * swipe through, like the format bar, instead of wrapping onto several lines. On wider screens the
 * row is display: contents, so the bar looks as before (styles in tables/style.css).
 *
 * In that scrolling row a menu would be cut off, so on phones menus are position: fixed; this
 * places each one under its button when it opens and keeps it there while the row is swiped.
 */
const header = document.querySelector('header.toolbar');
if (header && !header.querySelector(':scope > .toolbar-row')) {
  const brand = header.querySelector(':scope > .brand');
  const row = document.createElement('div');
  row.className = 'toolbar-row';
  for (const child of [...header.children]) {
    if (child === brand) continue;
    row.append(child);
  }
  if (brand) brand.after(row); else header.prepend(row);

  /** The button that opens `menu`: the one naming it in aria-controls, else the one just before it. */
  const buttonOf = (menu) =>
    (menu.id && row.querySelector(`[aria-controls="${menu.id}"]`)) ||
    (menu.previousElementSibling?.matches('button') ? menu.previousElementSibling : menu.parentElement?.querySelector('button'));

  const place = (menu) => {
    if (menu.hidden || getComputedStyle(menu).position !== 'fixed') return;
    const btn = buttonOf(menu);
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    menu.style.right = 'auto'; // menus meant to hang from the right (Präsentationen's play menu) too
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  };
  const placeOpen = () => { for (const m of row.querySelectorAll('.popmenu:not([hidden])')) place(m); };

  // Menus open by losing `hidden`; Modellieren builds its menus later, so watch the whole row.
  new MutationObserver((changes) => {
    for (const c of changes) if (c.target.classList?.contains('popmenu') && !c.target.hidden) place(c.target);
  }).observe(row, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  row.addEventListener('scroll', placeOpen, { passive: true });
  addEventListener('resize', placeOpen);
}
