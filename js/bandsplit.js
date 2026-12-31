// Splits a full song into drums, bass, voice and the rest with SCNet, in overlapping 11 second pieces. It is about twice as
// fast as Demucs (js/separate.js) and as good or better at these, but it does not know a guitar from a piano.
import { FFT, drop } from './dsp.js';

const N = 4096, HOP = 1024, BINS = N / 2 + 1, FRAMES = 476, SIZE = BINS * FRAMES;
export const SEG = (FRAMES - 1) * HOP;
const FADE = 44100, STEP = SEG - FADE; // a second of overlap
export const STEMS = ['drums', 'bass', 'other', 'vocals'];
const fft = new FFT(N), re = new Float64Array(N), im = new Float64Array(N);

/** x: left then right, SEG samples each. Gives [left real, left imaginary, right real, right imaginary], by pitch then time. */
export function spectrum(x) {
  const out = new Float32Array(4 * SIZE);
  for (let f = 0; f < FRAMES; f++) {
    for (let i = 0; i < N; i++) { // no window: that is how it was trained
      let at = f * HOP - N / 2 + i;
      if (at < 0) at = -at; else if (at >= SEG) at = 2 * (SEG - 1) - at;
      re[i] = x[at]; im[i] = x[SEG + at]; // two real transforms for the price of one
    }
    fft.run(re, im);
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) % N, o = k * FRAMES + f;
      out[o] = (re[k] + re[j]) / 128;
      out[SIZE + o] = (im[k] - im[j]) / 128;
      out[2 * SIZE + o] = (im[k] + im[j]) / 128;
      out[3 * SIZE + o] = (re[j] - re[k]) / 128;
    }
  }
  return out;
}

/** The sound of some stems together, left then right, from the spectra of all stems. */
export function sound(names, spectra) {
  const out = new Float32Array(2 * SEG), stems = names.map((s) => STEMS.indexOf(s));
  for (let f = 0; f < FRAMES; f++) {
    for (let k = 0; k < BINS; k++) {
      let lr = 0, li = 0, rr = 0, ri = 0;
      for (let n = 0; n < stems.length; n++) {
        const o = stems[n] * 4 * SIZE + k * FRAMES + f;
        lr += spectra[o]; li += spectra[o + SIZE]; rr += spectra[o + 2 * SIZE]; ri += spectra[o + 3 * SIZE];
      }
      const edge = k === 0 || k === N / 2; // real at both ends
      if (edge) { li = 0; ri = 0; }
      // left + i * right, mirrored so that both come out real; the sign of im is flipped to transform backwards
      re[k] = lr - ri; im[k] = -(li + rr);
      if (!edge) { re[N - k] = lr + ri; im[N - k] = li - rr; }
    }
    fft.run(re, im);
    for (let i = 0; i < N; i++) {
      const at = f * HOP - N / 2 + i;
      if (at < 0 || at >= SEG) continue;
      out[at] += re[i]; out[SEG + at] -= im[i];
    }
  }
  for (let i = 0; i < SEG; i++) { // divide by how many frames cover each sample
    const at = i + N / 2, covered = Math.min(FRAMES - 1, Math.floor(at / HOP)) - Math.max(0, Math.floor(at / HOP) - 3) + 1;
    out[i] /= 64 * covered; out[SEG + i] /= 64 * covered;
  }
  return out;
}

/** groups: as for separate() in js/separate.js, with the stems above. progress(share done) is asked after each piece. */
export async function splitBand([L, R], groups, run, progress = () => {}) {
  const n = L.length, count = Math.max(1, Math.ceil((n - SEG) / STEP) + 1);
  const out = groups.map((g) => Array.from({ length: g.power ? 0 : g.mono ? 1 : 2 }, () => new Float32Array(n)));
  const powers = groups.map(() => 0);
  for (let c = 0; c < count; c++) {
    const s = c * STEP, len = Math.min(SEG, n - s), x = new Float32Array(2 * SEG);
    x.set(L.subarray(s, s + len)); x.set(R.subarray(s, s + len), SEG);
    const spec = spectrum(x), { stems } = await run('band-splitter', { spec: [spec, [1, 4, BINS, FRAMES]] });
    groups.forEach((g, w) => {
      const part = sound(g.names ?? g, stems), sides = out[w].length;
      if (g.power) for (let i = 0; i < len; i++) powers[w] += (part[i] + part[SEG + i]) ** 2;
      else for (let ch = 0; ch < 2; ch++) {
        const dst = out[w][ch % sides], o = ch * SEG;
        for (let i = 0; i < len; i++) {
          const fadeIn = c ? Math.min(1, (i + 0.5) / FADE) : 1, fadeOut = c < count - 1 ? Math.min(1, (SEG - i - 0.5) / FADE) : 1;
          dst[s + i] += (part[o + i] * fadeIn * fadeOut * sides) / 2;
        }
      }
      drop(part);
    });
    drop(x, spec, stems);
    await progress((c + 1) / count);
  }
  return out.map((x, w) => (groups[w].power ? powers[w] : x));
}
