// Splits a full song into instruments with Demucs (htdemucs_6s), in overlapping 7.8 second pieces.
import { FFT, drop } from './dsp.js';

const SEG = 343980, STEP = Math.floor(SEG * 0.75);
export const STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

// The model works on the sound wave and on its spectrum at once. These are the settings it was trained with.
const N = 4096, HOP = 1024, BINS = 2048, FRAMES = 336;
const LEAD = 2048 + 1536 - 2 * HOP; // where the piece starts, counted from the first frame that is used
const fft = new FFT(N), re = new Float64Array(N), im = new Float64Array(N);
const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));

/** x: left then right, SEG samples each. Gives [left real, left imaginary, right real, right imaginary], by pitch then time. */
export function spectrum(x) {
  const out = new Float32Array(4 * BINS * FRAMES);
  const mirror = (i) => (i < 0 ? -i : i >= SEG ? 2 * (SEG - 1) - i : i);
  for (let f = 0; f < FRAMES; f++) {
    for (let i = 0; i < N; i++) {
      const at = mirror(f * HOP - LEAD + i);
      re[i] = x[at] * hann[i]; im[i] = x[SEG + at] * hann[i]; // two real transforms for the price of one
    }
    fft.run(re, im);
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) % N, o = k * FRAMES + f, size = BINS * FRAMES;
      out[o] = (re[k] + re[j]) / 128;
      out[size + o] = (im[k] - im[j]) / 128;
      out[2 * size + o] = (im[k] + im[j]) / 128;
      out[3 * size + o] = (re[j] - re[k]) / 128;
    }
  }
  return out;
}

const overlap = (() => { // how much the windows add up to at each sample
  const w = new Float64Array(SEG);
  for (let f = -2; f < FRAMES + 2; f++) for (let i = 0; i < N; i++) {
    const at = f * HOP - LEAD + i;
    if (at >= 0 && at < SEG) w[at] += hann[i] ** 2;
  }
  return w;
})();

/** The sound of some stems together, left then right, from what the model gives: a spectrum and a wave for each stem. */
export function sound(names, spectra, waves) {
  const out = new Float32Array(2 * SEG), size = BINS * FRAMES, stems = names.map((s) => STEMS.indexOf(s));
  for (let f = 0; f < FRAMES; f++) {
    re.fill(0); im.fill(0);
    for (let k = 0; k < BINS; k++) {
      let lr = 0, li = 0, rr = 0, ri = 0;
      for (let n = 0; n < stems.length; n++) { // for...of makes throwaway objects, gigabytes of them over a song
        const o = stems[n] * 4 * size + k * FRAMES + f;
        lr += spectra[o]; li += spectra[o + size]; rr += spectra[o + 2 * size]; ri += spectra[o + 3 * size];
      }
      if (k === 0) { li = 0; ri = 0; }
      // left + i * right, mirrored so that both come out real; the sign of im is flipped to transform backwards
      re[k] = lr - ri; im[k] = -(li + rr);
      if (k) { re[N - k] = lr + ri; im[N - k] = li - rr; }
    }
    fft.run(re, im);
    for (let i = 0; i < N; i++) {
      const at = f * HOP - LEAD + i;
      if (at < 0 || at >= SEG) continue;
      const g = (hann[i] / 64) / overlap[at];
      out[at] += re[i] * g; out[SEG + at] -= im[i] * g;
    }
  }
  for (const s of stems) for (let i = 0, o = s * 2 * SEG; i < 2 * SEG; i++) out[i] += waves[o + i];
  return out;
}

/** Do the stems add up to the song? If not, the graphics card got its sums wrong. */
function addsUp(x, { spectra, waves }) {
  const all = sound(STEMS, spectra, waves);
  let off = 0, level = 0;
  for (let i = 0; i < x.length; i++) { off += (x[i] - all[i]) ** 2; level += x[i] ** 2; }
  drop(all);
  return off <= 0.25 * level + 1; // also false when a value is not a number
}

/**
 * { names, power: true } gives only how strong those stems are together, as one number, which takes no memory.
 * groups: list of groups of stem names; each group comes back as one summed [left, right], or [middle] for { names, mono: true }.
 * fallBack(): called when the results make no sense; true if another way to run the model is ready.
 */
export async function separate([L, R], groups, run, progress = () => {}, fallBack = () => false) {
  const wanted = groups.map((g) => g.names ?? g), sides = groups.map((g) => (g.power ? 0 : g.mono ? 1 : 2)), powers = groups.map(() => 0);
  const n = L.length;
  let mean = 0, sq = 0;
  for (let i = 0; i < n; i++) mean += (L[i] + R[i]) / 2;
  mean /= n;
  for (let i = 0; i < n; i++) sq += ((L[i] + R[i]) / 2 - mean) ** 2;
  const std = Math.sqrt(sq / n) + 1e-8;
  const out = sides.map((k) => Array.from({ length: k }, () => new Float32Array(n)));
  const weight = Float32Array.from({ length: SEG }, (_, i) => Math.min(i + 1, SEG - i) / (SEG / 2));
  const count = Math.max(1, Math.ceil((n - SEG) / STEP) + 1);
  for (let c = 0; c < count; c++) {
    const s = c * STEP, len = Math.min(SEG, n - s), x = new Float32Array(2 * SEG);
    for (let i = 0; i < len; i++) { x[i] = (L[s + i] - mean) / std; x[SEG + i] = (R[s + i] - mean) / std; }
    const feeds = { mix: [x, [1, 2, SEG]], spec: [spectrum(x), [1, 4, BINS, FRAMES]] };
    let heard = await run('splitter', feeds);
    if (!addsUp(x, heard) && (await fallBack())) {
      drop(heard.spectra, heard.waves);
      heard = await run('splitter', feeds);
    }
    wanted.forEach((names, w) => {
      const part = sound(names, heard.spectra, heard.waves), share = sides[w] / 2;
      if (groups[w].power) for (let i = 0; i < len; i++) powers[w] += ((part[i] + part[SEG + i]) * weight[i]) ** 2;
      else for (let ch = 0; ch < 2; ch++) {
        const o = ch * SEG, dst = out[w][ch % sides[w]];
        for (let i = 0; i < len; i++) dst[s + i] += part[o + i] * weight[i] * share;
      }
      drop(part);
    });
    drop(x, feeds.spec[0], heard.spectra, heard.waves);
    await progress((c + 1) / count);
  }
  const all = out.flat(); // again no for...of
  for (let i = 0; i < n; i++) { // pieces overlap, so divide by how much they add up to here
    let total = 0;
    for (let c = Math.min(count - 1, Math.floor(i / STEP)); c >= 0 && i - c * STEP < SEG; c--) total += weight[i - c * STEP];
    for (let k = 0; k < all.length; k++) all[k][i] = (all[k][i] / total) * std;
  }
  return out.map((x, w) => (groups[w].power ? powers[w] : x));
}
