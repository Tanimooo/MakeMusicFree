// Moves what a piano (or a whole band) plays onto a guitar: the bass line on the low strings, the highest notes on top,
// and as much of what is in between as one hand can hold. The rhythm and the broken chords stay the piano's own.
import { chordShapes } from './chords.js';
import { choosePath, handOf, holdable } from './arrange.js';
import { BEAT } from './score.js';

const HIGHEST = 12; // the highest fret for the tune on top
const MIDDLE = 55; // below this a note can be the left hand's

/** What is struck at each step: { t, low, top, inner } with pitches still at the piano's height. */
function strikes(notes, exact, step, stop) {
  const at = new Map(), sorted = [...notes].sort((a, b) => a.start - b.start);
  for (let a = 0, b; a < sorted.length; a = b) {
    for (b = a + 1; b < sorted.length && sorted[b].start - sorted[a].start < 0.04;) b++;
    const t = Math.round(exact(sorted[(a + b - 1) >> 1].start) / step) * step;
    if (t < 0 || t >= stop) continue;
    if (!at.has(t)) at.set(t, new Map());
    for (const n of sorted.slice(a, b)) at.get(t).set(n.pitch, Math.max(n.amp, at.get(t).get(n.pitch) ?? 0));
  }
  return [...at].sort((a, b) => a[0] - b[0]).map(([t, m]) => {
    const all = [...m].map(([pitch, amp]) => ({ pitch, amp })).sort((a, b) => a.pitch - b.pitch);
    const low = all[0].pitch < MIDDLE ? all[0] : null, rest = low ? all.slice(1) : all, top = rest.at(-1) ?? null;
    return { t, low, top, inner: rest.slice(0, -1).filter((n) => !low || n.pitch % 12 !== low.pitch % 12 || n.pitch >= MIDDLE).sort((a, b) => b.amp - a.amp) };
  });
}

/** Every good way to hold one strike with the hand on this shape. */
function holds({ low, top, inner }, shape, strings, full) {
  const pitchAt = (s) => (shape[s] === null ? null : strings[s] + shape[s]), out = [];
  const spots = (p, from, to) => (p === null ? [null] : strings.flatMap((open, s) => (s >= from && s <= to && p >= open && p - open <= HIGHEST ? [{ s, f: p - open }] : [])));
  const natural = (n) => shape[n.s] === n.f;
  for (const a of low === null ? [null] : [...spots(low, 0, 3), null]) for (const b of top === null ? [null] : [...spots(top, 1, 5), null]) {
    const notes = [];
    if (a) notes.push({ ...a, c: 0.9 });
    if (b && (!a || b.s > a.s)) notes.push({ ...b, c: 1 });
    if (!notes.length || !holdable(notes)) continue;
    let cost = (low !== null && !a ? 2 : 0) + (top !== null && !notes.some((n) => n.c === 1) ? 2 : 0);
    for (const n of notes) cost += (natural(n) ? 0 : 0.4) + n.f * 0.05;
    const add = (n, c) => { if (notes.some((m) => m.s === n.s) || !holdable([...notes, n])) return false; notes.push({ ...n, c }); return true; };
    const from = a ? a.s + 1 : 0, to = b ? b.s - 1 : 5;
    for (const p of inner) {
      // under a finger already, there an octave away, or reached for
      const same = strings.map((_, s) => s).filter((s) => s >= from && s <= to && pitchAt(s) !== null && (pitchAt(s) - p) % 12 === 0).sort((x, y) => Math.abs(pitchAt(x) - p) - Math.abs(pitchAt(y) - p));
      const done = same.some((s) => add({ s, f: shape[s] }, 0.5));
      if (!done) cost += spots(p, from, to).some((n) => add(n, 0.5)) ? 0.3 : 0.35;
    }
    // a big piano chord where the song is loud is a full strum
    if (full) for (let s = from; s <= to; s++) if (shape[s] !== null) add({ s, f: shape[s] }, 0.4);
    out.push({ notes, hand: handOf(notes), cost });
  }
  return out;
}

/** The same input and output as arrange(), with notes for what the piano plays. */
export function fromPiano(notes, { loud, exact, beatSeconds, perBar, bars, chords, tuning, capo, strings }) {
  const barTicks = perBar * BEAT, stop = bars * barTicks, list = strikes(notes, exact, beatSeconds >= 0.55 ? 3 : 6, stop);
  const chordAt = (t) => chords.find((c) => c.t <= t && t < c.end)?.chord ?? null;
  const shapes = new Map(), shapesOf = (chord) => {
    if (!chord) return [[null, null, null, null, null, null]];
    const key = `${chord.root} ${chord.type} ${chord.bass ?? ''}`;
    if (!shapes.has(key)) shapes.set(key, chordShapes(chord, tuning, capo).filter((f) => Math.max(...f) <= 10).slice(0, 4));
    return shapes.get(key).length ? shapes.get(key) : shapesOf(null);
  };
  // the right hand moves by whole octaves, all of it by the same, so that its tunes keep their shape
  const tops = list.filter((x) => x.top).map((x) => x.top.pitch), room = (p) => (p < strings[2] ? 0.3 : p < strings[3] ? 0.7 : p <= strings[5] + 7 ? 1 : p <= strings[5] + HIGHEST ? 0.6 : 0);
  const up = [0, -12, 12, -24].reduce((a, b) => { const fit = (u) => tops.reduce((s, p) => s + room(p + u), 0); return fit(b) > fit(a) * 1.02 ? b : a; });
  const fold = (p, lo, hi) => { while (p < lo) p += 12; while (p > hi) p -= 12; return p; };
  const columns = [];
  for (const x of list) {
    const chord = chordAt(x.t), low = x.low && fold(x.low.pitch, strings[0], strings[0] + 14);
    const top = x.top && fold(x.top.pitch + up, low === null ? strings[0] : Math.max(low + 3, strings[1]), strings[5] + HIGHEST);
    const what = { low, top, inner: x.inner.map((n) => n.pitch + up) }, big = loud[Math.floor(x.t / barTicks)] !== false && x.low !== null && x.inner.length > 0;
    const options = shapesOf(chord).flatMap((shape, i) => holds(what, shape, strings, big).map((o) => ({ ...o, shape: i, cost: o.cost + i * 0.3 })));
    if (options.length) columns.push({ t: x.t, options: options.sort((a, b) => a.cost - b.cost).slice(0, 40), chord: chord && `${chord.root}${chord.type}/${chord.bass ?? ''}` });
  }
  // the loud parts of a song need the chord under them, also where little was heard: on the first beat and halfway
  const taken = new Set(columns.map((c) => c.t)), half = perBar % 2 ? barTicks : barTicks / 2;
  for (let t = 0; t < stop; t += half) {
    const chord = chordAt(t);
    if (loud[Math.floor(t / barTicks)] !== true || taken.has(t) || !chord) continue;
    const options = shapesOf(chord).map((shape, i) => { const notes = shape.flatMap((f, s) => (f === null ? [] : [{ s, f, c: 0.4 }])); return { notes, hand: handOf(notes), cost: i * 0.3, shape: i }; }).filter((o) => o.notes.length);
    if (options.length) columns.push({ t, options, chord: `${chord.root}${chord.type}/${chord.bass ?? ''}` });
  }
  columns.sort((a, b) => a.t - b.t);
  choosePath(columns, beatSeconds);
  return columns.map((c, i) => ({ t: c.t, end: Math.min(columns[i + 1]?.t ?? stop, (Math.floor(c.t / barTicks) + 1) * barTicks), notes: [...c.notes].sort((a, b) => a.s - b.s) }));
}
