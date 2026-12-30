// What the chord network looks at: how strongly each of the 12 notes sounds during a beat, low, middle and high.
export const PARTS = 5, WIDTH = PARTS * 12;

/** One row per beat: low, middle, high, lowest note, new notes (12 each), scaled to the beat's level. level: how much sounds at all. */
export function beatNotes({ note, onset, T }, frameTime, beats) {
  const nB = Math.max(0, beats.length - 1), x = new Float32Array(nB * WIDTH), level = new Float32Array(nB);
  let t = 0;
  for (let b = 0; b < nB; b++) {
    const row = x.subarray(b * WIDTH, (b + 1) * WIDTH);
    while (t < T && frameTime(t) < beats[b]) t++;
    let n = 0;
    for (; t < T && frameTime(t) < beats[b + 1]; t++, n++) {
      let lowest = -1;
      for (let k = 0; k < 88; k++) {
        const a = note[t * 88 + k], c = (k + 9) % 12;
        if (onset && onset[t * 88 + k] > 0.2) row[48 + c] += onset[t * 88 + k] * 4;
        if (a < 0.15) continue;
        if (lowest < 0 && a > 0.25 && k < 40) lowest = c;
        row[(k < 27 ? 0 : k < 44 ? 12 : 24) + c] += a;
      }
      if (lowest >= 0) row[36 + lowest]++;
    }
    let sum = 0;
    for (let i = 0; i < 36; i++) sum += (row[i] / (n || 1)) ** 2;
    level[b] = Math.sqrt(sum);
    const scale = 1 / ((n || 1) * Math.max(level[b], 0.15));
    for (let i = 0; i < WIDTH; i++) row[i] *= i >= 36 && i < 48 ? 1 / (n || 1) : scale;
  }
  return { x, level };
}

export const KINDS = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9', '5', 'dim'];
const REACH = 3 * WIDTH; // the beat before, the beat, the beat after

let net = null;
function weights({ HIDDEN, SCALE, WEIGHTS }) {
  const raw = atob(WEIGHTS), v = new Float32Array(raw.length / 2);
  for (let i = 0; i < v.length; i++) v[i] = (((raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8)) << 16) >> 16) * SCALE;
  let at = 0;
  const take = (n) => v.subarray(at, (at += n));
  return { H: HIDDEN, a: take(REACH * HIDDEN), b: take(HIDDEN), c: take(HIDDEN * KINDS.length), d: take(KINDS.length) };
}

/** For each beat, the log of how likely each chord is: 12 roots times the KINDS. */
export function chordOdds(x, saved) {
  const { H, a, b, c, d } = (net ??= weights(saved)), K = KINDS.length, nB = x.length / WIDTH, out = new Float32Array(nB * 12 * K), h = new Float64Array(H);
  for (let t = 0; t < nB; t++) {
    const row = out.subarray(t * 12 * K, (t + 1) * 12 * K);
    for (let r = 0; r < 12; r++) { // the same network, listening from each root in turn
      for (let j = 0; j < H; j++) h[j] = b[j];
      for (let i = 0; i < REACH; i++) {
        const v = x[(t - 1) * WIDTH + 12 * Math.floor(i / 12) + ((i % 12) + r) % 12];
        if (v) for (let j = 0; j < H; j++) h[j] += v * a[i * H + j];
      }
      for (let k = 0; k < K; k++) {
        let s = d[k];
        for (let j = 0; j < H; j++) if (h[j] > 0) s += h[j] * c[j * K + k];
        row[r * K + k] = s;
      }
    }
    const top = Math.max(...row), sum = Math.log(row.reduce((q, v) => q + Math.exp(v - top), 0)) + top;
    for (let i = 0; i < row.length; i++) row[i] -= sum;
  }
  return out;
}
