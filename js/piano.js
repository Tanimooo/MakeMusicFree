// Piano transcription with the Transkun model (a transformer plus a best-path search over note intervals).
import { FFT, drop, melBank } from './dsp.js';

const SR = 44100, HOP = 1024, WIN = 4096, T = 691, MELS = 229, WINS = 6, SYM = 90;
const SEG = 16 * SR, PAD = 8 * SR, STEP = Math.ceil(PAD / HOP) * HOP;
const FRAME = HOP / SR;
const pitchOf = (k) => (k < 2 ? -1 : k + 19); // rows 0 and 1 are the pedals

function features(x, windows, bank, fft) {
  // x: SEG samples. The model wants each window's level normalised by the whole segment.
  const lead = WIN / 2, frame = (t, i) => x[t * HOP - lead + i] ?? 0;
  let sum = 0, sq = 0;
  const n = T * WIN;
  for (let t = 0; t < T; t++) for (let i = 0; i < WIN; i++) { const v = frame(t, i); sum += v; sq += v * v; }
  const mean = sum / n, std = Math.sqrt((sq - n * mean * mean) / (n - 1)) + 1e-8;
  const out = new Float32Array(T * MELS * WINS), logEps = Math.log(1e-5);
  const re = new Float64Array(WIN), im = new Float64Array(WIN), raw = new Float64Array(WIN);
  const pw = [new Float64Array(WIN / 2 + 1), new Float64Array(WIN / 2 + 1)];
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < WIN; i++) raw[i] = (frame(t, i) - mean) / std;
    for (let w = 0; w < WINS; w += 2) { // two real transforms for the price of one
      for (let i = 0; i < WIN; i++) { re[i] = raw[i] * windows[w * WIN + i]; im[i] = raw[i] * windows[(w + 1) * WIN + i]; }
      fft.run(re, im);
      for (let k = 0; k <= WIN / 2; k++) {
        const j = (WIN - k) % WIN;
        const ar = (re[k] + re[j]) / 2, ai = (im[k] - im[j]) / 2, br = (im[k] + im[j]) / 2, bi = (re[j] - re[k]) / 2;
        pw[0][k] = (ar * ar + ai * ai) / WIN;
        pw[1][k] = (br * br + bi * bi) / WIN;
      }
      for (let q = 0; q < 2; q++) for (let m = 0; m < MELS; m++) {
        const { start, weights } = bank[m];
        let s = 0;
        for (let i = 0; i < weights.length; i++) s += pw[q][start + i] * weights[i];
        out[(t * MELS + m) * WINS + w + q] = (Math.log(s + 1e-5) - logEps) / -logEps;
      }
    }
  }
  return out;
}

/** Best set of non-overlapping intervals for one key. score is [end][begin]. */
function bestPath(score, diag, k, from) {
  const S = k * T * T, D = k * T, q = new Float64Array(T), ptr = new Int32Array(T);
  q[T - 1] = Math.max(0, diag[D + T - 1]);
  for (let b = T - 2; b >= 0; b--) {
    let best = q[b + 1], sel = -1;
    for (let e = b + 1; e < T; e++) {
      const v = q[e] + score[S + e * T + b];
      if (v > best) { best = v; sel = e; }
    }
    ptr[b] = sel;
    q[b] = best + Math.max(0, diag[D + b]);
  }
  const out = [];
  let j = from;
  while (j < T - 1) {
    if (diag[D + j] > 0) out.push([j, j]);
    if (ptr[j] < 0) j++; else { out.push([j, ptr[j]]); j = ptr[j]; }
  }
  if (diag[D + T - 1] > 0) out.push([T - 1, T - 1]);
  return out;
}

const softMean = (l) => (Math.abs(l) < 1e-3 ? 0.5 : 1 / (1 - Math.exp(-l)) - 1 / l);

/** Notes also get fit, the model's score for that note against silence. */
export async function pianoNotes(mono44, windows, run, progress = () => {}) {
  const bank = melBank({ sr: SR, nfft: WIN, bands: MELS, fmin: 30, fmax: 8000, scale: 'htk' });
  const fft = new FFT(WIN), total = mono44.length + 2 * PAD, last = Math.round(SEG / HOP);
  let from = new Array(SYM).fill(Math.floor(PAD / HOP));
  const kept = Array.from({ length: SYM }, () => []);
  for (let i = 0; i < total; i += STEP) {
    const x = new Float32Array(SEG), s = i - PAD, a = Math.max(s, 0), b = Math.min(s + SEG, mono44.length);
    if (b > a) x.set(mono44.subarray(a, b), a - s);
    if (!x.some((v) => v)) { // silence: nothing to listen to, and any note still sounding ends here
      for (const list of kept) if (list.length) list.at(-1).off = true;
      from = new Array(SYM).fill(0);
      progress(Math.min(1, (i + STEP) / total));
      continue;
    }
    const feat = features(x, windows, bank, fft), { score, diag, ctx } = await run('piano', { feat: [feat, [1, T, MELS, WINS]] });
    const D = ctx.length / (SYM * T), found = [];
    const nextFrom = new Array(SYM).fill(0);
    for (let k = 0; k < SYM; k++) for (const [p, e] of bestPath(score, diag, k, from[k])) found.push({ k, p, e, fit: p === e ? diag[k * T + p] : score[(k * T + e) * T + p] });
    if (found.length) {
      const inp = new Float32Array(found.length * 3 * D);
      found.forEach(({ k, p, e }, n) => {
        const A = (k * T + p) * D, B = (k * T + e) * D, o = n * 3 * D;
        for (let d = 0; d < D; d++) { inp[o + d] = ctx[A + d]; inp[o + D + d] = ctx[B + d]; inp[o + 2 * D + d] = ctx[A + d] * ctx[B + d]; }
      });
      const { velocity, offsets } = await run('piano-heads', { x: [inp, [found.length, 3 * D]] });
      const t0 = i / SR - 8, prevEnd = new Array(SYM).fill(0);
      const shift = (l) => Math.max(-0.5, Math.min(0.5, (softMean(l) - 0.5) / 0.99));
      found.forEach(({ k, p, e, fit }, n) => {
        const on = p > 0 || offsets[n * 4 + 2] > 0, off = e < last || offsets[n * 4 + 3] > 0;
        let start = Math.max((p + shift(offsets[n * 4])) * FRAME, prevEnd[k]);
        let end = Math.max((e + shift(offsets[n * 4 + 1])) * FRAME, start + 1e-8);
        prevEnd[k] = end;
        if (off) nextFrom[k] = Math.max(e - STEP / HOP, 0);
        start = Math.max(start + t0, 0); end = Math.max(end + t0, start);
        const list = kept[k], prev = list.at(-1), note = { start, end, off, amp: velocity[n] / 127, fit };
        if (prev && start < prev.end) {
          if (on) list[list.length - 1] = note;
          else { prev.off = off; prev.end = Math.max(end, prev.end); }
        } else if (on) list.push(note);
      });
    }
    drop(feat, score, diag, ctx);
    from = nextFrom;
    progress(Math.min(1, (i + STEP) / total));
  }
  const notes = [];
  kept.forEach((list, k) => {
    list.forEach((n, i) => {
      if (k < 2 || !(n.off || i === list.length - 1)) return;
      if (n.end > n.start) notes.push({ start: n.start, end: n.end, pitch: pitchOf(k), amp: n.amp, fit: n.fit });
    });
  });
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
