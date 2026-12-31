// Plays a recording slower or faster at the same pitch: short overlapping pieces are laid out at the new pace, each
// taken from where it best continues the piece before it (WSOLA).

const HOP = 1024, SEEK = 512, SKIP = 8; // samples: between pieces, to look around for a match, between those compared

/** channels: Float32Arrays. rate: 0.5 is half speed. leader: the channels to match pieces by, so that several tracks stay together. */
export function stretch(channels, rate, leader = channels) {
  const n = channels[0].length, size = Math.floor(n / rate), out = channels.map(() => new Float32Array(size));
  const low = new Float32Array(Math.ceil(n / SKIP) + (2 * HOP) / SKIP);
  for (let i = 0; i < low.length; i++) {
    let sum = 0;
    for (let c = 0; c < leader.length; c++) for (let k = 0; k < SKIP; k++) sum += leader[c][i * SKIP + k] || 0;
    low[i] = sum;
  }
  const fade = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / HOP));
  const len = HOP / SKIP, reach = SEEK / SKIP;
  let last = 0; // where the piece before was taken from
  for (let at = 0; at < size; at += HOP) {
    let from = 0;
    if (at) {
      const ideal = Math.round((at * rate) / SKIP), next = last / SKIP + len;
      const first = Math.max(0, ideal - reach), until = Math.min(ideal + reach, Math.ceil(n / SKIP) - len);
      let best = -Infinity, power = 1e-3;
      for (let i = 0; i < len; i++) power += low[first + i] * low[first + i];
      from = ideal * SKIP;
      for (let s = first; s <= until; s++) {
        let dot = 0;
        for (let i = 0; i < len; i++) dot += low[s + i] * low[next + i];
        const like = dot / Math.sqrt(Math.max(power, 1e-3));
        if (like > best) { best = like; from = s * SKIP; }
        power += low[s + len] * low[s + len] - low[s] * low[s];
      }
    }
    for (let c = 0; c < out.length; c++) {
      const src = channels[c], to = out[c], end = Math.min(HOP, size - at);
      for (let i = 0; i < end; i++) to[at + i] = at ? (src[from + i] || 0) * fade[i] + (src[last + HOP + i] || 0) * (1 - fade[i]) : src[i] || 0;
    }
    last = from;
  }
  return out;
}
