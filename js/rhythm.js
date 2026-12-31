// The song's own rhythm: how hard the band and the drums hit on each quarter of each beat, and what a strumming hand
// makes of that. It gives one pattern for every few bars, and the same one again where the song does the same again.
import { frameTime } from './pitch.js';

const SLOTS = 4, SECTION = 4; // places in a beat, bars in a section
const KIT = 0.35; // how much the drums count next to the band
const quickest = 0.19, MOST = 3.3; // seconds between two strokes, strokes in a second over a whole bar

/** For each place, the strongest of the values near it. at: time of each value in seconds. */
function gather(values, at, beats) {
  const out = new Array((beats.length - 1) * SLOTS).fill(0);
  let b = 0;
  for (let i = 0; i < values.length; i++) {
    const t = at(i);
    while (b < beats.length - 2 && t >= beats[b + 1]) b++;
    const slot = Math.round(((t - beats[b]) / (beats[b + 1] - beats[b])) * SLOTS) + b * SLOTS;
    if (slot >= 0 && slot < out.length && values[i] > out[slot]) out[slot] = values[i];
  }
  const top = [...out].sort((x, y) => x - y)[Math.floor(out.length * 0.95)] || 1;
  return out.map((v) => Math.round(Math.min(1, v / top) * 100) / 100);
}

/** onset: how likely each of 88 notes starts in each frame. drums: a mono sound at 44.1 kHz. Four values for each beat, 0 to 1. */
export function hitsOf({ onset, T }, drums, beats) {
  if (beats.length < 3) return [];
  const starts = Float32Array.from({ length: T }, (_, f) => { let s = 0; for (let k = 0; k < 88; k++) { const v = onset[f * 88 + k]; if (v > 0.25) s += v; } return s; });
  const band = gather(starts, frameTime, beats);
  if (!drums) return band;
  const hop = 441, level = Float32Array.from({ length: Math.floor(drums.length / hop) }, (_, i) => { let e = 0; for (let j = i * hop; j < (i + 1) * hop; j += 2) e += drums[j] ** 2; return Math.sqrt(e); });
  const rise = level.map((v, i) => Math.max(0, v - Math.max(level[i - 1] ?? 0, level[i - 2] ?? 0)));
  const kit = gather(rise, (i) => i / 100, beats);
  return band.map((v, i) => Math.round(((1 - KIT) * v + KIT * kit[i]) * 100) / 100);
}

const mean = (rows) => rows[0].map((_, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length);
function alike(a, b) {
  const ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length;
  let ab = 0, aa = 0, bb = 0;
  a.forEach((v, i) => { ab += (v - ma) * (b[i] - mb); aa += (v - ma) ** 2; bb += (b[i] - mb) ** 2; });
  return ab / (Math.sqrt(aa * bb) || 1);
}

/**
 * Strokes for each bar: [[{ at, hard, up }]], with at in quarters of a beat. from: the beat where the first bar starts.
 * loud: true, false or null for each bar, so a pattern never runs across a jump in loudness. null when nothing was measured.
 */
export function patterns(hits, { bars, perBar, from, loud, beatSeconds }) {
  if (!hits?.length) return null;
  const size = perBar * SLOTS, row = (b) => Array.from({ length: size }, (_, i) => hits[(from + b * perBar) * SLOTS + i] ?? 0);
  const sections = [];
  for (let b = 0; b < bars; b++) {
    const last = sections.at(-1);
    if (last && last.rows.length < SECTION && last.loud === loud[b]) last.rows.push(row(b)); else sections.push({ rows: [row(b)], loud: loud[b] });
  }
  const kinds = [];
  for (const s of sections) {
    const own = mean(s.rows), old = kinds.find((k) => k.loud === s.loud && alike(mean(k.rows), own) > 0.8);
    if (old) old.rows.push(...s.rows); else kinds.push(old ?? { loud: s.loud, rows: [...s.rows] });
    s.kind = old ?? kinds.at(-1);
  }
  for (const k of kinds) {
    const level = mean(k.rows), top = Math.max(...level, 1e-9);
    // off the beat is felt less, so it has to be clearer
    const need = (i) => (i % SLOTS === 0 ? 0.4 : i % 2 === 0 ? 0.45 : 0.6) * top;
    const on = level.map((v, i) => i === 0 || v >= need(i));
    const near = Math.ceil(quickest / (beatSeconds / SLOTS) - 0.01); // places a hand needs for one stroke
    for (const i of level.map((_, j) => j).filter((j) => on[j]).sort((x, y) => level[x] - level[y])) {
      if (i && level.some((_, j) => j !== i && on[j] && Math.min(Math.abs(i - j), size - Math.abs(i - j)) < near)) on[i] = false;
    }
    const places = () => level.map((_, i) => i).filter((i) => on[i]), worth = (i) => level[i] * (i % SLOTS === 0 ? 1 : i % 2 === 0 ? 0.9 : 0.7);
    // no more than an arm can keep up for a whole song
    for (const i of places().slice(1).sort((x, y) => worth(x) - worth(y))) if (places().length > Math.max(perBar + 1, MOST * perBar * beatSeconds)) on[i] = false;
    // and no holes: a guitar on its own has to keep the song moving where the band can leave a gap
    const wait = Math.max(1.5 * SLOTS, (0.9 / beatSeconds) * SLOTS);
    for (let again = true; again;) {
      again = false;
      const now = places();
      for (const [j, a] of now.entries()) {
        const b = now[j + 1] ?? size, inside = level.map((_, i) => i).filter((i) => i % 2 === 0 && i - a >= near && b - i >= near && i > a && i < b);
        if (b - a <= wait || !inside.length) continue;
        on[inside.reduce((x, y) => (worth(y) > worth(x) ? y : x))] = again = true;
        break;
      }
    }
    const list = places(), middle = list.map((i) => level[i]).sort((x, y) => x - y)[list.length >> 1];
    // the hand swings evenly: down on the beat and up halfway, or twice as fast when the song plays in between
    const fast = beatSeconds >= 0.7 || list.some((i) => i % 2);
    k.strokes = list.map((i) => ({ at: i, up: fast ? i % 2 === 1 : i % SLOTS === 2, hard: level[i] > middle * 1.1 || (i === 0 && list.length < 3) }));
    if (!k.strokes.some((s) => s.hard)) k.strokes[0].hard = true;
  }
  return sections.flatMap((s) => s.rows.map(() => s.kind.strokes));
}

/** The song's usual bar in half beats, 0 to 1 each: the share of loud bars with a stroke there. For the chords-only page. */
export function usualBar(strokes, loud, perBar) {
  const rows = strokes.filter((_, b) => loud[b] !== false), use = rows.length > 3 ? rows : strokes;
  return Array.from({ length: perBar * 2 }, (_, i) => Math.round((use.filter((r) => r.some((s) => s.at >> 1 === i)).length / use.length) * 100) / 100);
}
