import test from 'node:test';
import assert from 'node:assert/strict';
import { separate, sound, spectrum } from '../js/separate.js';

const SEG = 343980, SIZE = 4 * 2048 * 336;
const wave = Float32Array.from({ length: 2 * SEG }, (_, i) => (i < SEG ? Math.sin(i * 0.03) : 0.5 * Math.sin(i * 0.011)));

test('a sound turned into a spectrum and back is the same sound', () => {
  const spectra = new Float32Array(6 * SIZE);
  spectra.set(spectrum(wave), 4 * SIZE); // as the guitar
  const back = sound(['guitar'], spectra, new Float32Array(12 * SEG));
  for (let i = 5000; i < 2 * SEG; i += 997) if (i % SEG > 5000 && i % SEG < SEG - 5000) assert.ok(Math.abs(back[i] - wave[i]) < 1e-3, `sample ${i}`);
  assert.equal(sound(['piano'], spectra, new Float32Array(12 * SEG)).some((v) => v), false);
});

test('results that do not add up to the song are done again another way', async () => {
  const L = wave.slice(0, 50000), R = wave.slice(SEG, SEG + 50000);
  let broken = true, asked = 0;
  const run = async (_, { mix: [x] }) => {
    const waves = new Float32Array(12 * SEG);
    waves.set(broken ? x.map(() => NaN) : x, 4 * 2 * SEG);
    return { waves, spectra: new Float32Array(6 * SIZE) };
  };
  const [[left]] = await separate([L, R], [['guitar']], run, undefined, () => { asked++; broken = false; return true; });
  assert.equal(asked, 1);
  assert.ok(left.every((v) => Number.isFinite(v)) && Math.abs(left[20000] - L[20000]) < 0.02);
});

test('a song longer than one piece comes back at the same level all the way through', async () => {
  const n = 2.2 * SEG | 0, L = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.03)), R = L.slice();
  const run = async (_, { mix: [x] }) => { const waves = new Float32Array(12 * SEG); waves.set(x, 4 * 2 * SEG); return { waves, spectra: new Float32Array(6 * SIZE) }; };
  const [[left], [mono], loud, none] = await separate([L, R], [['guitar'], { names: ['guitar'], mono: true }, { names: ['guitar', 'piano'], power: true }, { names: ['piano'], power: true }], run);
  assert.ok(loud > 0 && none === 0);
  for (let i = 0; i < n; i += 991) assert.ok(Math.abs(left[i] - L[i]) < 1e-3 && Math.abs(mono[i] - L[i]) < 1e-3, `sample ${i}`);
});
