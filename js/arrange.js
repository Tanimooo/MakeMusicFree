// Writes a guitar part for a song from its chords, the tune and how loud each bar is, the way a guitarist would cover
// it: hold a chord shape, keep the pulse going on the lower strings and play the tune on top. Every note comes from a
// shape one hand can hold, so it works for songs with no guitar in them at all.
import { chordShapes } from './chords.js';
import { BEAT } from './score.js';

const BAR_FINGERS = 4, REACH = 4, HIGHEST = 14;

// ------------------------------------------------------------------ the tune

/** One line of single notes: where voices overlap, the strongest one that carries on from the note before. */
function oneLine(notes) {
  const list = notes.filter((n) => n.end - n.start > 0.09 && n.amp >= 0.35 && (n.attack == null ? n.amp >= 0.5 : true)).sort((a, b) => a.start - b.start);
  // best path through the notes: strong and long notes count, big leaps cost
  const best = list.map((n) => ({ score: 0, from: -1, own: n.amp * Math.min(1, 0.25 + n.end - n.start) }));
  let end = -1;
  list.forEach((n, i) => {
    best[i].score = best[i].own;
    for (let j = i - 1; j >= Math.max(0, i - 24); j--) {
      const m = list[j], over = Math.min(m.end, n.end) - n.start;
      if (n.start - m.start < 0.07 || over > 0.5 * Math.min(m.end - m.start, n.end - n.start)) continue;
      const leap = Math.abs(n.pitch - m.pitch), rest = n.start - m.end;
      const s = best[j].score + best[i].own - (rest < 1.5 ? 0.03 * Math.max(0, leap - 4) : 0);
      if (s > best[i].score) Object.assign(best[i], { score: s, from: j });
    }
    if (end < 0 || best[i].score > best[end].score) end = i;
  });
  const out = [];
  for (let i = end; i >= 0; i = best[i].from) out.push(list[i]);
  return out.reverse();
}

/** The highest clear notes of the backing, for the places where nobody sings. */
function topLine(notes) {
  const clear = notes.filter((n) => n.pitch >= 60 && n.attack !== null && n.attack !== undefined && n.amp >= 0.4);
  return oneLine(clear.filter((n) => !clear.some((m) => m !== n && m.pitch > n.pitch && Math.abs(m.start - n.start) < 0.06 && m.amp > 0.7 * n.amp)));
}

/** Snaps the tune to the grid and leaves at most one note in each step. scale: which of the 12 pitches fit the key. */
function onGrid(line, exact, step, scale) {
  const at = new Map();
  for (const n of line) {
    const t = Math.round(exact(n.start) / step) * step, end = Math.max(t + step, Math.round(exact(n.end) / step) * step);
    const inKey = scale.has(n.pitch % 12), length = n.end - n.start;
    if (!inKey && (n.amp < 0.6 || length < 0.25)) continue; // the slides between sung notes
    const worth = n.amp * Math.min(0.6, length) * (inKey ? 1 : 0.6), old = at.get(t);
    if (!old || worth > old.worth) at.set(t, { t, end, pitch: n.pitch, worth, amp: n.amp, length });
  }
  const list = [...at.values()].sort((a, b) => a.t - b.t);
  return list.filter((n, i) => {
    const next = list[i + 1], prev = list[i - 1];
    // a quick scoop into the next note is singing, not a note of the tune
    return !(n.length < 0.14 && n.t % BEAT && next?.t === n.t + step && Math.abs(next.pitch - n.pitch) <= 2 && prev && prev.t >= n.t - step);
  });
}

/** Leaves the tune out of loops nobody can play: no more than a hand can pick in a beat. */
function thin(tune, beatSeconds, step) {
  const quickest = 0.17; // seconds between two picked notes
  if ((beatSeconds * step) / BEAT >= quickest) return tune;
  const out = [];
  for (const n of tune) {
    const prev = out.at(-1);
    if (prev && ((n.t - prev.t) * beatSeconds) / BEAT < quickest) {
      if (n.worth * (n.t % BEAT ? 1 : 1.5) > prev.worth * (prev.t % BEAT ? 1 : 1.5)) out[out.length - 1] = n;
    } else out.push(n);
  }
  return out;
}

// ------------------------------------------------------------------ hands

/** Whether one hand can hold these notes: at most four fingers, a barre counting as one, within reach. */
export function holdable(notes) {
  const on = notes.filter((n) => n.f > 0);
  if (new Set(notes.map((n) => n.s)).size < notes.length) return false;
  if (!on.length) return true;
  const low = Math.min(...on.map((n) => n.f)), high = Math.max(...on.map((n) => n.f));
  if (high - low > (low >= 5 ? REACH : REACH - 1)) return false;
  const flat = on.filter((n) => n.f === low), from = Math.min(...flat.map((n) => n.s));
  // a finger can lie across the lowest fret unless an open string rings above it
  const barre = flat.length > 1 && !notes.some((n) => n.f === 0 && n.s > from);
  return on.length - (barre ? flat.length - 1 : 0) <= BAR_FINGERS;
}

export const handOf = (notes) => { const on = notes.filter((n) => n.f > 0).map((n) => n.f); return on.length ? Math.min(...on) : null; };

/** Every place to put a tune note over a held chord. parts: how many chord notes to add under it. */
function placings(pitch, shape, strings, parts, bass) {
  const held = shape.flatMap((f, s) => (f === null ? [] : [{ s, f }])), out = [];
  const low = held[0];
  const spots = pitch === null ? [null] : strings.flatMap((open, s) => (pitch - open >= 0 && pitch - open <= HIGHEST ? [{ s, f: pitch - open }] : []));
  for (const top of spots) {
    const under = held.filter((n) => !top || (n.s < top.s && strings[n.s] + n.f < pitch));
    const notes = top ? [{ ...top, c: 1 }] : [];
    const add = (n, c) => { if (n && !notes.some((m) => m.s === n.s) && holdable([...notes, n])) { notes.push({ ...n, c }); return true; } return false; };
    let left = parts;
    if (left && bass && under.some((n) => n === low) && add(low, 0.75)) left--;
    for (const n of [...under].reverse()) { if (!left) break; if (n !== low && add(n, 0.5)) left--; }
    if (left && !bass) add(under.at(-1), 0.5);
    if (!notes.length) continue;
    const natural = top && shape[top.s] === top.f; // already under a finger
    const hand = handOf(notes), home = handOf(held);
    const cost = (natural ? 0 : 0.5) + (top ? top.f * 0.06 : 0) + (left * 0.35) + (top?.f === 0 ? -0.1 : 0) + (hand !== null && home !== null ? Math.abs(hand - home) * 0.15 : 0);
    out.push({ notes, hand, cost });
  }
  return out;
}

/** Picks the cheapest way through: near the shape being held and near where the hand just was. */
export function choosePath(columns, beatSeconds) {
  let prev = null;
  for (const col of columns) {
    const seconds = prev ? ((col.t - prev.t) * beatSeconds) / BEAT : 1;
    col.best = col.options.map((o) => {
      if (!prev) return { total: o.cost, hand: o.hand ?? 1, from: -1 };
      let best = { total: Infinity };
      prev.options.forEach((p, i) => {
        const was = prev.best[i], hand = o.hand ?? was.hand, move = Math.abs(hand - was.hand);
        const total = was.total + o.cost + move * (seconds < 0.3 ? 0.8 : 0.35) + (o.shape !== p.shape && col.chord === prev.chord ? 0.6 : 0);
        if (total < best.total) best = { total, hand, from: i };
      });
      return best;
    });
    prev = col;
  }
  let i = prev ? prev.best.reduce((m, b, k, a) => (b.total < a[m].total ? k : m), 0) : -1;
  for (let c = columns.length - 1; c >= 0; c--) { const col = columns[c]; col.notes = col.options[i].notes; i = col.best[i].from; }
}

// ------------------------------------------------------------------ the whole part

/** Which bars are loud: the song's own loud and quiet, or null for a song that stays level. */
export function loudBars(level, bars, perBar, from) {
  const bar = Array.from({ length: bars }, (_, b) => { const v = level.slice(Math.max(0, from + b * perBar), Math.max(0, from + (b + 1) * perBar)); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : -90; });
  const smooth = bar.map((_, b) => { const near = bar.slice(Math.max(0, b - 1), b + 2); return near.reduce((x, y) => x + y, 0) / near.length; });
  const sorted = [...smooth].sort((a, b) => a - b), lo = sorted[Math.floor(bars * 0.15)], hi = sorted[Math.floor(bars * 0.9)];
  return smooth.map((v) => (hi - lo < 4 ? null : v > (lo + hi) / 2));
}

/** For a song whose rhythm was not measured. */
const STRUM = { 2: 'D.DU', 3: 'D.DUDU', 4: 'D.DU.UDU', 6: 'D.D.DUD.D.DU' };

/**
 * heard: { tune, backing } from transcribe(), loud from loudBars() and strokes from patterns() in rhythm.js. chords: [{ t, end, chord }] with chord { root, type } or null, in ticks.
 * style: 'tune' (tune and chords) or 'strum' (chords to sing over). Returns [{ t, end, notes: [{ s, f, c }], stroke? }].
 */
export function arrange({ tune = [], backing = [], level = [], strokes = null, loud }, { exact, beatSeconds, perBar, bars, chords, tuning, capo, strings, scale, style }) {
  const barTicks = perBar * BEAT, stop = bars * barTicks;
  const fill = beatSeconds >= 0.55 ? BEAT / 2 : BEAT; // how often the hand keeps the pulse going
  const chordAt = (t) => chords.find((c) => c.t <= t && t < c.end)?.chord ?? null;
  const shapes = new Map(), shapesOf = (chord) => {
    const key = `${chord.root} ${chord.type} ${chord.bass ?? ''}`;
    if (!shapes.has(key)) shapes.set(key, chordShapes(chord, tuning, capo).filter((f) => Math.max(...f) <= 10).slice(0, 4));
    return shapes.get(key);
  };

  let line = [];
  if (style === 'tune') {
    const step = beatSeconds >= 0.55 ? 3 : 6;
    const sung = onGrid(oneLine(tune), exact, step, scale);
    // where nobody sings for a bar or more, the clearest line of the band takes over
    const free = (t) => !sung.some((n) => n.t < t + barTicks / 2 && n.end > t - barTicks / 2);
    const other = onGrid(topLine(backing), exact, step, scale).filter((n) => free(n.t));
    line = thin([...sung, ...other].sort((a, b) => a.t - b.t).filter((n) => n.t >= 0 && n.t < stop), beatSeconds, step);
    // one octave for the whole tune, so it keeps its shape: high enough to have room for a chord under it
    const fits = (up) => line.reduce((sum, n) => { const p = n.pitch + up; return sum + n.worth * (p < strings[2] ? 0 : p < strings[3] ? 0.5 : p <= strings[5] + 5 ? 1 : p <= strings[5] + 9 ? 0.6 : 0); }, 0);
    const up = [0, 12, -12, 24].reduce((a, b) => (fits(b) > fits(a) + 1e-9 ? b : a));
    for (const n of line) { n.pitch += up; while (n.pitch < strings[1]) n.pitch += 12; while (n.pitch > strings[5] + 9) n.pitch -= 12; }
  }

  const columns = [], tuneAt = new Map(line.map((n) => [n.t, n]));
  const push = (t, pitch, parts, bass, more = {}) => {
    const chord = chordAt(t), list = chord ? shapesOf(chord) : [[null, null, null, null, null, null]];
    const options = list.flatMap((shape, i) => placings(pitch, shape, strings, chord ? parts : 0, bass).map((o) => ({ ...o, shape: i, cost: o.cost + i * 0.3 })));
    if (options.length) columns.push({ t, options, chord: chord && `${chord.root}${chord.type}/${chord.bass ?? ''}`, ...more });
  };
  const PICK = [0, 2, 1, 3]; // which string of the shape comes next, counted from the bass up
  const starts = new Set(chords.filter((c) => c.chord).map((c) => c.t));
  let turn = 0; // picked notes since the last bass note
  const pattern = [...((beatSeconds > 0.4 && STRUM[perBar]) || 'D.'.repeat(perBar))]; // only down strokes in a fast song

  const QUARTER = BEAT / 4, swung = strokes?.map((bar) => new Map(bar.map((s) => [s.at * QUARTER, s])));
  const strokeAt = (t) => swung?.[Math.floor(t / barTicks)]?.get(t % barTicks);
  // the pulse under the tune, and the picking: where the band plays, or evenly when that is not known
  const pulse = (t) => (swung ? !!strokeAt(t) : t % fill === 0);

  for (let t = 0; t < stop; t += 1) {
    const inBar = t % barTicks, bar = Math.floor(t / barTicks), note = tuneAt.get(t), chord = chordAt(t), change = starts.has(t);
    const strong = inBar === 0 || change || (perBar % 2 === 0 && inBar === barTicks / 2);
    if (style === 'strum') {
      if (!chord) continue;
      const quiet = loud[bar] === false, own = strokeAt(t);
      const slot = swung ? (own ? (own.up ? 'U' : 'D') : '.') : t % (BEAT / 2) === 0 ? pattern[inBar / (BEAT / 2)] : '.';
      if (inBar === 0) turn = 0;
      if (quiet ? !pulse(t) && !change && !strong : slot === '.' && !change) continue;
      const shape = shapesOf(chord)[0]?.flatMap((f, s) => (f === null ? [] : [{ s, f, c: 0.7 }]));
      if (!shape) continue;
      if (!quiet) { const up = slot === 'U' && !change; columns.push({ t, notes: up ? shape.slice(-4) : shape, stroke: (own ? own.hard : strong) ? (up ? 'U' : 'D') : up ? 'u' : 'd' }); continue; }
      const k = strong ? turn = 0 : ++turn, upper = shape.slice(-3);
      columns.push({ t, notes: strong ? [{ ...shape[0], c: 0.9 }, ...(change || !inBar ? [upper.at(-1)] : [])] : [upper[Math.max(0, k - 1) % 3]] });
      continue;
    }
    if (note) {
      const parts = strong ? (loud[bar] ? 4 : 2) : t % BEAT === 0 ? 1 : 0;
      push(t, note.pitch, parts, strong);
    } else if (chord && (strong || pulse(t))) {
      // keep the pulse under long notes, but stay out of the way of a quick tune
      const near = [...Array(swung ? BEAT / 4 + 1 : fill).keys()].some((k) => k && (tuneAt.has(t + k) || tuneAt.has(t - k)));
      if (near && !strong) continue;
      const held = shapesOf(chord)[0]?.flatMap((f, s) => (f === null ? [] : [{ s, f }]));
      if (!held) continue;
      const ring = line.findLast((n) => n.t < t && n.end > t); // leave the string of a held note alone
      const room = held.filter((n) => !ring || strings[n.s] + n.f < ring.pitch);
      if (!room.length) continue;
      const pick = (n, c) => ({ ...n, c });
      const notes = strong ? [pick(room[0], 0.8), ...(ring ? [] : room.slice(loud[bar] ? 1 : -2).filter((n) => n !== room[0]).map((n) => pick(n, 0.5)))]
        : loud[bar] && t % BEAT === 0 ? room.slice(-3).map((n) => pick(n, 0.4))
          : [pick(room[Math.min(room.length - 1, 1 + PICK[Math.floor((inBar % (barTicks / 2)) / fill) % 4])], 0.35)];
      columns.push({ t, options: [{ notes, hand: handOf(held), cost: 0, shape: 0 }], chord: `${chord.root}${chord.type}/${chord.bass ?? ''}` });
    }
  }
  if (style === 'tune') choosePath(columns, beatSeconds);
  return columns.map((c, i) => ({ t: c.t, end: Math.min(columns[i + 1]?.t ?? stop, (Math.floor(c.t / barTicks) + 1) * barTicks), notes: [...c.notes].sort((a, b) => a.s - b.s), ...(c.stroke && { stroke: c.stroke }) }));
}
