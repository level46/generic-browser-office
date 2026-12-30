// Filme: the file formats, written and read back without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aacConfig, codecFrom, readMp4, Mp4Writer } from '../../films/js/mp4.js';
import { readWebm, WebmWriter } from '../../films/js/webm.js';
import { GifWriter, lzw } from '../../films/js/gif.js';
import { decodePcm, resample, toInt16, toStereo, wavHeader } from '../../films/js/pcm.js';

const near = (a, b, e = 1e-3) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);
const AVCC = new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 0, 0]);
const ASC = new Uint8Array([0x11, 0x90]); // AAC, 48 kHz, stereo
const HEAD = new Uint8Array([79, 112, 117, 115, 72, 101, 97, 100, 1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]); // 312 samples of pre-skip
const data = (i, n = 20 + i) => new Uint8Array(n).fill(i + 1);
const slice = async (blob, t, i) => new Uint8Array(await blob.slice(t.table.off[i], t.table.off[i] + t.table.size[i]).arrayBuffer());
/** Boxes of an MP4 at the top: [[type, size]]. */
const boxes = async (blob) => { const d = new DataView(await blob.arrayBuffer()), out = []; for (let o = 0; o < d.byteLength;) { const n = d.getUint32(o); out.push(String.fromCharCode(...[4, 5, 6, 7].map((k) => d.getUint8(o + k)))); o += n; } return out; };

for (const brand of ['mp4', 'mov']) {
  test(`${brand}: pictures (also reordered ones) and sound come back at the same time`, async () => {
    const w = new Mp4Writer(brand);
    const v = w.addVideo({ codec: 'avc1', description: AVCC, w: 1080, h: 1920 });
    const a = w.addAudio({ codec: 'aac', description: ASC, rate: 48000, channels: 2, delay: 2112 });
    a.total = 48000;
    const order = [0, 3, 1, 2, 6, 4, 5]; // as an encoder with B-frames gives them
    order.forEach((n, i) => {
      w.sample(v, data(n), { pts: n / 30, dur: 1 / 30, key: n === 0 });
      for (let k = i * 7; k < i * 7 + 7; k++) w.sample(a, data(k, 9), { dur: 1024 });
    });
    const blob = w.finish();
    assert.deepEqual(await boxes(blob), ['ftyp', 'moov', 'mdat']); // the index in front, for playing while loading
    const [vt, at] = await readMp4(blob);
    assert.deepEqual([vt.kind, vt.codec, vt.w, vt.h, vt.rot, vt.table.n], ['video', 'avc1.640028', 1080, 1920, 0, 7]);
    order.forEach((n, i) => near(vt.table.pts[i], n / 30, 1e-4));
    assert.deepEqual([...vt.table.key], [1, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(await slice(blob, vt, 1), data(3));
    near(vt.dur, 7 / 30);
    assert.deepEqual([at.kind, at.codec, at.rate, at.channels, at.table.n], ['audio', 'mp4a.40.2', 48000, 2, 49]);
    assert.deepEqual([...at.description], [...ASC]);
    near(at.table.pts[0], -2112 / 48000, 1e-4); // the encoder's silence lies before the start
    near(at.dur, 1);
    assert.deepEqual(await slice(blob, at, 40), data(40, 9));
  });
}

test('mov with uncompressed sound, mp4 with Opus', async () => {
  const w = new Mp4Writer('mov');
  const v = w.addVideo({ description: AVCC, w: 64, h: 64 });
  const a = w.addAudio({ codec: 'pcm', rate: 48000, channels: 2 });
  const l = Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i / 20) / 2);
  for (let i = 0; i < 2; i++) { w.sample(a, toInt16(l, l), { dur: 24000 }); w.sample(v, data(i), { pts: i / 2, dur: 0.5 }); }
  const blob = w.finish();
  const t = (await readMp4(blob)).find((x) => x.kind === 'audio');
  assert.equal(t.codec, 'pcm');
  near(t.dur, 1);
  const [left] = decodePcm(await slice(blob, t, 1), 2, t.pcm);
  near(left[100], l[100]);

  const o = new Mp4Writer('mp4');
  const s = o.addAudio({ codec: 'opus', description: HEAD, rate: 48000, channels: 2, delay: 312 });
  for (let i = 0; i < 10; i++) o.sample(s, data(i), { dur: 960 });
  const [ot] = await readMp4(o.finish());
  assert.equal(ot.codec, 'opus');
  near(ot.table.pts[0], -312 / 48000, 1e-4);
});

test('webm: written in the order of time and read back', async () => {
  const w = new WebmWriter();
  const v = w.addVideo({ codec: 'vp9', w: 720, h: 1280 });
  const a = w.addAudio({ rate: 48000, channels: 2, description: HEAD });
  for (let i = 0; i < 90; i++) w.sample(v, data(i % 50), { pts: i / 30, dur: 1 / 30, key: i % 60 === 0 });
  for (let i = 0; i < 150; i++) w.sample(a, data(i % 50, 7), { pts: i / 50, dur: 0.02 });
  const blob = w.finish();
  const tracks = await readWebm(blob);
  const vt = tracks.find((t) => t.kind === 'video'), at = tracks.find((t) => t.kind === 'audio');
  assert.deepEqual([vt.w, vt.h, vt.table.n, at.table.n, at.rate, at.channels, at.codec], [720, 1280, 90, 150, 48000, 2, 'opus']);
  assert.ok(vt.codec.startsWith('vp09'));
  assert.deepEqual([...vt.table.key].flatMap((k, i) => (k ? [i] : [])), [0, 60]);
  near(vt.table.pts[45], 1.5, 2e-3);
  near(at.table.pts[100], 2 - 312 / 48000, 2e-3);
  assert.deepEqual(await slice(blob, vt, 45), data(45));
});

test('other files are not taken for videos', async () => {
  for (const bytes of [new Uint8Array(0), new TextEncoder().encode('kein Video, nur Text und noch mehr Text'), new Uint8Array(200)]) {
    assert.ok(!(await readMp4(new Blob([bytes]))));
    assert.ok(!(await readWebm(new Blob([bytes]))));
  }
});

test('names of the codecs', () => {
  assert.equal(codecFrom('avcC', AVCC), 'avc1.640028');
  // iPhone HEVC: Main 10, level 4.0
  const hvcc = new Uint8Array(23); hvcc.set([1, 0x02, 0x20, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 120]);
  assert.match(codecFrom('hvcC', hvcc), /^hvc1\.2\.4\.L120\.B0$/);
});

test('AAC settings: plain from Chrome, wrapped in an ES descriptor from Safari', () => {
  const safari = new Uint8Array([3, 128, 128, 128, 34, 0, 0, 0, 4, 128, 128, 128, 20, 64, 20, 0, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 128, 128, 128, 2, 17, 144, 6, 128, 128, 128, 1, 2]);
  for (const d of [safari, ASC, null]) assert.deepEqual([...aacConfig(d)], [0x11, 0x90]);
});

/** A small GIF LZW decoder, to check the compression. */
function unlzw(d) {
  const min = d[0], bytes = [];
  for (let o = 1; d[o]; o += d[o] + 1) bytes.push(...d.subarray(o + 1, o + 1 + d[o]));
  let acc = 0, bits = 0, at = 0, size = min + 1, dict = [], prev = null;
  const out = [], clear = 1 << min;
  const reset = () => { dict = Array.from({ length: clear + 2 }, (_, i) => [i]); size = min + 1; prev = null; };
  for (;;) {
    while (bits < size) { acc |= bytes[at++] << bits; bits += 8; }
    const code = acc & ((1 << size) - 1);
    acc >>>= size; bits -= size;
    if (code === clear) { reset(); continue; }
    if (code === clear + 1) return out;
    const e = dict[code] || [...prev, prev[0]];
    for (const v of e) out.push(v);
    if (prev && dict.length < 4096) dict.push([...prev, e[0]]);
    if (dict.length === 1 << size && size < 12) size++;
    prev = e;
  }
}
test('gif: compression is lossless, the time is exact', async () => {
  let r = 7;
  const noise = Uint8Array.from({ length: 30000 }, (_, i) => (i % 3000 < 900 ? 5 : (r = (r * 16807) % 2147483647) & 255));
  assert.deepEqual(unlzw(lzw(noise)), [...noise]);
  const g = new GifWriter(4, 4);
  for (let i = 0; i < 25; i++) g.frame(new Uint8ClampedArray(64).fill(i * 10), 0.08);
  assert.equal(g.clock, 200);
  const out = new Uint8Array(await g.finish().arrayBuffer());
  assert.equal(new TextDecoder().decode(out.subarray(0, 6)), 'GIF89a');
  assert.equal(out.at(-1), 0x3b);
});

test('sound: sample rate, channels, wav', () => {
  const src = Float32Array.from({ length: 44100 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 44100));
  const out = resample(src, 0, 4410, 44100, 48000, 4800); // from 0.1 s on
  for (const i of [0, 1234, 4799]) near(out[i], Math.sin(2 * Math.PI * 1000 * (0.1 + i / 48000)), 0.01);
  const one = Float32Array.of(0.5);
  assert.deepEqual(toStereo([one]), [one, one]);
  assert.equal(toStereo([one, one, one, one, one, one]).length, 2);
  const h = new DataView(wavHeader(400).buffer);
  assert.deepEqual([h.getUint32(4, true), h.getUint32(24, true), h.getUint32(40, true)], [436, 48000, 400]);
});
