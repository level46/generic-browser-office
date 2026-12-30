// Filme: the movement the "Verwandeln" transition finds between two pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findFlow } from '../../films/js/morph.js';

const W = 96, H = 54;
const picture = (cx, cy, light = 0) => Float32Array.from({ length: W * H }, (_, i) => {
  const x = i % W, y = Math.floor(i / W);
  return 40 + light + 170 * Math.exp(-(((x - cx) / 9) ** 2) - ((y - cy) / 9) ** 2);
});

test('equal pictures do not move', () => {
  const { u, v } = findFlow(picture(48, 27), picture(48, 27), W, H);
  assert.ok([...u, ...v].every((k) => Math.abs(k) < 1e-3));
});

test('a thing that moved is followed, also when the light changed', () => {
  for (const [dx, dy, light] of [[6, 0, 0], [-10, 4, 0], [8, -3, 30]]) {
    const { u, v } = findFlow(picture(48 - dx / 2, 27 - dy / 2), picture(48 + dx / 2, 27 + dy / 2, light), W, H);
    const i = 27 * W + 48;
    assert.ok(Math.abs(u[i] - dx) < 1.5 && Math.abs(v[i] - dy) < 1.5, `${dx},${dy} → ${u[i].toFixed(2)},${v[i].toFixed(2)}`);
  }
});

test('flat and unlike pictures give sane numbers', () => {
  const noise = Float32Array.from({ length: W * H }, (_, i) => (i * 7919) % 256);
  for (const [a, b] of [[new Float32Array(W * H), picture(20, 20)], [noise, picture(70, 30)]]) {
    const { u, v } = findFlow(a, b, W, H);
    assert.ok([...u, ...v].every((k) => Number.isFinite(k) && Math.abs(k) <= H * 0.3 + 1e-3));
  }
});
