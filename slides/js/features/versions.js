/** "Datei → Versionen …": earlier states of the presentation, kept about once an hour. */
import { txt, LOCALE } from '../../../shared/lang.js';
import { createPresentation, getPresentation, getVersion, listVersions, savePresentation } from '../store.js';
import { dialog, el } from '../../../tables/js/ui.js';

const when = (sqlUtc) =>
  new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleString(LOCALE, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export async function openVersions(editor) {
  if (editor.docId === null) return;
  await editor.flush();
  const list = el('ul', { class: 'ver-list' }, el('li', { class: 'tdlg-hint' }, txt('Wird geladen …')));
  const err = el('p', { class: 'home-error', role: 'alert' });
  const { close } = dialog(txt('Versionen'), [
    el('p', { class: 'tdlg-hint' }, txt('Beim Speichern wird höchstens einmal pro Stunde der vorige Stand aufbewahrt, 60 Tage lang.')),
    list,
    err,
  ], [{ label: txt('Schließen'), primary: true }], { wide: true, onclose: () => editor.stage.focus({ preventScroll: true }) });
  const id = editor.docId;
  let rows;
  try {
    rows = await listVersions(id);
  } catch (e) {
    list.replaceChildren();
    err.textContent = e.message;
    return;
  }
  if (!rows.length) return list.replaceChildren(el('li', { class: 'tdlg-hint' }, txt('Noch keine früheren Versionen. Die erste entsteht beim nächsten Speichern nach einer Stunde.')));
  const act = async (v, how) => {
    err.textContent = '';
    try {
      const full = await getVersion(id, v.id);
      if (how === 'copy') {
        const meta = await createPresentation(txt`${editor.name} (Stand ${when(v.saved_at)})`.slice(0, 120), full.data);
        close();
        location.hash = '#' + meta.id;
        return;
      }
      if (!confirm(txt`Die Präsentation auf den Stand vom ${when(v.saved_at)} zurücksetzen?\n\nDer jetzige Stand bleibt als Version erhalten.`)) return;
      await saveVersion(editor, id, full.data);
      close();
    } catch (e) {
      err.textContent = e.status === 409 ? txt('Inzwischen wurde in einem anderen Fenster gespeichert. Bitte die Seite neu laden und es noch einmal versuchen.') : e.message;
    }
  };
  list.replaceChildren(...rows.map((v) => el('li', {},
    el('span', { class: 'ver-text' }, el('b', {}, when(v.saved_at))),
    el('button', { type: 'button', class: 'pill', onclick: () => act(v, 'copy') }, txt('Als Kopie öffnen')),
    el('button', { type: 'button', class: 'pill', onclick: () => act(v, 'restore') }, txt('Wiederherstellen')))));
}

async function saveVersion(editor, id, data) {
  await savePresentation(id, { name: editor.name, data, version: editor.version, snapshot: true });
  editor.open(await getPresentation(id));
  editor.onSaved(txt('Version wiederhergestellt'));
}
