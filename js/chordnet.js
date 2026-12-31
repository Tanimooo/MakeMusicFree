// Names the chord in each moment of a song with the ChordMini network, which learned from real recordings.
import { FFT, drop } from './dsp.js';
import { KINDS } from './chords.js';

const RATE = 22050, HOP = 2048, BINS = 144, PER_OCTAVE = 24, LOWEST = 32.70319566257483, SIZE = 32768;
const FRAMES = 108, WINDOWS = 16, LABELS = 170; // the network always takes 16 windows of 108 frames
export const frameSeconds = HOP / RATE;
/** The network's chord types, in its order. Label = root * 14 + type; then "unknown" and "no chord". */
export const LABEL_TYPES = ['m', '', 'dim', 'aug', 'm6', '6', 'm7', 'mmaj7', 'maj7', '7', 'dim7', 'm7b5', 'sus2', 'sus4'];

const LIKE = { 6: '', aug: '', dim: 'm', m6: 'm', mmaj7: 'm', dim7: 'm', m7b5: 'm7', sus2: 'sus4' };
const SLOT = LABEL_TYPES.map((t) => KINDS.indexOf(LIKE[t] ?? t));
/**
 * For each beat, the log of how likely each chord is: 12 roots with the 6 types of KINDS, then "no chord".
 * That is the average over the beat, so one odd moment doesn't decide it.
 */
export function netFits({ labels, T }, beats) {
  return beats.slice(1).map((end, b) => {
    const from = Math.min(T - 1, Math.max(0, Math.round(beats[b] / frameSeconds))), to = Math.min(T, Math.max(from + 1, Math.round(end / frameSeconds))), out = new Float64Array(73);
    for (let t = from; t < to; t++) {
      const p = new Float64Array(73);
      for (let k = 0; k < 168; k++) p[Math.floor(k / 14) * 6 + SLOT[k % 14]] += Math.exp(labels[t * LABELS + k]);
      p[72] = Math.exp(labels[t * LABELS + 169]);
      for (let k = 0; k < 73; k++) out[k] += Math.max(-10, Math.log(p[k])) / (to - from);
    }
    return out;
  });
}

/** From what netFits() gives for a beat to how well each plain chord suits it: 12 major, then 12 minor. */
export const plainFits = (fit) => Array.from({ length: 24 }, (_, k) => {
  const add = (kinds) => Math.log(kinds.reduce((sum, i) => sum + Math.exp(fit[(k % 12) * 6 + i]), 0));
  return +Math.max(-8, add(k < 12 ? [0, 2, 4, 5] : [1, 3])).toFixed(1); // KINDS: major, 7, maj7 and sus4, or m and m7
});

/** What each of the 144 pitches (24 to an octave) looks like in the spectrum: { from, re, im }. */
function kernels(fft) {
  const step = 2 ** (2 / PER_OCTAVE), Q = (step + 1) / (step - 1);
  return Array.from({ length: BINS }, (_, k) => {
    const f = LOWEST * 2 ** (k / PER_OCTAVE), length = (Q * RATE) / f, n = Math.floor(length / 2) + Math.ceil(length / 2);
    const first = -Math.floor(length / 2), re = new Float64Array(SIZE), im = new Float64Array(SIZE);
    let sum = 0;
    const w = Float64Array.from({ length: n }, (_, i) => { const v = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); sum += v; return v; });
    w.forEach((v, i) => {
      const at = (first + i + SIZE) % SIZE, turn = (2 * Math.PI * f * (first + i)) / RATE, g = (v / sum) * Math.sqrt(length);
      re[at] = g * Math.cos(turn); im[at] = g * Math.sin(turn);
    });
    fft.run(re, im);
    let peak = 0;
    for (let i = 0; i < SIZE; i++) peak = Math.max(peak, Math.hypot(re[i], im[i]));
    const loud = (i) => Math.hypot(re[i], im[i]) > peak * 1e-3;
    let from = 0, to = SIZE / 2;
    while (from < to && !loud(from)) from++;
    while (to > from && !loud(to)) to--;
    return { from, re: re.slice(from, to + 1), im: im.slice(from, to + 1) };
  });
}

/** Loudness of each quarter tone over time (a constant-Q transform), as the network was taught to see it. Gives { data, T }. */
export function quarterTones(x) {
  const fft = new FFT(SIZE), bank = kernels(fft), T = 1 + Math.floor(x.length / HOP), data = new Float32Array(T * BINS);
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  // two frames for the price of one: the second goes in as the imaginary part
  for (let t = 0; t < T; t += 2) {
    for (let i = 0; i < SIZE; i++) {
      const at = i < SIZE / 2 ? i : i - SIZE;
      re[i] = x[t * HOP + at] ?? 0;
      im[i] = x[(t + 1) * HOP + at] ?? 0;
    }
    fft.run(re, im);
    for (let k = 0; k < BINS; k++) {
      const { from, re: kr, im: ki } = bank[k];
      let ar = 0, ai = 0, br = 0, bi = 0;
      for (let j = 0; j < kr.length; j++) {
        const i = from + j, m = (SIZE - i) % SIZE;
        const xr = (re[i] + re[m]) / 2, xi = (im[i] - im[m]) / 2, yr = (im[i] + im[m]) / 2, yi = (re[m] - re[i]) / 2;
        ar += xr * kr[j] + xi * ki[j]; ai += xi * kr[j] - xr * ki[j];
        br += yr * kr[j] + yi * ki[j]; bi += yi * kr[j] - yr * ki[j];
      }
      data[t * BINS + k] = Math.log(Math.hypot(ar, ai) / SIZE + 1e-6);
      if (t + 1 < T) data[(t + 1) * BINS + k] = Math.log(Math.hypot(br, bi) / SIZE + 1e-6);
    }
  }
  return { data, T };
}

/** x22: mono at 22.05 kHz. Gives { labels, T }: for each frame the log of how likely each of the 170 labels is. */
export async function chordLabels(x22, run, progress = () => {}) {
  const { data, T } = quarterTones(x22), labels = new Float32Array(T * LABELS), size = WINDOWS * FRAMES;
  for (let s = 0; s < T; s += size) {
    const n = Math.min(size, T - s), feed = new Float32Array(size * BINS);
    feed.set(data.subarray(s * BINS, (s + n) * BINS));
    const { logits } = await run('chords', { features: [feed, [WINDOWS, FRAMES, BINS]] });
    for (let t = 0; t < n; t++) {
      const row = logits.subarray(t * LABELS, (t + 1) * LABELS);
      let top = -Infinity, sum = 0;
      for (let k = 0; k < LABELS; k++) if (row[k] > top) top = row[k];
      for (let k = 0; k < LABELS; k++) sum += Math.exp(row[k] - top);
      for (let k = 0; k < LABELS; k++) labels[(s + t) * LABELS + k] = row[k] - top - Math.log(sum);
    }
    drop(feed, logits);
    progress((s + n) / T);
  }
  drop(data);
  return { labels, T };
}
