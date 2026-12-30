// Filme: the movie as data – places, transitions, loudness and the edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../films/js/timeline.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
/** Three clips of 4, 6 and 2 seconds. */
function movie() {
  const p = T.emptyMovie(1920, 1080);
  p.media = [{ id: 'v1', kind: 'video', dur: 10, w: 1920, h: 1080 }, { id: 'i1', kind: 'image', dur: 0, w: 800, h: 600 }, { id: 's1', kind: 'audio', dur: 30 }];
  const clip = (id, media, a, b) => ({ ...T.newClip(p.media.find((m) => m.id === media)), id, in: a, out: b });
  p.clips = [clip('a', 'v1', 0, 4), clip('b', 'v1', 2, 8), clip('c', 'i1', 0, 2)];
  return p;
}

test('clips follow each other; a transition overlaps them', () => {
  const p = movie();
  assert.deepEqual(T.layout(p).map((e) => [e.start, e.end]), [[0, 4], [4, 10], [10, 12]]);
  p.clips[1].trans = { type: 'fade', dur: 1 };
  assert.deepEqual(T.layout(p).map((e) => [e.start, e.end]), [[0, 4], [3, 9], [9, 11]]);
  assert.equal(T.duration(p), 11);
  // Never more than half of the shorter clip; the first clip has nothing to fade from.
  p.clips[2].trans = { type: 'wipe', dur: 5 };
  p.clips[0].trans = { type: 'fade', dur: 1 };
  assert.deepEqual(T.layout(p).map((e) => e.tin), [0, 1, 1]);
  assert.equal(T.duration(T.emptyMovie()), 0);
});

test('what is on screen at a moment', () => {
  const p = movie();
  p.clips[1].trans = { type: 'slide', dur: 2 };
  const lay = T.layout(p);
  assert.equal(T.at(lay, 0).a.clip.id, 'a');
  const mid = T.at(lay, 3);
  assert.deepEqual([mid.a.clip.id, mid.b.clip.id, mid.type], ['a', 'b', 'slide']);
  near(mid.mix, 0.5);
  assert.equal(T.at(lay, 4).b, null);
  assert.equal(T.at(lay, 99).a.clip.id, 'c');
  assert.equal(T.at([], 0), null);
});

test('loudness: equal-power cross-fade, music fades and ends with the movie', () => {
  const p = movie();
  p.clips[1].trans = { type: 'fade', dur: 2 };
  const [a, b] = T.layout(p);
  near(T.clipGain(a, 1), 1);
  near(T.clipGain(a, 3) ** 2 + T.clipGain(b, 3) ** 2, 1);
  assert.equal(T.clipGain(a, 5), 0);
  const m = { start: 1, in: 0, out: 30, vol: 0.5, fadeIn: 2, fadeOut: 2 };
  near(T.musicGain(m, 2, 10), 0.25);
  near(T.musicGain(m, 5, 10), 0.5);
  near(T.musicGain(m, 9, 10), 0.25);
  assert.equal(T.musicGain(m, 10.5, 10), 0);
  assert.equal(T.musicGain(m, 0.5, 10), 0);
});

test('splitting keeps every moment of the source', () => {
  const p = movie();
  const second = T.splitAt(p, 6.5);
  assert.deepEqual(p.clips.map((c) => [c.media, c.in, c.out]), [['v1', 0, 4], ['v1', 2, 4.5], ['v1', 4.5, 8], ['i1', 0, 2]]);
  assert.equal(p.clips[2], second);
  assert.equal(T.duration(p), 12);
  assert.equal(T.splitAt(p, 4.02), null);
  assert.equal(T.splitAt(p, 50), null);
  p.music = [{ ...T.newMusic(p.media[2], 2), id: 'm' }];
  const m = T.splitMusic(p, 'm', 7);
  assert.deepEqual([p.music[0].out, p.music[0].fadeOut, m.start, m.in, m.out, m.fadeOut], [5, 0, 7, 5, 30, 2]);
});

test('trimming stays inside the file', () => {
  const p = movie();
  T.trim(p, p.clips[1], 'in', -3);
  T.trim(p, p.clips[1], 'out', 50);
  assert.deepEqual([p.clips[1].in, p.clips[1].out], [0, 10]);
  T.trim(p, p.clips[1], 'in', 20);
  near(p.clips[1].in, 10 - T.MIN_CLIP);
  T.trim(p, p.clips[2], 'out', 60); // a photo can stay as long as you like
  assert.equal(p.clips[2].out, 60);
});

test('moving, copying, removing, and files nobody uses', () => {
  const p = movie();
  const order = () => p.clips.map((c) => c.id).join('');
  assert.ok(T.moveClip(p, 'c', 0));
  assert.equal(order(), 'cab');
  assert.equal(T.moveClip(p, 'b', 9), false);
  assert.equal(T.usedMedia(p).length, 2);
  const copy = T.duplicateItem(p, 'c');
  assert.equal(p.clips[1], copy);
  assert.notEqual(copy.id, 'c');
  T.removeItem(p, 'c');
  T.removeItem(p, copy.id);
  assert.deepEqual(T.usedMedia(p).map((m) => m.id), ['v1']);
  assert.equal(T.removeItem(p, 'nope'), false);
});

test('file names', () => {
  for (const [a, b] of [['Urlaub an der Ostsee', 'Urlaub an der Ostsee'], [' Oma: 80/2 ? ', 'Oma- 80-2 -'], ['Film.MP4', 'Film'], ['Teil 1.5', 'Teil 1.5'], ['..', 'Film'], ['', 'Film'], ['.mov', 'Film']]) assert.equal(T.fileName(a), b);
  assert.equal(T.fileName('x'.repeat(300)).length, 120);
});

test('titles, export size, frame rate and time text', () => {
  const t = { ...T.newTitle(2, 3), id: 't' };
  assert.equal(T.titlesAt({ titles: [t] }, 1.9).length, 0);
  assert.equal(T.titlesAt({ titles: [t] }, 2).length, 1);
  assert.equal(T.titleAlpha(t, 2), 0);
  assert.equal(T.titleAlpha(t, 3.5), 1);
  assert.deepEqual(T.outputSize({ w: 1080, h: 1920 }, 720), { w: 720, h: 1280 });
  assert.deepEqual(T.outputSize({ w: 1080, h: 1920 }, 480), { w: 480, h: 854 });
  assert.equal(T.autoFps([29.97]), 30);
  assert.equal(T.autoFps([23.976, 59.94]), 60);
  assert.equal(T.autoFps([240]), 60);
  assert.equal(T.autoFps([]), 30);
  assert.equal(T.fmtTime(83.45), '1:23,4');
  assert.equal(T.fmtTime(3723, false), '1:02:03');
});

test('a clip fades in and out, picture and sound; not where a transition joins it', () => {
  const p = movie();
  const b = p.clips[1];
  b.fadeIn = 2; b.fadeOut = 1;
  let e = T.layout(p)[1]; // 4 … 10
  assert.deepEqual([4, 5, 7, 9.5, 10].map((t) => T.clipFade(e, t)), [0, 0.5, 1, 0.5, 0]);
  near(T.clipGain(e, 5), 0.5);
  // Longer than the clip: both share it.
  b.fadeIn = 12; b.fadeOut = 6;
  near(T.clipFade(e, 8), 1);
  near(T.clipFade(e, 6), 0.5);
  b.trans = { type: 'morph', dur: 1 };
  e = T.layout(p)[1];
  assert.equal(T.clipFade(e, e.start), 1);
  // Older movies have no fades.
  delete b.fadeIn; delete b.fadeOut;
  assert.equal(T.clipFade(e, e.end), 1);
});

test('splitting leaves the fades at the outer ends', () => {
  const p = movie();
  Object.assign(p.clips[1], { fadeIn: 1, fadeOut: 2 });
  const second = T.splitAt(p, 7);
  assert.deepEqual([p.clips[1].fadeIn, p.clips[1].fadeOut, second.fadeIn, second.fadeOut], [1, 0, 0, 2]);
});
