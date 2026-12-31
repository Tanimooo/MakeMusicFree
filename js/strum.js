// How to strum a song: one bar of strokes, two to a beat. A stroke is 'D' or 'U' when it is hard, 'd' or 'u' when it
// is soft, and '' for none. Which half beats get a stroke comes from where the guitar plays, or from the rhythm of the
// whole song when the part is an arrangement, and which ones are hard
// from how loud the recording is there. Down on the beat and up in between is how nearly everyone strums; it can't be heard.
import { BEAT } from './score.js';

const HALF = 6, RATE = 44100; // HALF is half of BEAT, which is not loaded yet when this line runs
/** Patterns most guitarists know, as text: x is a stroke, - is none. The song decides which one fits. */
const COMMON = {
  2: ['x-xx', 'x-x-', 'xxxx'],
  3: ['x-xxxx', 'x-x-x-', 'x-xxx-', 'xxxxxx', 'x--xx-'],
  4: ['x-xx-xxx', 'x-x-x-x-', 'x-x-x-xx', 'x-xxx-xx', 'x-xx-xx-', 'x--xx-x-', 'x--x--x-', 'x-xxxxxx', 'xxxxxxxx', 'x---x---'],
  6: ['x-x-xxx-x-xx', 'x-x-x-x-x-x-', 'x---xxx---xx', 'x-----x-----', 'x-xxxxx-xxxx'],
};
const plain = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? '-' : 'x')).join('');
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

/** How hard the recording hits on each half beat of a bar: the jump in loudness there, on average, 0 to 1. Kept on the sheet, because the sound isn't. */
export function loudness(audio, sync, perBar) {
  const n = perBar * 2, sums = new Array(n).fill(0), bars = new Array(n).fill(0), [left, right] = audio;
  sync.forEach((span, beat) => {
    if (!span) return;
    for (const k of [0, 1]) {
      const at = Math.round((span[0] + (k * (span[1] - span[0])) / 2 - 0.03) * RATE), size = 0.07 * RATE;
      if (at < size || at + size * 1.5 > left.length) continue;
      const power = (from, to) => { let e = 0, c = 0; for (let i = Math.round(from); i < to; i += 4, c++) { const v = left[i] + right[i]; e += v * v; } return e / c; };
      const i = (beat % perBar) * 2 + k;
      sums[i] += Math.sqrt(Math.max(0, power(at, at + size * 1.5) - power(at - size, at))); bars[i]++;
    }
  });
  const loud = sums.map((s, i) => s / (bars[i] || 1)), top = Math.max(...loud);
  return top > 0 ? loud.map((v) => +(v / top).toFixed(3)) : null;
}

/** In what share of the bars the guitar plays something on each half beat, or null when there is too little to go by. */
function played(sheet, n) {
  const bars = new Map(), barTicks = sheet.perBar * BEAT;
  for (const ev of sheet.voices[0]) {
    if (!ev.n.some((x) => x.c === undefined || x.c >= 0.3)) continue;
    const slot = Math.round((ev.t % barTicks) / HALF), bar = Math.floor(ev.t / barTicks) + (slot === n ? 1 : 0);
    if (!bars.has(bar)) bars.set(bar, new Set());
    bars.get(bar).add(slot % n);
  }
  return bars.size < 2 ? null : Array.from({ length: n }, (_, i) => [...bars.values()].filter((b) => b.has(i)).length / bars.size);
}

/** The rhythm as true/false per half beat. */
function rhythm(sheet, n) {
  if (sheet.groove?.length === n) return { hit: sheet.groove.map((v, i) => i === 0 || v >= 0.5), from: 'song' };
  const share = played(sheet, n), common = (COMMON[sheet.perBar] ?? [plain(n), 'x'.repeat(n)]).map((p) => [...p].map((c) => c === 'x'));
  // two strokes a beat get too quick to play all the way through
  const able = common.filter((p) => sheet.tempo <= 150 || p.filter(Boolean).length <= n * 0.65);
  if (!share) return { hit: able[0] ?? common[1], from: 'usual' };
  const hit = share.map((s, i) => i === 0 || s >= 0.5), agree = mean(share.map((s, i) => (hit[i] ? s : 1 - s)));
  if (agree >= 0.75 && hit.filter(Boolean).length > sheet.perBar / 2) return { hit, from: 'heard' };
  // no steady strum in there: take the common pattern that lands closest to what is played
  const far = (p) => mean(p.map((on, i) => ((on ? 1 : 0) - share[i]) ** 2));
  return { hit: (able.length ? able : common).reduce((a, b) => (far(b) < far(a) ? b : a)), from: 'fits' };
}

/** Which strokes to hit hard: the ones where the recording clearly hits harder, else the beats people usually lean on. */
function accents(sheet, hit) {
  const on = hit.flatMap((h, i) => (h ? [i] : [])), loud = sheet.loud?.length === hit.length ? sheet.loud : null;
  if (loud && on.length > 1) {
    const middle = on.map((i) => loud[i]).sort((a, b) => a - b)[on.length >> 1], most = Math.max(1, Math.floor(on.length / 2));
    // a hard stroke stands out from the ones on both sides of it
    const peak = (i, k) => loud[i] >= loud[on[(k + 1) % on.length]] && loud[i] >= loud[on.at(k - 1)];
    const hard = on.filter((i, k) => loud[i] > middle * 1.08 && peak(i, k)).sort((a, b) => loud[b] - loud[a]).slice(0, most);
    if (hard.length) return { hard, heard: true };
  }
  const lean = ({ 4: [2, 6], 6: [0, 6] }[sheet.perBar] ?? [0]).filter((i) => hit[i]);
  return { hard: lean.length ? lean : [0], heard: false };
}

/** { slots, from, loud }. from: 'yours' (set by a person), 'song', 'heard', 'fits' or 'usual'. loud: whether the hard strokes come from the recording. */
export function strumOf(sheet) {
  const n = sheet.perBar * 2;
  if (sheet.strum?.length === n) return { slots: sheet.strum, from: 'yours', loud: false };
  const { hit, from } = rhythm(sheet, n), { hard, heard } = accents(sheet, hit);
  return { slots: hit.map((h, i) => (h ? 'dDuU'[(i % 2) * 2 + (hard.includes(i) ? 1 : 0)] : '')), from, loud: heard };
}

/** The strokes of the whole song: [{ t, d, n, stroke }]. notesFor(name) gives the notes of a chord. */
export function strokes(sheet, notesFor) {
  const { slots } = strumOf(sheet), stop = sheet.bars * sheet.perBar * BEAT, at = new Map();
  for (let bar = 0; bar < sheet.bars; bar++) slots.forEach((s, i) => {
    const beat = bar * sheet.perBar + (i >> 1); // in a triplet beat the "and" falls on the last third
    if (s) at.set(beat * BEAT + (i % 2 ? (sheet.triplets.includes(beat) ? 8 : HALF) : 0), s);
  });
  for (const c of sheet.chords) if (c.t < stop && !at.has(c.t)) at.set(c.t, c.t % BEAT ? 'u' : 'd'); // every change gets a stroke
  const times = [...at.keys()].sort((a, b) => a - b), out = [];
  let k = -1;
  times.forEach((t, i) => {
    while (sheet.chords[k + 1]?.t <= t) k++;
    const n = sheet.chords[k]?.name && notesFor(sheet.chords[k].name);
    if (n) out.push({ t, d: (times[i + 1] ?? stop) - t, n, stroke: at.get(t) });
  });
  return out;
}
