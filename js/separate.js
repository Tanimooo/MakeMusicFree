// Splits a full song into instruments with Demucs (htdemucs_6s), in overlapping 7.8 second pieces.
const SEG = 343980, STEP = Math.floor(SEG * 0.75);
export const STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

/** wanted: list of groups of stem names; each group comes back as one summed [left, right], or [middle] for { names, mono: true }. */
export async function separate([L, R], groups, run, progress = () => {}) {
  const wanted = groups.map((g) => g.names ?? g), sides = groups.map((g) => (g.mono ? 1 : 2));
  const n = L.length;
  let mean = 0, sq = 0;
  for (let i = 0; i < n; i++) mean += (L[i] + R[i]) / 2;
  mean /= n;
  for (let i = 0; i < n; i++) sq += ((L[i] + R[i]) / 2 - mean) ** 2;
  const std = Math.sqrt(sq / n) + 1e-8;
  const out = sides.map((k) => Array.from({ length: k }, () => new Float32Array(n))), total = new Float32Array(n);
  const weight = Float32Array.from({ length: SEG }, (_, i) => Math.min(i + 1, SEG - i) / (SEG / 2));
  const count = Math.max(1, Math.ceil((n - SEG) / STEP) + 1);
  for (let c = 0; c < count; c++) {
    const s = c * STEP, len = Math.min(SEG, n - s), x = new Float32Array(2 * SEG);
    for (let i = 0; i < len; i++) { x[i] = (L[s + i] - mean) / std; x[SEG + i] = (R[s + i] - mean) / std; }
    const { stems } = await run('splitter', { mix: [x, [1, 2, SEG]] });
    wanted.forEach((names, w) => {
      for (const name of names) for (let ch = 0; ch < 2; ch++) {
        const o = (STEMS.indexOf(name) * 2 + ch) * SEG, dst = out[w][ch % sides[w]], share = sides[w] / 2;
        for (let i = 0; i < len; i++) dst[s + i] += stems[o + i] * weight[i] * share;
      }
    });
    for (let i = 0; i < len; i++) total[s + i] += weight[i];
    progress((c + 1) / count);
  }
  for (const pair of out) for (const ch of pair) for (let i = 0; i < n; i++) ch[i] = (ch[i] / total[i]) * std;
  return out;
}
