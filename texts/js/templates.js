/** Templates for a new text: what they start with (HTML and, if any, header/footer). */
import { txt, txh, LOCALE } from '../../shared/lang.js';


const date = () => new Date().toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });

export const TEMPLATES = [
  { id: 'empty', name: txt('Leerer Text'), hint: txt('Ein weißes Blatt'), make: () => ({ html: '<p><br></p>' }) },
  {
    id: 'letter',
    name: txt('Brief'),
    hint: txt('Absender, Anschrift, Betreff'),
    make: () => ({
      html:
        txh('<p><span style="font-size: 8pt">Vorname Nachname · Straße 1 · 12345 Ort</span></p><p><br></p>') +
        txh('<p>Firma oder Name<br>Straße Hausnummer<br>PLZ Ort</p><p><br></p>') +
        txh`<p style="text-align: right">Ort, ${date()}</p><p><br></p>` +
        txh('<p><b>Betreff</b></p><p><br></p>') +
        txh('<p>Sehr geehrte Damen und Herren,</p>') +
        txh('<p>hier steht der Text des Briefs.</p><p><br></p>') +
        txh('<p>Mit freundlichen Grüßen</p><p><br></p><p><br></p><p>Vorname Nachname</p>'),
    }),
  },
  {
    id: 'invite',
    name: txt('Einladung'),
    hint: txt('Geburtstag, Feier, Treffen'),
    make: () => ({
      html:
        txh('<p class="title" style="text-align: center">Einladung</p>') +
        txh('<p class="subtitle" style="text-align: center">zu meinem Geburtstag</p><p><br></p>') +
        txh('<p style="text-align: center">Liebe …,</p>') +
        txh('<p style="text-align: center">ich möchte mit dir feiern und lade dich herzlich ein!</p><p><br></p>') +
        txh('<p style="text-align: center"><b>Wann:</b> Samstag, … um … Uhr</p>') +
        txh('<p style="text-align: center"><b>Wo:</b> …</p>') +
        txh('<p style="text-align: center"><b>Bitte mitbringen:</b> …</p><p><br></p>') +
        txh('<p style="text-align: center">Sag bitte bis … Bescheid, ob du kommst.</p>') +
        txh('<p style="text-align: center">Ich freue mich auf dich! 🎉</p>'),
    }),
  },
  {
    id: 'recipe',
    name: txt('Rezept'),
    hint: txt('Zutaten zum Abhaken, Schritte'),
    make: () => ({
      html:
        txh('<p class="title">Rezeptname</p><p class="subtitle">für 4 Personen · 30 Minuten</p>') +
        txh('<h2>Zutaten</h2><ul class="checklist"><li>500 g …</li><li>2 …</li><li>1 Prise Salz</li></ul>') +
        txh('<h2>Zubereitung</h2><ol><li>…</li><li>…</li><li>…</li></ol>') +
        txh('<h2>Tipps</h2><p>…</p>'),
    }),
  },
  {
    id: 'excuse',
    name: txt('Entschuldigung'),
    hint: txt('Für die Schule'),
    make: () => ({
      html:
        txh('<p>Vorname Nachname<br>Straße 1<br>12345 Ort</p><p><br></p>') +
        txh`<p style="text-align: right">Ort, ${date()}</p><p><br></p>` +
        txh('<p><b>Entschuldigung</b></p><p><br></p>') +
        txh('<p>Sehr geehrte Frau …, sehr geehrter Herr …,</p>') +
        txh('<p>mein Kind … aus der Klasse … konnte am … wegen Krankheit nicht am Unterricht teilnehmen. Ich bitte, das Fehlen zu entschuldigen.</p><p><br></p>') +
        txh('<p>Mit freundlichen Grüßen</p><p><br></p><p><br></p><p>______________________________</p>') +
        txh('<p><span style="font-size: 9pt">Unterschrift einer oder eines Erziehungsberechtigten</span></p>'),
    }),
  },
  {
    id: 'minutes',
    name: txt('Familienrat'),
    hint: txt('Themen, Beschlüsse, Aufgaben'),
    make: () => ({
      html:
        txh('<p class="title">Familienrat</p>') +
        txh`<p class="subtitle">${date()} · Dabei: …</p>` +
        txh('<h2>Themen</h2><ol><li>…</li><li>…</li></ol>') +
        txh('<h2>Beschlüsse</h2><ul><li>…</li></ul>') +
        txh('<h2>Aufgaben</h2><ul class="checklist"><li>… (wer, bis wann)</li><li>…</li></ul>') +
        txh('<h2>Nächstes Treffen</h2><p>…</p>'),
      hf: { head: '', foot: txt('Familienrat · Seite {Seite} von {Seiten}'), headAlign: 'center', footAlign: 'center', skipFirst: false },
    }),
  },
];
