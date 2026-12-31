// Small signal-processing helpers shared by every detector.

/** In-place radix-2 FFT (n must be a power of two). */
export class FFT {
  constructor(n) {
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    for (let i = 0, j = 0; i < n; i++) {
      this.rev[i] = j;
      let m = n >> 1;
      while (m >= 1 && j & m) { j ^= m; m >>= 1; }
      j |= m;
    }
  }
  run(re, im) {
    const { n, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tr = re[l] * cos[k] + im[l] * sin[k];
          const ti = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
  }
}

/**
 * Magnitude spectrogram pushed through a filterbank.
 * pad: how samples outside the audio are read, 'zero' or 'reflect'. Frames are centred.
 * bank: list of {start, weights}, one per output band.
 */
export function filteredSpectrogram(x, { nfft, hop, window, bank, pad, bins, scale, frames }) {
  const fft = new FFT(nfft);
  const half = nfft / 2, N = x.length;
  const T = frames ?? 1 + Math.floor(N / hop);
  const out = new Float32Array(T * bank.length);
  const re = new Float64Array(nfft), im = new Float64Array(nfft), mag = new Float64Array(bins);
  for (let t = 0; t < T; t++) {
    const s = t * hop - half;
    for (let i = 0; i < nfft; i++) {
      let k = s + i, v = 0;
      if (k >= 0 && k < N) v = x[k];
      else if (pad === 'reflect' && N > nfft) { k = k < 0 ? -k : 2 * N - 2 - k; v = x[k] ?? 0; }
      re[i] = v * window[i];
      im[i] = 0;
    }
    fft.run(re, im);
    for (let i = 0; i < bins; i++) mag[i] = Math.hypot(re[i], im[i]);
    for (let b = 0; b < bank.length; b++) {
      const { start, weights } = bank[b];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += mag[start + i] * weights[i];
      out[t * bank.length + b] = scale(sum);
    }
  }
  return { data: out, T, F: bank.length };
}

export const hann = (n, periodic = true) =>
  Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (periodic ? n : n - 1)));

/** Triangular mel filters. scale: 'slaney' or 'htk'. even: every filter has the same area instead of the same height. */
export function melBank({ sr, nfft, bands, fmin, fmax, scale, even = false }) {
  const lin = 200 / 3, step = Math.log(6.4) / 27;
  const toMel = scale === 'htk'
    ? (f) => 2595 * Math.log10(1 + f / 700)
    : (f) => (f >= 1000 ? 15 + Math.log(f / 1000) / step : f / lin);
  const toHz = scale === 'htk'
    ? (m) => 700 * (10 ** (m / 2595) - 1)
    : (m) => (m >= 15 ? 1000 * Math.exp(step * (m - 15)) : m * lin);
  const a = toMel(fmin), b = toMel(fmax);
  const pts = Array.from({ length: bands + 2 }, (_, i) => toHz(a + ((b - a) * i) / (bands + 1)));
  const bank = [];
  for (let m = 0; m < bands; m++) {
    const [l, c, r] = [pts[m], pts[m + 1], pts[m + 2]];
    let start = -1;
    const w = [];
    for (let k = 0; k <= nfft / 2; k++) {
      const f = (k * sr) / nfft;
      const v = Math.min((f - l) / (c - l), (r - f) / (r - c));
      if (v > 0) { if (start < 0) start = k; w.push(even ? (v * 2) / (r - l) : v); } else if (start >= 0) break;
    }
    bank.push({ start: Math.max(start, 0), weights: w });
  }
  return bank;
}

export function toMono(channels) {
  if (channels.length === 1) return channels[0];
  const [l, r] = channels, out = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) out[i] = (l[i] + r[i]) / 2;
  return out;
}

/** 44.1 kHz to 22.05 kHz with a windowed-sinc low-pass. */
export function halveRate(x) {
  const R = 32, h = new Float64Array(2 * R + 1);
  let sum = 0;
  for (let i = -R; i <= R; i++) {
    const s = i === 0 ? 0.48 : Math.sin(Math.PI * 0.48 * i) / (Math.PI * i);
    h[i + R] = s * (0.54 + 0.46 * Math.cos((Math.PI * i) / R));
    sum += h[i + R];
  }
  const out = new Float32Array(Math.ceil(x.length / 2));
  for (let n = 0; n < out.length; n++) {
    let v = 0;
    for (let i = -R; i <= R; i++) v += (x[2 * n + i] ?? 0) * h[i + R];
    out[n] = v / sum;
  }
  return out;
}

/** Give back the memory of arrays nobody needs any more. Safari can take minutes to notice by itself, and a phone runs out long before. */
export function drop(...arrays) {
  for (const { buffer } of arrays) if (buffer instanceof ArrayBuffer && !buffer.detached) buffer.transfer?.(0);
}
