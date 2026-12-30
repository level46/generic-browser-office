/**
 * On touch screens a dialog must not put the cursor into its first text field when it opens: that
 * pops up the on-screen keyboard, which covers half the dialog before anyone wants to type.
 * Browsers focus the first field of a modal dialog by themselves, and the apps often focus or
 * select a field right after opening one, so this is done once for every app:
 *   - a dialog opening (showModal or show) gets the `autofocus` attribute, so the browser focuses
 *     the dialog itself instead of its first field;
 *   - for a moment after it opens, focus() and select() on a text field inside it do nothing.
 * Tapping a field still opens the keyboard. With a mouse and keyboard nothing changes.
 * Loaded as a plain script in <head>, before the apps' own scripts.
 */
(() => {
  const touch = matchMedia('(pointer: coarse)');
  const TYPING = /^(text|search|email|url|tel|password|number|date|time|datetime-local|month|week)$/;
  const typing = (el) =>
    el instanceof HTMLTextAreaElement || el.isContentEditable ||
    (el instanceof HTMLInputElement && TYPING.test(el.type || 'text'));
  let quietUntil = 0;
  let quietIn = null;
  const focus = HTMLElement.prototype.focus;

  for (const name of ['showModal', 'show']) {
    const open = HTMLDialogElement.prototype[name];
    HTMLDialogElement.prototype[name] = function (...args) {
      if (touch.matches) {
        if (!this.hasAttribute('autofocus')) this.setAttribute('autofocus', '');
        if (!this.hasAttribute('tabindex')) this.tabIndex = -1; // the dialog itself can hold the focus
        quietIn = this;
        quietUntil = performance.now() + 600;
      }
      const out = open.apply(this, args);
      // Not every browser honours `autofocus` on the dialog: take the focus back from a text field.
      const a = document.activeElement;
      if (touch.matches && a && a !== this && this.contains(a) && typing(a)) {
        a.blur();
        focus.call(this, { preventScroll: true });
      }
      return out;
    };
  }

  const quiet = (el) => touch.matches && quietIn && performance.now() < quietUntil && quietIn.contains(el) && typing(el);
  HTMLElement.prototype.focus = function (...args) {
    if (quiet(this)) return;
    return focus.apply(this, args);
  };
  for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) {
    const select = proto.select;
    proto.select = function (...args) {
      if (quiet(this)) return;
      return select.apply(this, args);
    };
  }
})();
