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

const middle = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
/** The number of beats most bars have, and which beat (0 to perBar - 1) they start on. */
function bars(downbeats) {
  const count = {};
  downbeats.slice(1).forEach((d, i) => { const n = d - downbeats[i]; count[n] = (count[n] ?? 0) + n; });
  const perBar = +(Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0), votes = new Array(perBar).fill(0);
  if (perBar) for (const d of downbeats) votes[d % perBar]++;
  return { perBar, phase: votes.indexOf(Math.max(...votes)) };
}
const every = (n, from, step) => Array.from({ length: Math.max(0, Math.ceil((n - from) / step)) }, (_, i) => from + i * step);

/**
 * Counts the song the way people write it down. Slow bars of 2 are fast bars of 4 heard at half speed, and quick
 * bars of 6 are slow beats of three. Takes and returns { beats, downbeats }.
 */
export function usualCount({ beats, downbeats }) {
  if (beats.length < 8) return { beats, downbeats };
  const { perBar, phase } = bars(downbeats), tempo = 60 / middle(beats.slice(1).map((b, i) => b - beats[i]));
  if (perBar === 2 && tempo < 70) {
    return { beats: beats.flatMap((b, i) => (i < beats.length - 1 ? [b, (b + beats[i + 1]) / 2] : [b])), downbeats: downbeats.map((d) => 2 * d) };
  }
  if (perBar === 6 && tempo > 150) {
    const keep = every(beats.length, phase % 3, 3);
    return { beats: keep.map((i) => beats[i]), downbeats: every(keep.length, Math.floor(phase / 3), 2) };
  }
  return { beats, downbeats };
}

/** Writes bars of 2 as bars of 4, starting where the chords change. chords: one per beat, or none. */
export function pairBars({ beats, downbeats }, chords = []) {
  const { perBar, phase } = bars(downbeats);
  if (perBar !== 2) return downbeats;
  const votes = [0, 0];
  chords.forEach((c, b) => { if (b && c && c.name !== chords[b - 1]?.name && (b - phase) % 2 === 0) votes[((b - phase) / 2) & 1]++; });
  return every(beats.length, phase + (votes[1] > votes[0] ? 2 : 0), 4);
}
