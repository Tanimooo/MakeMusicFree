// A second look for the guitar or the piano alone, with a splitter made for just those two (a BS-RoFormer by becruily).
// It hears them better than Demucs does, but it knows nothing of the voice, the bass or the drums, so the app uses both.
import { FFT, drop, hann } from './dsp.js';

const SEG = 264600, FADE = 24000, STEP = SEG - FADE; // 6 seconds, with half a second of overlap
const N = 2048, HOP = 512, BINS = N / 2 + 1, FRAMES = 517;
const fft = new FFT(N), re = new Float64Array(N), im = new Float64Array(N), win = hann(N);
const overlap = (() => { // how much the windows add up to at each sample
  const w = new Float64Array(SEG);
  for (let f = 0; f < FRAMES; f++) for (let i = 0; i < N; i++) {
    const at = f * HOP - N / 2 + i;
    if (at >= 0 && at < SEG) w[at] += win[i] ** 2;
  }
  return w;
})();

/** x: left then right, SEG samples each. Gives [left real, left imaginary, right real, right imaginary] for each pitch, by time. */
export function spectrum(x) {
  const out = new Float32Array(FRAMES * BINS * 4);
  for (let f = 0, o = 0; f < FRAMES; f++) {
    for (let i = 0; i < N; i++) {
      let at = f * HOP - N / 2 + i;
      if (at < 0) at = -at; else if (at >= SEG) at = 2 * (SEG - 1) - at;
      re[i] = x[at] * win[i]; im[i] = x[SEG + at] * win[i]; // two real transforms for the price of one
    }
    fft.run(re, im);
    for (let k = 0; k < BINS; k++, o += 4) {
      const j = (N - k) % N;
      out[o] = (re[k] + re[j]) / 2; out[o + 1] = (im[k] - im[j]) / 2;
      out[o + 2] = (im[k] + im[j]) / 2; out[o + 3] = (re[j] - re[k]) / 2;
    }
  }
  return out;
}

/** The sound that is left, left then right, when the spectrum is multiplied by what the model says. */
export function sound(spec, mask) {
  const out = new Float32Array(2 * SEG);
  for (let f = 0; f < FRAMES; f++) {
    for (let k = 0; k < BINS; k++) {
      const o = (f * BINS + k) * 4, a = spec[o], b = spec[o + 1], c = spec[o + 2], d = spec[o + 3];
      const p = mask[o], q = mask[o + 1], r = mask[o + 2], s = mask[o + 3], edge = k === 0 || k === N / 2; // real at both ends
      const lr = a * p - b * q, li = edge ? 0 : a * q + b * p, rr = c * r - d * s, ri = edge ? 0 : c * s + d * r;
      // left + i * right, mirrored so that both come out real; the sign of im is flipped to transform backwards
      re[k] = lr - ri; im[k] = -(li + rr);
      if (!edge) { re[N - k] = lr + ri; im[N - k] = li - rr; }
    }
    fft.run(re, im);
    for (let i = 0; i < N; i++) {
      const at = f * HOP - N / 2 + i;
      if (at < 0 || at >= SEG) continue;
      const g = win[i] / N / overlap[at];
      out[at] += re[i] * g; out[SEG + at] -= im[i] * g;
    }
  }
  return out;
}

/** The loudest half second of a piece, to try a model out on. */
export function loudest({ spec: [spec] }) {
  const size = 48 * BINS * 4;
  let best = 0, most = -1;
  for (let from = 0; from + size <= spec.length; from += size) {
    let sum = 0;
    for (let i = from; i < from + size; i += 7) sum += spec[i] ** 2;
    if (sum > most) { most = sum; best = from; }
  }
  return { spec: [spec.slice(best, best + size), [48, BINS * 4]] };
}

/**
 * name: 'guitar' or 'piano'. Gives [left, right], or null if goOn(share done), asked after each piece, says no.
 * run(model, feeds, wanted): runs a model for just the wanted outputs. model: which splitter to ask.
 * also: { name, power }: another instrument, whose power together with this one is added up in it.
 */
export async function findAlone([L, R], name, run, goOn = () => true, model = 'guitar-splitter', also = null) {
  const n = L.length, out = [new Float32Array(n), new Float32Array(n)], count = Math.max(1, Math.ceil((n - SEG) / STEP) + 1);
  for (let c = 0; c < count; c++) {
    const s = c * STEP, len = Math.min(SEG, n - s), x = new Float32Array(2 * SEG);
    x.set(L.subarray(s, s + len)); x.set(R.subarray(s, s + len), SEG);
    const spec = spectrum(x), masks = await run(model, { spec: [spec, [FRAMES, BINS * 4]] }, also ? [name, also.name] : [name]), mask = masks[name], part = sound(spec, mask);
    if (also) {
      const other = sound(spec, masks[also.name]);
      for (let i = 0; i < len; i++) also.power += (part[i] + part[SEG + i] + other[i] + other[SEG + i]) ** 2;
      drop(masks[also.name], other);
    }
    for (let ch = 0; ch < 2; ch++) for (let i = 0; i < len; i++) {
      const fadeIn = c ? Math.min(1, (i + 0.5) / FADE) : 1, fadeOut = c < count - 1 ? Math.min(1, (SEG - i - 0.5) / FADE) : 1;
      out[ch][s + i] += part[ch * SEG + i] * fadeIn * fadeOut;
    }
    drop(x, spec, mask, part);
    if (!(await goOn((c + 1) / count))) { drop(...out); return null; }
  }
  return out;
}
