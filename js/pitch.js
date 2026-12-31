// Note detection for any pitched instrument with Spotify's Basic Pitch model.
import { drop } from './dsp.js';

const N = 43844, HOP = 256, OVERLAP = 30, FRAMES = 172, KEYS = 88, LOW = 21;

export async function pitchActivations(x22, run, progress = () => {}) {
  const lead = (OVERLAP / 2) * HOP, step = N - OVERLAP * HOP, keep = FRAMES - OVERLAP;
  const total = x22.length + lead, windows = Math.ceil(total / step);
  const T = Math.min(Math.floor((x22.length * 86) / 22050), windows * keep);
  const note = new Float32Array(windows * keep * KEYS), onset = new Float32Array(windows * keep * KEYS);
  const BATCH = 4;
  for (let w = 0; w < windows; w += BATCH) {
    const n = Math.min(BATCH, windows - w);
    const buf = new Float32Array(n * N);
    for (let b = 0; b < n; b++) {
      const s = (w + b) * step - lead;
      const from = Math.max(s, 0);
      buf.set(x22.subarray(from, Math.min(s + N, x22.length)), b * N + from - s);
    }
    const out = await run('pitch', { 'serving_default_input_2:0': [buf, [n, N, 1]] });
    for (const [src, dst] of [[out['StatefulPartitionedCall:1'], note], [out['StatefulPartitionedCall:2'], onset]]) {
      for (let b = 0; b < n; b++) {
        const at = (b * FRAMES + OVERLAP / 2) * KEYS;
        dst.set(src.subarray(at, at + keep * KEYS), (w + b) * keep * KEYS);
      }
    }
    drop(buf, ...Object.values(out));
    progress((w + n) / windows);
  }
  return { note: note.subarray(0, T * KEYS), onset: onset.subarray(0, T * KEYS), T };
}

const windowDrift = (HOP / 22050) * (FRAMES - N / HOP) + 0.0018;
export const frameTime = (f) => (f * HOP) / 22050 - windowDrift * Math.floor(f / FRAMES);

/** Turn activations into notes: [{start, end, pitch, amp}] in seconds. */
export function decodeNotes({ note, onset, T }, { onsetT = 0.5, frameT = 0.3, minLen = 8, low = 21, high = 108 } = {}) {
  const lo = low - LOW, hi = high - LOW;
  const at = (t, k) => t * KEYS + k;
  // sudden rises in a key's level count as onsets too
  const on = onset.slice(), diff = new Float32Array(T * KEYS);
  let maxOn = 0, maxDiff = 0;
  for (let t = 0; t < T; t++) for (let k = lo; k <= hi; k++) {
    const i = at(t, k);
    maxOn = Math.max(maxOn, on[i]);
    if (t >= 2) {
      diff[i] = Math.max(0, Math.min(note[i] - note[i - KEYS], note[i] - note[i - 2 * KEYS]));
      maxDiff = Math.max(maxDiff, diff[i]);
    }
  }
  if (maxDiff > 0) for (let i = 0; i < on.length; i++) on[i] = Math.max(on[i], (maxOn * diff[i]) / maxDiff);

  const left = new Float32Array(T * KEYS);
  for (let t = 0; t < T; t++) for (let k = lo; k <= hi; k++) left[at(t, k)] = note[at(t, k)];
  const notes = [];
  const add = (a, b, k, attack) => {
    let s = 0;
    for (let t = a; t < b; t++) s += note[at(t, k)];
    notes.push({ start: frameTime(a), end: frameTime(b), pitch: k + LOW, amp: s / (b - a), attack, from: a, long: b - a });
  };
  const wipe = (t, k) => {
    left[at(t, k)] = 0;
    if (k < KEYS - 1) left[at(t, k + 1)] = 0;
    if (k > 0) left[at(t, k - 1)] = 0;
  };
  for (let t = T - 2; t >= 1; t--) for (let k = hi; k >= lo; k--) {
    const v = on[at(t, k)];
    if (v < onsetT || v <= on[at(t - 1, k)] || v <= on[at(t + 1, k)]) continue;
    let i = t + 1, quiet = 0;
    while (i < T - 1 && quiet < 11) { quiet = left[at(i, k)] < frameT ? quiet + 1 : 0; i++; }
    i -= quiet;
    if (i - t <= minLen) continue;
    for (let j = t; j < i; j++) wipe(j, k);
    add(t, i, k, v);
  }
  // then sustained notes that had no clear onset
  const rest = [];
  for (let i = 0; i < left.length; i++) if (left[i] > frameT) rest.push(i);
  const level = left.slice();
  rest.sort((a, b) => level[b] - level[a]);
  for (const i of rest) {
    if (left[i] <= frameT) continue;
    const mid = Math.floor(i / KEYS), k = i % KEYS;
    left[i] = 0;
    const walk = (dir) => {
      let j = mid + dir, quiet = 0;
      while ((dir > 0 ? j < T - 1 : j > 0) && quiet < 11) {
        quiet = left[at(j, k)] < frameT ? quiet + 1 : 0;
        wipe(j, k);
        j += dir;
      }
      return j - dir * (1 + quiet);
    };
    const b = walk(1), a = walk(-1);
    if (b - a > minLen) add(a, b, k, null);
  }
  drop(on, diff, left, level);
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

const OVERTONES = [12, 19, 24, 28, 31];
/** How much to keep, tuned on 20 real recordings from GuitarSet. Guitar strings ring, which the model often mistakes for new notes. */
export const DETAIL = { simple: { attack: 0.7, amp: 0.45, sure: 0.75 }, normal: { attack: 0.55, amp: 0.4, sure: 0.5 }, full: { attack: 0.5, amp: 0.3, sure: 0.3 } };

export function tidyNotes(notes, detail = 'normal') {
  const { attack, amp, sure } = DETAIL[detail];
  if (notes.some((n) => n.sure !== undefined)) return notes.filter((n) => n.sure === undefined || n.sure >= sure); // js/guitarnet.js has judged them
  const list = notes.filter((n) => n.amp >= amp && (n.attack === null || n.attack >= attack));
  return list.filter((x, i) => {
    for (let dir = -1; dir <= 1; dir += 2) {
      for (let j = i + dir; list[j] && Math.abs(list[j].start - x.start) < 0.06; j += dir) {
        if (OVERTONES.includes(x.pitch - list[j].pitch) && x.amp < 0.75 * list[j].amp) return false;
      }
    }
    return true;
  });
}
