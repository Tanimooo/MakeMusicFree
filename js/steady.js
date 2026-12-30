// The beat model sometimes counts one part of a song twice as fast as another, or slips onto the off-beats. A score has
// a single count, so this settles on the speed most of the song was counted at and walks through it at that speed.
// Detected beats correct the walk whether they fall on a beat or halfway between two.

const middle = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

function walk(beats, gap, start) {
  const out = [start], end = beats.at(-1);
  let step = gap, i = beats.findIndex((b) => b > start + 0.01), lost = 0, on = 0;
  while (out.at(-1) + step * 0.75 < end) {
    const last = out.at(-1), near = [];
    for (; beats[i] < last + step * 1.25; i++) near.push(beats[i]);
    const off = near.map((b) => { const p = ((b - last) / step) * 2; return { b, half: Math.round(p), miss: p - Math.round(p) }; }).filter((o) => o.half);
    const good = off.filter((o) => Math.abs(o.miss) < 0.3);
    if (good.some((o) => o.half === 2)) on++;
    lost = off.length && !good.length ? lost + 1 : good.length ? 0 : lost;
    if (lost >= 4) { // the song really changed: start again from what is heard
      const fresh = middle(beats.slice(i - 1, i + 6).map((b, k, a) => b - a[k - 1]).slice(1));
      if (fresh) step = fresh * 2 ** Math.round(Math.log2(gap / fresh));
      out.push(near.at(-1)); lost = 0;
      continue;
    }
    // where the next beat would be according to each detected one, and where the count expects it
    const says = good.map((o) => o.b + (1 - o.half / 2) * step);
    const next = says.length ? last + step + 0.6 * (says.reduce((a, b) => a + b, 0) / says.length - last - step) : last + step;
    step += 0.1 * (next - last - step);
    out.push(next);
    while (i > 0 && beats[i - 1] > next + 0.01) i--;
  }
  return { out, on };
}

/** beats: times in seconds. downbeats: which of them start a bar. Returns the same, counted at one speed. */
export function steadyBeats({ beats, downbeats }) {
  if (beats.length < 8) return { beats, downbeats };
  const gaps = beats.slice(1).map((b, i) => b - beats[i]);
  // the speed around each beat, so that one stray beat does not count as a change
  const local = gaps.map((_, i) => middle(gaps.slice(Math.max(0, i - 3), i + 4)));
  const total = gaps.reduce((a, b) => a + b, 0);
  let seen = 0;
  const gap = [...local].sort((a, b) => a - b).find((g) => (seen += g) >= total / 2); // half of the song's time is counted at this speed or faster
  if (gaps.every((g) => Math.abs(g / gap - 1) < 0.25)) return { beats, downbeats };
  const from = local.findIndex((g) => Math.abs(g / gap - 1) < 0.1), back = Math.round((beats[from] - beats[0]) / gap);
  const first = Math.max(0, beats[from] - back * gap);
  const best = [first, first + gap / 2].map((s) => walk(beats, gap, s)).reduce((a, b) => (b.on > a.on ? b : a)).out;
  const down = new Set();
  let k = 0;
  for (const d of downbeats) {
    while (k < best.length - 1 && Math.abs(best[k + 1] - beats[d]) <= Math.abs(best[k] - beats[d])) k++;
    if (Math.abs(best[k] - beats[d]) < gap * 0.2) down.add(k);
  }
  // the bar length that covers most of the song; parts counted double also marked the middles of its bars
  const list = [...down], covers = {};
  list.slice(1).forEach((d, i) => { const n = d - list[i]; if (n >= 2 && n <= 7) covers[n] = (covers[n] ?? 0) + n; });
  const perBar = +Object.entries(covers).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!perBar) return { beats: best, downbeats: list };
  const votes = new Array(perBar).fill(0);
  for (const d of list) votes[d % perBar]++;
  const phase = votes.indexOf(Math.max(...votes));
  return { beats: best, downbeats: list.filter((d) => d % perBar === phase) };
}
