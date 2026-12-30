// Drum transcription with the ADTOF model: kick, snare, toms, hi-hat, cymbals.
import { filteredSpectrogram, hann } from './dsp.js';

const LABELS = [35, 38, 47, 42, 49], THRESH = [0.22, 0.24, 0.32, 0.22, 0.3];

function logBank() {
  const nfft = 2048, sr = 44100, bins = [];
  for (let f = 20; f <= 20000 * (1 + 1e-12); f *= 2 ** (1 / 12)) {
    const b = Math.min(nfft / 2 - 1, Math.round((f * nfft) / sr));
    if (b > (bins.at(-1) ?? -1)) bins.push(b);
  }
  const bank = [];
  for (let i = 0; i + 2 < bins.length; i++) {
    const [l, c, r] = bins.slice(i, i + 3);
    let w = [];
    if (r - l < 2) w = [1];
    else for (let b = l; b < r; b++) w.push(b <= c ? (c === l ? 1 : (b - l) / (c - l)) : (r - b) / (r - c));
    const s = w.reduce((x, y) => x + y, 0) || 1;
    bank.push({ start: l, weights: w.map((v) => v / s) });
  }
  return bank;
}

export async function drumActivations(mono44, run, progress = () => {}) {
  const { data, T, F } = filteredSpectrogram(mono44, {
    nfft: 2048, hop: 441, window: hann(2048, false), pad: 'zero', bins: 1024, bank: logBank(), scale: (v) => Math.log10(1 + v),
  });
  const act = new Float32Array(T * 5), CHUNK = 2000, EDGE = 200;
  for (let s = 0; s < T; s += CHUNK) {
    const a = Math.max(0, s - EDGE), b = Math.min(T, s + CHUNK + EDGE);
    const { y } = await run('drums', { x: [data.slice(a * F, b * F), [1, b - a, F, 1]] });
    const e = Math.min(T, s + CHUNK);
    act.set(y.subarray((s - a) * 5, (e - a) * 5), s * 5);
    progress(e / T);
  }
  return { act, T };
}

export function drumNotes({ act, T }) {
  const notes = [];
  LABELS.forEach((pitch, c) => {
    const v = (t) => act[Math.max(0, Math.min(T - 1, t)) * 5 + c];
    const proc = new Float32Array(T);
    for (let t = 0; t < T; t++) {
      let m = 0;
      for (let k = -10; k <= 1; k++) m += v(t + k);
      proc[t] = Math.max(0, v(t) - m / 12);
    }
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const t = group.reduce((x, y) => (proc[y] > proc[x] ? y : x));
      notes.push({ start: t / 100, end: t / 100 + 0.1, pitch, amp: Math.min(1, v(t)) });
      group = [];
    };
    for (let t = 0; t < T; t++) {
      if (proc[t] < THRESH[c] || proc[t] < proc[Math.max(0, t - 2)] || proc[t] < proc[Math.max(0, t - 1)] || proc[t] < proc[Math.min(T - 1, t + 1)]) continue;
      if (group.length && t - group.at(-1) > 2) flush();
      group.push(t);
    }
    flush();
  });
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
