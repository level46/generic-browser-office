/**
 * Folienmaster: once for the whole deck – title and text font, a footer line, slide numbers,
 * the date, and a logo in a corner (not on the title slide if wanted).
 */
import { txt } from '../../../shared/lang.js';
import { uploadImage } from '../store.js';
import { prepareImage } from '../editor.js';
import { FONTS } from '../../../tables/js/fonts.js';
import { dialog, el, row, select } from '../../../tables/js/ui.js';

export const master = {
  openMaster() {
    const m = { ...(this.deck.master ?? {}) };
    const fonts = [['', txt('Wie im Design')], ...Object.keys(FONTS).map((f) => [f, f])];
    const titleFont = select({ 'aria-label': txt('Schrift der Titel') }, fonts, m.titleFont ?? '');
    const font = select({ 'aria-label': txt('Schrift der Texte') }, fonts, m.font ?? '');
    const footer = el('input', { value: m.footer ?? '', maxlength: '200', placeholder: txt('z. B. Ruderverein · Sommer 2027'), 'aria-label': txt('Fußzeile') });
    const num = el('input', { type: 'checkbox', checked: !!m.num });
    const date = el('input', { type: 'checkbox', checked: !!m.date });
    const skip = el('input', { type: 'checkbox', checked: !!m.skipFirst });
    const corner = select({ 'aria-label': txt('Ecke') }, [['tl', txt('Oben links')], ['tr', txt('Oben rechts')], ['bl', txt('Unten links')], ['br', txt('Unten rechts')]], m.logo?.corner ?? 'tr');
    const size = el('input', { type: 'range', min: '40', max: '400', value: String(m.logo?.size ?? 120), 'aria-label': txt('Größe des Logos') });
    let logo = m.logo?.src ?? '';
    const logoInfo = el('span', { class: 'tdlg-hint' }, logo ? txt('Logo gewählt') : txt('Kein Logo'));
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true });
    file.onchange = async () => {
      const f = file.files[0];
      const bmp = f && (await createImageBitmap(f).catch(() => null));
      if (!bmp) return;
      logoInfo.textContent = txt('Wird hinzugefügt …');
      try {
        logo = await uploadImage(await prepareImage(f, bmp));
        logoInfo.textContent = txt('Logo gewählt');
      } catch (err) {
        logoInfo.textContent = err.message;
      }
    };
    dialog(txt('Folienmaster'), [
      el('p', { class: 'tdlg-hint' }, txt('Gilt für alle Folien. Schriften, die eine Folie selbst gesetzt hat, bleiben.')),
      row(txt('Schrift der Titel'), titleFont),
      row(txt('Schrift der Texte'), font),
      row(txt('Fußzeile'), footer),
      el('label', { class: 'tdlg-check' }, num, txt('Foliennummer')),
      el('label', { class: 'tdlg-check' }, date, txt('Datum')),
      el('label', { class: 'tdlg-check' }, skip, txt('Nicht auf der ersten Folie')),
      el('h3', {}, 'Logo'),
      el('div', { class: 'tdlg-row' }, el('span', {}, logoInfo), el('span', { class: 'pic-frame' },
        el('button', { type: 'button', class: 'pill', onclick: () => file.click() }, txt('Bild wählen …')),
        el('button', { type: 'button', class: 'pill', onclick: () => {
          logo = '';
          logoInfo.textContent = txt('Kein Logo');
        } }, txt('Entfernen')))),
      row(txt('Ecke'), corner),
      row(txt('Größe'), size),
      file,
    ], [
      { label: txt('Abbrechen') },
      {
        label: txt('Übernehmen'),
        primary: true,
        onclick: () => {
          const out = {};
          if (titleFont.value) out.titleFont = titleFont.value;
          if (font.value) out.font = font.value;
          if (footer.value.trim()) out.footer = footer.value.trim();
          if (num.checked) out.num = true;
          if (date.checked) out.date = true;
          if (skip.checked) out.skipFirst = true;
          if (logo) out.logo = { src: logo, corner: corner.value, size: Number(size.value) };
          this.mutateDeck(() => {
            if (Object.keys(out).length) this.deck.master = out;
            else delete this.deck.master;
          });
        },
      },
    ], { wide: true, onclose: () => this.stage.focus({ preventScroll: true }) });
  },
};
