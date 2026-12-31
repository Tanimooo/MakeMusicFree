// Drum transcription with the ADTOF model: kick, snare, toms, hi-hat, cymbals.
import { filteredSpectrogram, hann } from './dsp.js';

const LABELS = [35, 38, 47, 42, 49], THRESH = [0.16, 0.14, 0.36, 0.14, 0.18];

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

/** How loud the hits are: the loudest sample of each tenth of a second, near the top of those that have any sound. */
function hitLevel(x) {
  const tops = [];
  for (let i = 0; i < x.length; i += 4410) {
    let top = 0;
    for (let k = i; k < Math.min(x.length, i + 4410); k++) top = Math.max(top, Math.abs(x[k]));
    tops.push(top);
  }
  const loudest = tops.reduce((a, b) => Math.max(a, b), 0), heard = tops.filter((v) => v > loudest * 0.01).sort((a, b) => a - b);
  return heard[Math.floor(heard.length * 0.95)] || 1;
}

/**
 * The model hears different things in quiet and loud drums: cymbals and hi-hats come out better quiet, kick, snare and toms
 * better loud. So it listens at both levels, whatever the level of the recording, and the two are averaged.
 */
const LEVELS = [0.1, 1];
export async function drumActivations(mono44, run, progress = () => {}) {
  const { data, T, F } = filteredSpectrogram(mono44, {
    nfft: 2048, hop: 441, window: hann(2048, false), pad: 'zero', bins: 1024, bank: logBank(), scale: (v) => v,
  });
  const act = new Float32Array(T * 5), CHUNK = 2000, EDGE = 200, level = hitLevel(mono44);
  for (let s = 0; s < T; s += CHUNK) {
    const a = Math.max(0, s - EDGE), b = Math.min(T, s + CHUNK + EDGE), e = Math.min(T, s + CHUNK);
    for (const [i, want] of LEVELS.entries()) {
      const { y } = await run('drums', { x: [data.slice(a * F, b * F).map((v) => Math.log10(1 + (v * want) / level)), [1, b - a, F, 1]] });
      for (let k = s * 5; k < e * 5; k++) act[k] += y[k - a * 5] / LEVELS.length;
      progress((s + ((e - s) * (i + 1)) / LEVELS.length) / T);
    }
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
