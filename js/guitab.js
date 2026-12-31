// Guitab by Daniele Morotti: a model that listens to nothing but guitars and thinks in strings and frets. The app uses it
// next to Basic Pitch, and js/guitarnet.js decides between the two.
import { FFT, drop } from './dsp.js';

const RATE = 22050, HOP = 256, BINS = 288, PER_OCTAVE = 36, LOWEST = 41.2034; // E1, an octave below the lowest string
const N = 1 << 17, FOLD = N / HOP, EDGE = 56, BLOCK = FOLD - 2 * EDGE; // the longest filter is 108 frames long
const OPEN = [40, 45, 50, 55, 59, 64], KEYS = 88, LOW = 21;

/** One filter for each third of a semitone, as the few frequencies where it is not zero. */
let bank = null;
function filters() {
  const sum = (d, L) => { // of e^(2 pi i d n) for n from 0 to L - 1
    const s = Math.sin(Math.PI * d), size = Math.abs(s) < 1e-12 ? L * Math.cos(Math.PI * d * L) / Math.cos(Math.PI * d) : Math.sin(Math.PI * d * L) / s, a = Math.PI * d * (L - 1);
    return [size * Math.cos(a), size * Math.sin(a)];
  };
  const Q = 1 / (2 ** (1 / PER_OCTAVE) - 1);
  return Array.from({ length: BINS }, (_, b) => {
    const f = LOWEST * 2 ** (b / PER_OCTAVE);
    if (f > RATE / 2 * 0.98) return null;
    const L = Math.ceil((Q * RATE) / f), mid = Math.round((f * N) / RATE), wide = Math.floor((4 * N) / L) + 8, first = mid - wide, re = new Float64Array(2 * wide), im = new Float64Array(2 * wide);
    for (let i = 0; i < 2 * wide; i++) {
      const d = f / RATE - (first + i) / N, a = sum(d, L), l = sum(d + 1 / L, L), r = sum(d - 1 / L, L), g = 2 / Math.sqrt(L);
      const x = (0.5 * a[0] - 0.25 * (l[0] + r[0])) * g, y = (0.5 * a[1] - 0.25 * (l[1] + r[1])) * g, turn = -2 * Math.PI * d * (L >> 1);
      re[i] = x * Math.cos(turn) - y * Math.sin(turn);
      im[i] = -(x * Math.sin(turn) + y * Math.cos(turn));
    }
    return { first, re, im };
  });
}

/** How loud each third of a semitone is every 256 samples, from 0 (80 dB below the loudest) to 1. x: mono at 22.05 kHz. */
export function constantQ(x) {
  bank ??= filters();
  const T = Math.floor(x.length / HOP) + 1, out = new Float32Array(T * BINS), big = new FFT(N), small = new FFT(FOLD);
  const re = new Float64Array(N), im = new Float64Array(N), a = new Float64Array(FOLD), b = new Float64Array(FOLD);
  let top = 1e-5;
  for (let from = 0; from < T; from += BLOCK) {
    const start = (from - EDGE) * HOP;
    for (let i = 0; i < N; i++) { re[i] = x[start + i] ?? 0; im[i] = 0; }
    big.run(re, im);
    for (let k = 0; k < BINS; k++) {
      if (!bank[k]) continue;
      const { first, re: fr, im: fi } = bank[k];
      a.fill(0); b.fill(0);
      for (let i = 0; i < fr.length; i++) { // only every 256th sample is wanted, so the frequencies fold together
        const j = (first + i + N) % N, to = j % FOLD;
        a[to] += re[j] * fr[i] - im[j] * fi[i];
        b[to] -= re[j] * fi[i] + im[j] * fr[i]; // upside down, to transform backwards
      }
      small.run(a, b);
      for (let t = 0; t < BLOCK && from + t < T; t++) {
        const v = Math.hypot(a[t + EDGE], b[t + EDGE]) / N;
        out[(from + t) * BINS + k] = v;
        if (v > top) top = v;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, 1 + Math.log10(Math.max(out[i], 1e-5) / top) / 4);
  return out;
}

const FRAMES = 432, STEP = 360;
/** What the model hears: onset (a note starts) and note (it sounds) for each frame and each piano key, 0 to 1. audio: mono at 22.05 kHz. */
export async function tabActivations(audio, run, report = () => {}) {
  const cq = constantQ(audio), T = cq.length / BINS, tab = new Float32Array(T * 120), on = new Float32Array(T * 6), weight = new Float32Array(T);
  const starts = Array.from({ length: Math.max(1, Math.ceil((T - (FRAMES - STEP)) / STEP)) }, (_, i) => i * STEP);
  for (const [c, from] of starts.entries()) {
    const x = new Float32Array(FRAMES * BINS), n = Math.min(FRAMES, T - from);
    x.set(cq.subarray(from * BINS, (from + n) * BINS));
    const heard = await run('guitar-tabs', { x: [x, [1, FRAMES, BINS]] });
    for (let t = 0; t < n; t++) {
      const w = Math.min(1, (Math.min(t, FRAMES - 1 - t) + 4) / 36);
      weight[from + t] += w;
      for (let s = 0; s < 6; s++) {
        on[(from + t) * 6 + s] += w * heard.onset[t * 6 + s];
        for (let f = 0; f < 20; f++) tab[((from + t) * 6 + s) * 20 + f] += w * heard.tab[(t * 6 + s) * 21 + f + 1]; // the first is "not played"
      }
    }
    report((c + 1) / starts.length);
  }
  drop(cq);
  const onset = new Float32Array(T * KEYS), note = new Float32Array(T * KEYS);
  for (let t = 0; t < T; t++) for (let s = 0; s < 6; s++) for (let f = 0; f < 20; f++) {
    const at = t * KEYS + OPEN[s] - LOW + f;
    let next = 0; // the fret as heard just after the start
    for (let i = 0; i < 4 && t + i < T; i++) next += tab[((t + i) * 6 + s) * 20 + f] / weight[t + i] / 4;
    onset[at] = Math.max(onset[at], (on[t * 6 + s] / weight[t]) * next);
    note[at] = Math.max(note[at], tab[(t * 6 + s) * 20 + f] / weight[t]);
  }
  return { onset, note, T };
}

export const TAB_SEES = 8;
/** What that says about a note: x gets TAB_SEES numbers from at on. */
export function tabView({ onset, note, T }, { start, pitch }, x, at) {
  const t = Math.min(T - 1, Math.round((start * RATE) / HOP)), k = pitch - LOW;
  const get = (a, f, key) => (f < 0 || f >= T || key < 0 || key >= KEYS ? 0 : a[f * KEYS + key]);
  const most = (from, to, key) => { let m = 0; for (let f = from; f < to; f++) m = Math.max(m, get(onset, t + f, key)); return m; };
  const mean = (from, to) => { let m = 0; for (let f = from; f < to; f++) m += get(note, t + f, k); return m / (to - from); };
  let top = 0, strum = 0;
  for (let key = 0; key < KEYS; key++) { top = Math.max(top, most(-4, 5, key)); strum += most(-2, 3, key); }
  x.set([most(-2, 3, k), most(-4, 5, k), mean(1, 6), mean(6, 20), mean(-6, -2), top, most(-4, 5, k - 12), Math.min(1, strum / 4)], at);
}
