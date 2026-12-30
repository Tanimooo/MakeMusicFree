// Beat and bar-line tracking with the beat_this model.
import { filteredSpectrogram, hann, melBank } from './dsp.js';

const CHUNK = 1500, BORDER = 6, FPS = 50;

export async function detectBeats(x22, run, progress = () => {}) {
  const nfft = 1024, norm = Math.sqrt(nfft);
  const spec = filteredSpectrogram(x22, {
    nfft, hop: 441, window: hann(nfft), pad: 'reflect', bins: nfft / 2 + 1,
    bank: melBank({ sr: 22050, nfft, bands: 128, fmin: 30, fmax: 11000, scale: 'slaney' }),
    scale: (v) => Math.log1p((1000 * v) / norm),
  });
  const { data, T, F } = spec;
  const beat = new Float32Array(T).fill(-1000), down = new Float32Array(T).fill(-1000);
  const starts = [];
  for (let s = -BORDER; s < T - BORDER; s += CHUNK - 2 * BORDER) starts.push(s);
  if (T > CHUNK - 2 * BORDER) starts[starts.length - 1] = T - (CHUNK - BORDER);
  for (const [i, s] of starts.entries()) {
    const len = Math.min(CHUNK, T - s + BORDER);
    const chunk = new Float32Array(len * F);
    const from = Math.max(s, 0), to = Math.min(s + len, T);
    chunk.set(data.subarray(from * F, to * F), (from - s) * F);
    const out = await run('beats', { input_spectrogram: [chunk, [1, len, F]] });
    for (let j = BORDER; j < len - BORDER; j++) {
      if (s + j < T) { beat[s + j] = out.beat[j]; down[s + j] = out.downbeat[j]; }
    }
    progress((i + 1) / starts.length);
  }
  const beats = peaks(beat);
  const downbeats = [];
  for (const d of peaks(down)) {
    let best = 0;
    beats.forEach((b, i) => { if (Math.abs(b - d) < Math.abs(beats[best] - d)) best = i; });
    if (beats.length && downbeats.at(-1) !== best) downbeats.push(best);
  }
  return { beats: beats.map((f) => f / FPS), downbeats };
}

function peaks(a) {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] <= 0) continue;
    let top = true;
    for (let k = -3; k <= 3; k++) if (a[i + k] > a[i]) top = false;
    if (top && !(out.length && i - out.at(-1) <= 1)) out.push(i);
  }
  return out;
}
