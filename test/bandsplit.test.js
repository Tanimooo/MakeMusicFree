import test from 'node:test';
import assert from 'node:assert/strict';
import { SEG, STEMS, spectrum, splitBand } from '../js/bandsplit.js';

const n = 1.7 * SEG | 0, SIZE = 4 * 2049 * 476;
const L = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.03)), R = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i * 0.011 + 1));

test('what goes into one stem comes out of that stem, over every join between pieces', async () => {
  const run = async (_, { spec: [s] }) => { const stems = new Float32Array(4 * SIZE); stems.set(s, STEMS.indexOf('bass') * SIZE); return { stems }; };
  const [[l, r], [rest], [voice], power] = await splitBand([L, R], [['bass'], { names: ['bass', 'other'], mono: true }, { names: ['vocals'], mono: true }, { names: ['bass'], power: true }], run);
  for (let i = 0; i < n; i += 97) {
    assert.ok(Math.abs(l[i] - L[i]) < 1e-3 && Math.abs(r[i] - R[i]) < 1e-3, `sample ${i}`);
    assert.ok(Math.abs(rest[i] - (L[i] + R[i]) / 2) < 1e-3, `middle, sample ${i}`);
  }
  assert.equal(voice.some((v) => v), false);
  assert.ok(power > 0);
});

test('the spectrum is laid out as the model wants it: left and right, then pitch, then time', () => {
  const x = new Float32Array(2 * SEG);
  for (let i = 0; i < SEG; i++) x[i] = Math.cos((2 * Math.PI * 50 * i) / 4096); // left only, in the middle of pitch 50
  const s = spectrum(x), at = 50 * 476 + 100;
  assert.ok(Math.abs(Math.hypot(s[at], s[SIZE / 4 + at]) - 32) < 0.1 && Math.hypot(s[SIZE / 2 + at], s[(3 * SIZE) / 4 + at]) < 0.01);
});
