import test from 'node:test';
import assert from 'node:assert/strict';
import { findAlone, spectrum } from '../js/guitarsplit.js';

const n = 700000, L = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.03)), R = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i * 0.011 + 1));
const keep = (share) => async (_, { spec: [s] }) => ({ guitar: Float32Array.from(s, (_v, i) => (i % 2 ? 0 : share)) });

test('a mask that keeps everything gives the song back, over every join between pieces', async () => {
  const [l, r] = await findAlone([L, R], 'guitar', keep(1));
  for (let i = 0; i < n; i += 97) assert.ok(Math.abs(l[i] - L[i]) < 1e-3 && Math.abs(r[i] - R[i]) < 1e-3, `sample ${i}`);
});

test('a mask can turn a sound: a quarter turn makes a sine a cosine', async () => {
  const quarter = async (_, { spec: [s] }) => ({ guitar: Float32Array.from(s, (_v, i) => i % 2) }); // times i
  const [l] = await findAlone([L.slice(0, 200000), R.slice(0, 200000)], 'guitar', quarter);
  for (let i = 5000; i < 190000; i += 997) assert.ok(Math.abs(l[i] - Math.cos(i * 0.03)) < 0.01, `sample ${i}`);
});

test('it stops when it is told to', async () => {
  let pieces = 0;
  assert.equal(await findAlone([L, R], 'guitar', keep(1), () => { pieces++; return false; }), null);
  assert.equal(pieces, 1);
});

test('the spectrum is laid out as the model wants it: time, pitch, then left and right', () => {
  const x = new Float32Array(2 * 264600);
  for (let i = 0; i < 264600; i++) x[i] = Math.cos((2 * Math.PI * 50 * i) / 2048); // left only, in the middle of pitch 50
  const s = spectrum(x), at = (100 * 1025 + 50) * 4;
  assert.ok(Math.hypot(s[at], s[at + 1]) > 500 && Math.hypot(s[at + 2], s[at + 3]) < 0.01);
});

test('it can say how strong the guitar and the piano are together', async () => {
  const both = async (_, { spec: [s] }, wanted) => Object.fromEntries(wanted.map((name) => [name, Float32Array.from(s, (_v, i) => (i % 2 ? 0 : 0.5))]));
  const x = [L.slice(0, 200000), R.slice(0, 200000)], also = { name: 'piano', power: 0 };
  await findAlone(x, 'guitar', both, undefined, undefined, also);
  const whole = x[0].reduce((sum, v, i) => sum + (v + x[1][i]) ** 2, 0);
  assert.ok(Math.abs(also.power / whole - 1) < 0.01);
});
