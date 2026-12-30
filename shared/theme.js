// Light/dark mode for all pages of the suite.
// The choice is 'auto' (follow the phone), 'light' or 'dark', saved per device.
// Loaded in <head> before the stylesheet so the page never flashes the wrong colors.
// The CSS reads <html data-theme="light|dark">.
(() => {
  // An English page stays hidden until lang.js has translated its texts (at most 4 seconds).
  try {
    const l = localStorage.getItem('gbof.lang');
    if (l === 'en' || (l !== 'de' && !/^de\b/i.test(navigator.language))) {
      const root = document.documentElement;
      root.classList.add('wait');
      setTimeout(() => root.classList.remove('wait'), 4000);
    }
  } catch { /* private window */ }

  const KEY = 'gbof.theme';
  const COLORS = { light: '#eef1f8', dark: '#10182e' };
  const system = matchMedia('(prefers-color-scheme: dark)');

  const get = () => {
    try {
      const v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'auto';
    } catch { return 'auto'; }
  };

  const apply = () => {
    const pref = get();
    const mode = pref === 'auto' ? (system.matches ? 'dark' : 'light') : pref;
    document.documentElement.dataset.theme = mode;
    // Browser/status bar color: one value for every theme-color tag.
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      m.removeAttribute('media');
      m.content = COLORS[mode];
    });
  };

  window.appTheme = {
    get,
    set(pref) {
      try {
        if (pref === 'light' || pref === 'dark') localStorage.setItem(KEY, pref);
        else localStorage.removeItem(KEY);
      } catch { /* private mode: applies until reload */ }
      apply();
      window.dispatchEvent(new CustomEvent('themechange', { detail: get() }));
    },
  };

  system.addEventListener('change', apply);
  // Another window changed it.
  window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) apply(); });
  apply();
  // The meta tags come before this script, but be safe if one is added later.
  document.addEventListener('DOMContentLoaded', apply);
})();
