// Shrinks headings marked with data-fit until they fit their space, so a title
// next to header buttons is never cut off, whatever font, screen width or text
// size the phone uses. The CSS size is the starting (largest) size.
(() => {
  const MIN_PX = 12;

  function fit(el) {
    el.style.fontSize = '';
    let size = parseFloat(getComputedStyle(el).fontSize);
    // scrollWidth includes the part that doesn't fit (the element clips with overflow: hidden).
    while (el.scrollWidth > el.clientWidth + 0.5 && size > MIN_PX) {
      size -= 0.5;
      el.style.fontSize = `${size}px`;
    }
  }

  const fitAll = () => document.querySelectorAll('[data-fit]').forEach(fit);
  let frame;
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fitAll); };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitAll);
  else fitAll();
  // Again once the dot font has loaded (it is wider or narrower than the fallback),
  // and whenever the space changes (rotation, buttons shown or hidden).
  document.fonts?.ready.then(fitAll);
  document.fonts?.addEventListener?.('loadingdone', schedule);
  addEventListener('resize', schedule);
  if ('ResizeObserver' in window) {
    // Watch the header's width only: refitting changes its height, which must not loop.
    const widths = new WeakMap();
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const w = Math.round(e.contentRect.width);
        if (widths.get(e.target) !== w) { widths.set(e.target, w); schedule(); }
      }
    });
    const observe = () => document.querySelectorAll('[data-fit]').forEach((el) => ro.observe(el.closest('header') || el.parentElement));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observe); else observe();
  }
})();
