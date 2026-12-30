/**
 * The "Animationen" panel beside the slide: the slide's transition, its elements' entrance
 * animations in click order, advancing on its own after some seconds, and music for the
 * whole show.
 */
import { txt } from '../../../shared/lang.js';
import { ANIMS, DIRS, TRANSITIONS, nextStep } from '../deck.js';
import { uploadImage } from '../store.js';
import { el, select as selectEl } from '../../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const SPEEDS = [['300', txt('Schnell')], ['600', txt('Mittel')], ['1100', txt('Langsam')]];
const labelOf = (e) => {
  const t = (e.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const kind = { text: 'Text', shape: txt('Form'), image: txt('Bild'), table: txt('Tabelle'), chart: txt('Diagramm'), media: e.media === 'audio' ? txt('Ton') : 'Video' }[e.type];
  return t ? `${kind}: ${t.slice(0, 28)}${t.length > 28 ? '…' : ''}` : kind;
};

export const motion = {
  toggleMotion(on = $('motion').hidden) {
    $('motion').hidden = !on;
    document.body.classList.toggle('motion-open', on);
    this.showAnimBadges = on;
    this.renderMotion();
    this.drawSelection();
    this.layout();
  },

  renderMotion() {
    const box = $('motion-body');
    if (!box || $('motion').hidden) return;
    const s = this.slide;
    const deck = this.deck;
    const sec = (title, ...kids) => el('section', { class: 'mo-sec' }, el('h3', {}, title), ...kids);

    // Transition
    const trans = selectEl({ 'aria-label': txt('Übergang') }, Object.entries(TRANSITIONS), s.trans?.type ?? 'none');
    const speed = selectEl({ 'aria-label': txt('Dauer') }, SPEEDS, String(s.trans?.dur ?? 600));
    const setTrans = (all) => {
      const t = trans.value === 'none' ? undefined : { type: trans.value, dur: Number(speed.value) };
      if (all) this.mutateDeck(() => {
        for (const x of deck.slides) t ? (x.trans = { ...t }) : delete x.trans;
      });
      else this.mutate(() => (t ? (s.trans = t) : delete s.trans));
      this.renderMotion();
    };
    trans.onchange = () => setTrans(false);
    speed.onchange = () => setTrans(false);

    // Advance on its own
    const autoOn = el('input', { type: 'checkbox', checked: s.auto > 0 });
    const autoSec = el('input', { type: 'number', min: '1', max: '600', step: '1', value: String(s.auto ?? deck.auto?.sec ?? 5), 'aria-label': txt('Sekunden') });
    const setAuto = () => this.mutate(() => (autoOn.checked ? (s.auto = Math.max(1, Number(autoSec.value) || 5)) : delete s.auto));
    autoOn.onchange = setAuto;
    autoSec.onchange = () => autoOn.checked && setAuto();
    const deckOn = el('input', { type: 'checkbox', checked: !!deck.auto });
    const deckSec = el('input', { type: 'number', min: '1', max: '600', step: '1', value: String(deck.auto?.sec ?? 5), 'aria-label': txt('Sekunden für alle Folien') });
    const loop = el('input', { type: 'checkbox', checked: !!deck.auto?.loop });
    const setDeckAuto = () => {
      this.checkpoint();
      if (deckOn.checked) deck.auto = { sec: Math.max(1, Number(deckSec.value) || 5), loop: loop.checked };
      else delete deck.auto;
      this.changed(false);
      this.renderMotion();
    };
    deckOn.onchange = setDeckAuto;
    deckSec.onchange = () => deckOn.checked && setDeckAuto();
    loop.onchange = () => deckOn.checked && setDeckAuto();

    // Music
    const musicFile = el('input', { type: 'file', accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,audio/webm', hidden: true });
    musicFile.onchange = async () => {
      const f = musicFile.files[0];
      if (!f) return;
      this.pending++;
      this.onSaved(txt`„${f.name}“ wird hinzugefügt …`);
      try {
        const src = await uploadImage(f);
        this.checkpoint();
        deck.music = { src, name: f.name.slice(0, 120) };
        this.changed(false);
        this.onSaved(txt('Hinzugefügt'));
      } catch (err) {
        alert(txt`Die Musik konnte nicht gespeichert werden: ${err.message}`);
      } finally {
        this.pending--;
        this.renderMotion();
      }
    };

    // Animations of this slide, by click
    const animated = s.els.filter((e) => e.anim).sort((a, b) => a.anim.step - b.anim.step);
    const list = el('ol', { class: 'mo-list' }, ...animated.map((e) => el('li', { class: this.selection().includes(e) ? 'on' : '' },
      el('button', { type: 'button', class: 'mo-step', title: txt('Klick, mit dem es erscheint'), onclick: () => this.select(e.id) }, String(e.anim.step)),
      el('span', { class: 'mo-what', onclick: () => this.select(e.id) }, labelOf(e), el('small', {}, `${ANIMS[e.anim.type]}${e.anim.dir ? ` ${DIRS[e.anim.dir]}` : ''}`)),
      el('button', { type: 'button', class: 'cg-btn', title: txt('Früher'), onclick: () => this.mutate(() => (e.anim.step = Math.max(1, e.anim.step - 1))) }, '↑'),
      el('button', { type: 'button', class: 'cg-btn', title: txt('Später'), onclick: () => this.mutate(() => (e.anim.step += 1)) }, '↓'),
      el('button', { type: 'button', class: 'cg-btn', title: txt('Animation entfernen'), onclick: () => this.mutate(() => delete e.anim) }, '×'))));

    const sel = this.selection();
    const cur = sel.length === 1 ? sel[0].anim : null;
    const type = selectEl({ 'aria-label': 'Animation' }, [['', txt('Keine')], ...Object.entries(ANIMS)], cur?.type ?? '');
    const dir = selectEl({ 'aria-label': txt('Richtung') }, Object.entries(DIRS), cur?.dir ?? 'up');
    dir.hidden = type.value !== 'fly';
    const setAnim = () => {
      dir.hidden = type.value !== 'fly';
      this.mutate(() => {
        const step = nextStep(s);
        for (const e of sel) {
          if (!type.value) delete e.anim;
          else e.anim = { type: type.value, step: e.anim?.step ?? step, ...(type.value === 'fly' ? { dir: dir.value } : {}) };
        }
      });
      this.renderMotion();
    };
    type.onchange = setAnim;
    dir.onchange = setAnim;

    box.replaceChildren(
      sec(txt('Übergang zu dieser Folie'),
        el('div', { class: 'mo-row' }, trans, speed),
        el('button', { type: 'button', class: 'link-btn', onclick: () => setTrans(true) }, txt('Für alle Folien übernehmen'))),
      sec('Animation',
        sel.length ? el('div', { class: 'mo-row' }, type, dir) : el('p', { class: 'mo-hint' }, txt('Wähle ein Element auf der Folie, um es erscheinen zu lassen.')),
        animated.length ? list : el('p', { class: 'mo-hint' }, txt('Noch keine Animationen. Elemente mit derselben Zahl erscheinen zusammen.'))),
      sec(txt('Weiter ohne Klick'),
        el('label', { class: 'tdlg-check' }, autoOn, txt('Diese Folie nach'), autoSec, 's'),
        el('label', { class: 'tdlg-check' }, deckOn, txt('Alle Folien nach'), deckSec, 's'),
        el('label', { class: 'tdlg-check' }, loop, txt('Am Ende von vorn (Endlos-Schau)'))),
      sec(txt('Musik zur Vorführung'),
        deck.music
          ? el('div', { class: 'mo-row' }, el('span', { class: 'mo-what' }, `♪ ${deck.music.name || txt('Musik')}`), el('button', { type: 'button', class: 'cg-btn', title: txt('Musik entfernen'), onclick: () => {
            this.checkpoint();
            delete deck.music;
            this.changed(false);
            this.renderMotion();
          } }, '×'))
          : el('button', { type: 'button', class: 'pill', onclick: () => musicFile.click() }, txt('Musik wählen …')),
        musicFile,
        el('p', { class: 'mo-hint' }, txt('Läuft vom Start bis zum Ende der Vorführung (MP3, M4A, OGG, WAV).'))),
    );
  },
};
