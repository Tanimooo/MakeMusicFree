// Two steps: makeSheet() turns detected notes into an editable sheet, and writeSheet() turns a sheet
// into alphaTex, the text format alphaTab draws and plays.
//
// A sheet is plain data, so it can be edited, undone and saved:
//   { instrument, title, tempo, perBar, bars, key, capo, tuning, triplets: [beat numbers],
//     chords: [{ t, name }], shapes: { name: frets }, voices: [[{ t, d, n: [note] }]] }
// t and d are start and length in ticks, 12 to a beat, and t = 0 is the first bar line.
// shapes holds the guitar shapes a person chose, six frets from the low string up; other chords use the library's.
// strum is null, or the strokes a person set, and loud is how loud the recording is on each half beat of a bar; see strum.js.
// groove, only in a guitar arrangement, is the share of bars where the song's own rhythm has a stroke on each half beat.
// A note is { s, f } (string and fret, string 0 is the lowest) for guitar, or { p } (MIDI pitch).
// A guitar note can have x: 'h' (hammer-on or pull-off) or 's' (slide) into the next note on its string, or a bend, see BENDS.
// Detected notes also have c, how sure we are of them (0 to 1). Notes added by hand have none.
// sync has [start, end] in seconds of the recording for each beat (null for bars added by hand), and heard is the
// recording's own tempo. pasted is true when the chords were pasted in, not heard. simplify is the Simplifier's position, 0 to 100.
import { bestCapo, chordFrets, chordSteps, parseChord, spell } from './chords.js';
import { tidyNotes } from './pitch.js';
import { arrange, loudBars } from './arrange.js';
import { fromPiano } from './keys.js';
import { patterns, usualBar } from './rhythm.js';
import { simplified } from './simplify.js';
import { loudness, strokes } from './strum.js';

export const TUNINGS = {
  standard: { label: 'Standard (E A D G B E)', strings: [40, 45, 50, 55, 59, 64], shift: 0 },
  dropD: { label: 'Drop D (D A D G B E)', strings: [38, 45, 50, 55, 59, 64], shift: 0, dropD: true },
  halfDown: { label: 'Half step down (Eb)', strings: [39, 44, 49, 54, 58, 63], shift: 1 },
  fullDown: { label: 'Whole step down (D)', strings: [38, 43, 48, 53, 57, 62], shift: 2 },
};
// the last four are never detected, only written by hand
export const DRUMS = { 35: 'KickHit', 38: 'SnareHit', 47: 'MidTomHit', 42: 'HiHatClosed', 49: 'CrashHighHit', 46: 'HiHatOpen', 51: 'RideMiddle', 48: 'HighTomHit', 43: 'VeryLowTomHit' };
export const BEAT = 12; // ticks per beat: divisible by 4 (sixteenths) and 3 (triplets)
export const pitchName = (p) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][p % 12] + (Math.floor(p / 12) - 1);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

/** Lines up the beats into equal bars and snaps times to the grid. */
export class Grid {
  constructor(beats, downbeats, onsets, duration) {
    if (beats.length < 4) {
      beats = Array.from({ length: Math.max(5, Math.ceil(duration * 2) + 1) }, (_, i) => i / 2);
      downbeats = [];
      this.guessed = true;
    }
    this.beats = beats;
    this.gap = median(beats.slice(1).map((b, i) => b - beats[i]));
    this.tempo = Math.round(60 / this.gap);
    const gaps = {};
    for (let i = 1; i < downbeats.length; i++) {
      const g = downbeats[i] - downbeats[i - 1];
      if (g >= 2 && g <= 7) gaps[g] = (gaps[g] ?? 0) + 1;
    }
    this.perBar = +(Object.entries(gaps).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 4);
    const votes = new Array(this.perBar).fill(0);
    for (const d of downbeats) votes[d % this.perBar]++;
    this.phase = votes.indexOf(Math.max(...votes));
    this.split = 1;
    if (this.tempo < 60 && this.perBar <= 3) { // the pulse was heard at half speed: write twice as many beats
      const n = this.beats.length;
      this.beats = Array.from({ length: 2 * n - 1 }, (_, i) => (i % 2 ? (this.beats[i >> 1] + this.beats[(i >> 1) + 1]) / 2 : this.beats[i >> 1]));
      this.gap /= 2; this.tempo = Math.round(60 / this.gap); this.perBar *= 2; this.phase *= 2; this.split = 2;
    }
    // which beats are played in triplets?
    this.triplet = new Set();
    const inBeat = new Map();
    for (const t of onsets) {
      const p = this.position(t), b = Math.floor(p + 0.08);
      if (!inBeat.has(b)) inBeat.set(b, []);
      inBeat.get(b).push(p - b);
    }
    for (const [b, fr] of inBeat) {
      const err = (n) => fr.reduce((s, f) => s + Math.abs(f - Math.round(f * n) / n), 0) / fr.length;
      if (fr.some((f) => Math.abs(f - 1 / 3) < 0.06 || Math.abs(f - 2 / 3) < 0.06) && err(3) < 0.5 * err(4)) this.triplet.add(b);
    }
  }
  /** Time in seconds to a (fractional) beat number. */
  position(t) {
    const b = this.beats, n = b.length;
    if (t <= b[0]) return (t - b[0]) / this.gap;
    if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / this.gap;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
    return lo + (t - b[lo]) / (b[hi] - b[lo]);
  }
  /** Beat number to its time in seconds, evened out over the beats around it because detected beats jitter a little. */
  time(i) {
    const b = this.beats, last = b.length - 1;
    if (i < 0) return b[0] + i * this.gap;
    if (i > last) return b[last] + (i - last) * this.gap;
    const r = Math.min(2, i, last - i), near = b.slice(i - r, i + r + 1);
    return near.reduce((sum, t) => sum + t, 0) / near.length;
  }
  step(beat) { return this.triplet.has(beat) ? 4 : 3; }
  /** Time to the nearest grid tick; tick 0 is a bar line. */
  tick(t) {
    const p = this.position(t), b = Math.floor(p + 0.02), s = this.step(b);
    return (b - this.phase) * BEAT + Math.round(((p - b) * BEAT) / s) * s;
  }
}

// Krumhansl key profiles: how much each scale step tends to be used
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP = { 'Db minor': 'C# minor', 'Eb minor': 'D# minor', 'Ab minor': 'G# minor' }; // these are written with sharps
export const keyName = (name) => SHARP[name] ?? name;
export function findKey(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.pitch % 12] += Math.min(2, n.end - n.start) * n.amp;
  const corr = (p, r) => {
    const mh = h.reduce((a, b) => a + b) / 12, mp = p.reduce((a, b) => a + b) / 12;
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + r) % 12] - mh, y = p[i] - mp; xy += x * y; xx += x * x; yy += y * y; }
    return xy / (Math.sqrt(xx * yy) || 1);
  };
  let best = { c: -2 };
  for (let r = 0; r < 12; r++) for (const minor of [false, true]) {
    const c = corr(minor ? MINOR : MAJOR, r);
    if (c > best.c) best = { c, name: keyName(`${KEYS[r]} ${minor ? 'minor' : 'major'}`), sig: (r + (minor ? 3 : 0)) % 12, signature: KEYS[(r + (minor ? 3 : 0)) % 12] };
  }
  return best;
}

const TOGETHER = 0.04; // seconds: a strum or a rolled chord is no slower than this
/** notes -> [{tick, end, notes:[...]}], strongest copy kept when two land on the same spot. Notes struck together stay together. */
function toEvents(notes, grid) {
  const at = new Map(), sorted = [...notes].sort((a, b) => a.start - b.start), struck = new Map();
  for (let a = 0, b; a < sorted.length; a = b) {
    for (b = a + 1; b < sorted.length && sorted[b].start - sorted[a].start < TOGETHER;) b++;
    const tick = grid.tick(sorted[(a + b - 1) >> 1].start);
    for (const n of sorted.slice(a, b)) struck.set(n, tick);
  }
  for (const n of sorted) {
    const tick = struck.get(n);
    if (!at.has(tick)) at.set(tick, new Map());
    const same = at.get(tick).get(n.pitch);
    if (!same || same.amp < n.amp) at.get(tick).set(n.pitch, n);
  }
  return [...at].sort((a, b) => a[0] - b[0]).map(([tick, m]) => {
    const list = [...m.values()];
    const end = Math.max(...list.map((n) => grid.tick(n.end)));
    return { tick, end, notes: list };
  });
}

// ---------------------------------------------------------------- tab fingering

/** All playable ways to finger a set of pitches, cheapest first. */
function fingerings(pitches, strings, limit = 40) {
  const found = [];
  const walk = (i, used, pos) => {
    if (found.length > 3000) return;
    if (i === pitches.length) {
      const fretted = pos.filter((p) => p.fret > 0).map((p) => p.fret);
      const lo = fretted.length ? Math.min(...fretted) : 0, hi = fretted.length ? Math.max(...fretted) : 0;
      if (hi - lo > 4) return;
      const s = pos.map((p) => p.string).sort((a, b) => a - b);
      const holes = s.length > 1 ? s.at(-1) - s[0] + 1 - s.length : 0;
      const barre = fretted.filter((f) => f > lo).length + (fretted.length ? 1 : 0);
      if (barre > 4) return;
      found.push({ pos, lo, cost: (hi - lo) * 0.5 + lo * 0.06 + holes * 0.3 });
      return;
    }
    for (let s = 0; s < strings.length; s++) {
      const fret = pitches[i] - strings[s];
      if (used & (1 << s) || fret < 0 || fret > 19) continue;
      walk(i + 1, used | (1 << s), [...pos, { string: s, fret }]);
    }
  };
  walk(0, 0, []);
  return found.sort((a, b) => a.cost - b.cost).slice(0, limit);
}

const ALIKE = 0.6, HABIT = 3, ROUNDS = 3; // HABIT: what leaving the usual string costs, next to the hand moves in easiest()
/**
 * For each event, the same notes in the bars that repeat its bar: [{ pitch, other: the event there, same: how alike the bars are }].
 * Bars are alike when most notes of the emptier one are in the other too, at most a sixteenth away.
 */
function repeats(events, barTicks) {
  const bars = new Map(), found = new Map();
  for (const ev of events) {
    const bar = Math.floor(ev.tick / barTicks), at = ev.tick - bar * barTicks;
    if (!bars.has(bar)) bars.set(bar, []);
    for (const { pitch } of ev.notes) bars.get(bar).push({ ev, at, pitch });
    found.set(ev, []);
  }
  for (const a of bars.values()) for (const b of bars.values()) {
    if (a === b) continue;
    const pairs = [];
    for (const n of a) {
      let twin = null;
      for (const o of b) if (o.pitch === n.pitch && Math.abs(o.at - n.at) <= BEAT / 4 && !(twin && Math.abs(twin.at - n.at) <= Math.abs(o.at - n.at))) twin = o;
      if (twin) pairs.push([n, twin]);
    }
    const same = Math.min(1, pairs.length / Math.min(a.length, b.length));
    if (pairs.length >= 4 && same >= ALIKE) for (const [n, o] of pairs) found.get(n.ev).push({ pitch: n.pitch, other: o.ev, same });
  }
  return found;
}

/** Picks strings and frets: the least hand movement over the whole song, with repeats of a bar played in the same place. */
function assignTab(events, strings, barTicks) {
  const cache = new Map(), columns = [];
  for (const ev of events) {
    let list = [...ev.notes].sort((a, b) => b.amp - a.amp).slice(0, 6);
    let options = [];
    while (list.length) { // drop the faintest note until a hand can play it
      const pitches = list.map((n) => n.pitch).sort((a, b) => a - b), key = pitches.join();
      if (!cache.has(key)) cache.set(key, fingerings(pitches, strings));
      options = cache.get(key);
      if (options.length) break;
      list = list.slice(0, -1);
    }
    if (options.length) columns.push({ ev, options });
  }
  const again = repeats(columns.map((c) => c.ev), barTicks);
  easiest(columns, () => 0);
  for (let round = 0; round < ROUNDS; round++) {
    // how often this note is played on each string, here and in the bars like this one
    const habits = new Map(columns.map(({ ev }) => {
      const votes = new Map(); // pitch -> share of each string
      for (const p of ev.tab) votes.set(strings[p.string] + p.fret, strings.map((_, s) => +(s === p.string)));
      for (const { pitch, other, same } of again.get(ev)) {
        const at = other.tab.find((p) => strings[p.string] + p.fret === pitch);
        if (at && votes.has(pitch)) votes.get(pitch)[at.string] += same;
      }
      for (const v of votes.values()) { const sum = v.reduce((a, b) => a + b); v.forEach((x, s) => { v[s] = x / sum; }); }
      return [ev, votes];
    }));
    easiest(columns, ({ ev }, { pos }) => (again.get(ev).length ? (HABIT * pos.reduce((sum, p) => sum + 1 - habits.get(ev).get(strings[p.string] + p.fret)[p.string], 0)) / pos.length : 0));
  }
  return columns.map((c) => c.ev);
}

/** Gives each column the option that is cheapest over the whole song. extra(column, option): what it costs besides reaching for it. */
function easiest(columns, extra) {
  // weights chosen on 20 GuitarSet recordings, where the strings a real guitarist used are known. An open string is no
  // cheaper than another: a bonus for it took the hand further from where the player kept it.
  let prev = null;
  for (const col of columns) {
    const haste = prev && col.ev.tick - prev.ev.tick < 0.75 * BEAT ? 0.75 : 0.5;
    col.best = col.options.map((o) => {
      const cost = o.cost + extra(col, o);
      if (!prev) return { total: cost, hand: o.lo || 1, from: -1 };
      let best = { total: Infinity };
      prev.best.forEach((p, i) => {
        const hand = o.lo || p.hand; // open strings leave the hand where it is
        const total = p.total + cost + Math.abs(hand - p.hand) * haste;
        if (total < best.total) best = { total, hand, from: i };
      });
      return best;
    });
    prev = col;
  }
  let i = prev ? prev.best.reduce((m, b, k, a) => (b.total < a[m].total ? k : m), 0) : -1;
  for (let c = columns.length - 1; c >= 0; c--) {
    columns[c].ev.tab = columns[c].options[i].pos;
    i = columns[c].best[i].from;
  }
}

// ---------------------------------------------------------------- the sheet

const LONG_GAP = BEAT; // shorter silences between notes are treated as ringing

/** Gives every event a length that ends by the next one. */
function lengths(events, grid, sustain, stop) {
  return events.map((ev, i) => {
    const next = events[i + 1]?.tick ?? stop;
    let end;
    if (sustain) {
      end = Math.min(next, Math.max(ev.end, ev.tick + grid.step(Math.floor(ev.tick / BEAT) + grid.phase)));
      if (next - end <= LONG_GAP) end = next;
    } else end = Math.min(next, (Math.floor(ev.tick / BEAT) + 1) * BEAT);
    return { ...ev, end };
  });
}

/** result: what transcribe() returns. given: chords someone pasted in, one per beat, instead of the ones that were heard. Gives null when there is nothing to write. */
export function makeSheet(result, { title = '', tuning = 'standard', detail = 'normal', capo = 'auto', part = usualPart(result), given = null } = {}) {
  const { instrument, duration } = result, tune = TUNINGS[tuning], sure = (n) => sureOf(instrument, n), arranged = part !== 'recorded';
  const backing = result.backing ?? result.notes;
  let notes = arranged ? tidyNotes([...backing, ...(result.tune ?? [])].sort((a, b) => a.start - b.start)) : instrument === 'guitar' ? tidyNotes(result.notes, detail) : result.notes;
  if (!notes.length) return null;
  const key = instrument === 'drums' ? null : findKey(notes);
  const grid = new Grid(result.beats, result.downbeats, notes.map((n) => n.start), duration);
  // singing is too loose to tell triplets by, so an arrangement only has them when the whole song swings
  if (arranged && grid.triplet.size < grid.beats.length * 0.4) grid.triplet.clear();
  const barTicks = grid.perBar * BEAT;

  const beatChords = given ?? (arranged ? settle(result.chords, key) : result.chords);

  if (instrument !== 'guitar') capo = 0;
  else if (capo === 'auto') {
    const used = new Map();
    for (const c of beatChords) if (c) used.set(c.name, { chord: c, beats: (used.get(c.name)?.beats ?? 0) + 1 });
    capo = bestCapo([...used.values()], tune);
  }
  capo = +capo;
  const strings = tune.strings.map((p) => p + capo);
  if (instrument === 'guitar') notes = notes.filter((n) => n.pitch >= strings[0] && n.pitch <= strings[5] + 19 - capo);

  let voices, first, bars, groove = null;
  if (arranged) {
    const song = guitarPart({ tune: result.tune, backing: tidyNotes(backing), level: result.level, hits: result.hits, piano: result.piano }, beatChords, { grid, key, tuning: tune, capo, strings, style: part });
    if (!song) return null;
    ({ voices, first, bars, groove } = song);
  } else if (instrument === 'piano') voices = [notes.filter((n) => n.pitch >= 60), notes.filter((n) => n.pitch < 60)].map((v) => toEvents(v, grid));
  else voices = [toEvents(notes, grid)];
  if (!arranged) {
    if (instrument === 'guitar') voices = [assignTab(voices[0], strings, barTicks)];
    const all = voices.flat();
    if (!all.length) return null;
    first = Math.floor(Math.min(...all.map((e) => e.tick)) / barTicks);
    bars = Math.floor(Math.max(...all.map((e) => Math.max(e.end - 1, e.tick))) / barTicks) - first + 1;
  }
  const zero = first * barTicks;
  const stop = zero + bars * barTicks;

  // like most tab sites, guitar chords are named by the shape you hold, counted from the capo
  const chords = [];
  let last;
  beatChords.forEach((c, b) => {
    const t = Math.max(0, (b * grid.split - grid.phase) * BEAT - zero);
    if (c?.name === last || t >= stop - zero) return;
    last = c?.name;
    if (chords.at(-1)?.t === t) chords.pop();
    chords.push({ t, name: c ? spell({ root: c.root - capo, type: c.type, ...(c.bass !== undefined && { bass: c.bass - capo }) }, ((key?.sig ?? 0) - capo + 12) % 12) : null });
  });
  const sync = Array.from({ length: bars * grid.perBar }, (_, b) => [0, 1].map((k) => +grid.time(b + k + grid.phase + zero / BEAT).toFixed(3)));
  const audio = (!result.arranged && result.stem) || result.mix;
  return {
    instrument, title, tuning, capo, bars,
    tempo: grid.tempo, perBar: grid.perBar, guessedBeats: !!grid.guessed,
    key: key && { name: key.name, signature: key.signature },
    triplets: [...grid.triplet].map((b) => b - grid.phase - zero / BEAT),
    heard: grid.tempo,
    sync, loud: instrument === 'guitar' && audio ? loudness(audio, sync, grid.perBar) : null,
    chords: instrument === 'drums' ? [] : chords, shapes: {}, strum: null,
    ...(instrument === 'guitar' && { part }), ...(groove && { groove }), ...(given && { pasted: true }),
    voices: arranged ? voices : voices.map((v) => lengths(v, grid, instrument !== 'drums', stop).map((e) => ({
      t: e.tick - zero, d: e.end - e.tick,
      n: e.tab ? e.tab.map((p) => ({ s: p.string, f: p.fret, c: sure(e.notes.find((n) => n.pitch === strings[p.string] + p.fret)) })) : e.notes.map((n) => ({ p: n.pitch, c: sure(n) })).sort((a, b) => a.p - b.p),
    }))),
  };
}

/**
 * How much of the song has a guitar part in it, 0 to 1: the share of its 4-beat stretches with more than one pitch. The
 * splitter puts bits of other instruments in the guitar's track, so its loudness alone can't tell. Songs with a real
 * guitar come out near 1, and a piano song whose repeated note was taken for a guitar at 0.3.
 */
export function guitarShare(result) {
  if (result.arranged) return 0;
  if (!result.split || result.beats.length < 8) return 1; // the recording is the guitar
  const parts = Array.from({ length: Math.ceil((result.beats.length - 1) / 4) }, () => new Set());
  let b = 0;
  for (const n of [...tidyNotes(result.notes)].sort((x, y) => x.start - y.start)) {
    while (b < result.beats.length - 2 && result.beats[b + 1] <= n.start) b++;
    parts[b >> 2].add(n.pitch);
  }
  return parts.filter((p) => p.size > 1).length / parts.length;
}
/** Below this, what was heard is scraps that nobody could play. */
export const SCRAPS = 0.4;
/** What to write for guitar unless someone chooses: 'recorded' (what the guitar plays), 'tune' (tune and chords),
 * 'strum', or 'piano' (what the piano plays, moved to guitar), which is for songs that are mostly piano. */
export const usualPart = (result) => (result.instrument === 'guitar' && guitarShare(result) < 0.6 ? (result.pianoShare >= 0.5 ? 'piano' : 'tune') : 'recorded');

/** Evens out slips in the chords: a beat or two with none, a major chord that turns minor (or back) out of key, and one beat out of key. */
function settle(chords, key) {
  const out = [...chords], scale = [0, 2, 4, 5, 7, 9, 11].map((d) => (d + key.sig) % 12);
  const fits = (c) => scale.includes((c.root + (c.type.startsWith('m') && c.type !== 'maj7' ? 3 : 4)) % 12);
  for (let a = 0, b; a < out.length; a = b) {
    for (b = a + 1; b < out.length && out[b]?.name === out[a]?.name;) b++;
    const before = out[a - 1], after = out[b];
    if (!out[a] ? before && after && b - a <= 2 : !fits(out[a]) && b - a <= 4) {
      // a single strange beat between two chords is a slip too
      const swap = out[a] ? [before, after].find((c) => c?.root === out[a].root && fits(c)) ?? (b - a === 1 && after && before) : before;
      if (swap) out.fill(swap, a, b);
    }
  }
  return out;
}

/** A guitar part made from the whole song. */
function guitarPart(heard, beatChords, { grid, key, tuning, capo, strings, style }) {
  const barTicks = grid.perBar * BEAT, exact = (s) => (grid.position(s) - grid.phase) * BEAT;
  const runs = [];
  beatChords.forEach((chord, b) => {
    const t = (b * grid.split - grid.phase) * BEAT, end = t + grid.split * BEAT;
    if (runs.at(-1)?.chord?.name === chord?.name && runs.length) runs.at(-1).end = end; else runs.push({ t, end, chord });
  });
  const played = [...runs.filter((r) => r.chord).flatMap((r) => [r.t, r.end - 1]), ...(heard.tune ?? []).filter((n) => n.amp > 0.5).map((n) => exact(n.start))];
  if (!played.length) return null;
  const first = Math.max(Math.floor(Math.min(...played) / barTicks), -1), bars = Math.floor(Math.max(...played) / barTicks) - first + 1, zero = first * barTicks;
  const chords = runs.map((r) => ({ ...r, t: Math.max(0, r.t - zero), end: r.end - zero })).filter((r) => r.end > 0);
  const scale = new Set([0, 2, 4, 5, 7, 9, 11].map((d) => (d + key.sig) % 12));
  const from = (grid.phase + zero / BEAT) / grid.split, loud = loudBars(heard.level ?? [], bars, grid.perBar / grid.split, from);
  // a song written at double its count has two of our beats in each measured one, so there the usual pattern has to do
  const strokes = grid.split === 1 ? patterns(heard.hits, { bars, perBar: grid.perBar, from, loud, beatSeconds: grid.gap }) : null;
  const make = style === 'piano' ? (x, how) => fromPiano(heard.piano ?? heard.backing, { ...how, loud }) : arrange;
  let events = make({ ...heard, loud, strokes }, { exact: (s) => exact(s) - zero, beatSeconds: grid.gap, perBar: grid.perBar, bars, chords, tuning, capo, strings, scale, style });
  if (!events.length) return null;
  const skip = Math.floor(events[0].t / barTicks); // start where the music does
  events = events.map((e) => ({ ...e, t: e.t - skip * barTicks, end: e.end - skip * barTicks }));
  return { first: first + skip, bars: bars - skip, groove: strokes && usualBar(strokes, loud, grid.perBar), voices: [events.map((e) => ({ t: e.t, d: e.end - e.t, n: e.notes.map(({ s, f, c }) => ({ s, f, c })), ...(e.stroke && { stroke: e.stroke }) }))] };
}

const odds = (x) => 1 / (1 + Math.exp(-x));
/**
 * How sure we are of a detected note, 0 to 1. The weights were fitted to recordings with known notes: 16 from
 * GuitarSet, and 4 from MAESTRO with guitar and drums mixed in to stand for a rough split. Drums keep the model's own level.
 */
const SURE = {
  guitar: (n) => n.sure ?? odds(8 * n.amp + (n.attack === null || n.attack === undefined ? 4.2 : 7 * n.attack) - 8.9),
  piano: (n) => (n.fit === undefined ? n.amp : odds(1.06 * n.fit + 8.34 * n.amp - 5.7)),
  drums: (n) => (n.amp - 0.1) / 0.6,
};
const sureOf = (instrument, n) => Math.round(Math.max(0, Math.min(1, SURE[instrument](n))) * 100) / 100;

/** Whether someone wrote this sheet from a blank page: it has no recording to line up with. */
export const handmade = (sheet) => !sheet.sync;

export const stepAt = (sheet, t) => (sheet.triplets.includes(Math.floor(t / BEAT)) ? 4 : 3);

// ---------------------------------------------------------------- writing it out

const NAMED = { 48: '1', 36: '2 {d}', 24: '2', 12: '4' };

/** Splits [t, t+len) into pieces that can be written with one note value each. */
export function pieces(t, len, sheet) {
  const out = [], barTicks = sheet.perBar * BEAT;
  while (len > 0) {
    const inBar = t % barTicks, inBeat = inBar % BEAT, room = Math.min(len, barTicks - inBar);
    let take, text;
    const whole = [48, 36, 24, 12].find((n) => inBeat === 0 && n <= room && !(n === 48 && inBar) && !(n === 24 && inBar % 24 && barTicks === 48));
    if (whole) { take = whole; text = NAMED[whole]; } else {
      const s = stepAt(sheet, t), units = Math.max(1, Math.floor(Math.min(room, BEAT - inBeat) / s));
      take = units * s;
      text = s === 4 ? ['', '8 {tu 3}', '4 {tu 3}'][units] : ['', '16', '8', '8 {d}'][units];
    }
    out.push({ t, take, text });
    t += take; len -= take;
  }
  return out;
}

/** The pieces of a silence, with a new one wherever a chord name has to go. */
export function restPieces(t, len, sheet, chords) {
  const cuts = [t, ...chords.filter((c) => c.name && c.t > t && c.t < t + len && (c.t % BEAT) % stepAt(sheet, c.t) === 0).map((c) => c.t), t + len];
  return cuts.slice(1).flatMap((end, i) => pieces(cuts[i], end - cuts[i], sheet));
}

/** Bends: how many semitones up, and whether it comes back down (r). An open string can't be bent. */
export const BENDS = { b1: 'Half', b2: 'Full', b3: '1½', b1r: 'Half, and back', b2r: 'Full, and back', b3r: '1½, and back' };
/** [semitones, comes back] of a bent note, or null. */
export const bendOf = (n) => (n.f > 0 && Object.hasOwn(BENDS, n.x ?? '') ? [+n.x[1], n.x.endsWith('r')] : null);

/** The note that note n of events[i] leads into, or null: the next one, on the same string, with no rest in between. */
export function leadsTo(events, i, n) {
  const next = events[i + 1];
  if ((n.x !== 'h' && n.x !== 's') || !next || events[i].t + events[i].d !== next.t) return null;
  return next.n.find((o) => o.s === n.s && o.f !== n.f) ?? null;
}

function writeVoice(events, sheet, write, chords) {
  const barTicks = sheet.perBar * BEAT, stop = sheet.bars * barTicks;
  const lines = Array.from({ length: sheet.bars }, () => []);
  const pending = chords.filter((c) => c.name), strummed = events.some((e) => e.stroke);
  let at = 0;
  const put = (t, len, ev) => (ev ? pieces(t, len, sheet) : restPieces(t, len, sheet, chords)).forEach((p, i, all) => {
    let name = null;
    while (pending.length && pending[0].t <= p.t) name = pending.shift().name;
    const [value, fx = ''] = p.text.split(/ (?=\{)/);
    const extra = [fx.slice(1, -1), name ? `ch "${clean(name)}"` : '', ev?.stroke && !i ? `${ev.stroke.toLowerCase() === 'd' ? 'bd' : 'bu'} dy ${ev.stroke < 'a' ? 'ff' : 'p'}` : strummed && ev && !i ? 'dy mf' : ''].filter(Boolean).join(' ');
    lines[Math.floor(p.t / barTicks)].push(`${ev ? write(ev, i > 0, i === all.length - 1) : 'r'}.${value}${extra ? ` {${extra}}` : ''}`);
  });
  for (const ev of events) {
    if (ev.t >= stop || !ev.n.length) continue;
    if (ev.t > at) put(at, ev.t - at, null);
    const end = Math.min(ev.t + ev.d, stop);
    put(ev.t, end - ev.t, ev);
    at = end;
  }
  if (at < stop) put(at, stop - at, null);
  return lines.map((l) => l.join(' ')).join(' |\n');
}

/** The frets for a chord name in this sheet, or null: the shape someone chose, else the library's. */
export function shapeOf(sheet, name) {
  if (sheet.shapes && Object.hasOwn(sheet.shapes, name)) return sheet.shapes[name];
  const chord = parseChord(name);
  return chord && chordFrets(chord, TUNINGS[sheet.tuning]);
}

/** The top fret of a chord drawing: 1, or higher up the neck for shapes that need it. */
export const firstFret = (f) => (Math.max(...f) > 5 ? Math.min(...f.filter((v) => v > 0)) : 1);

/** One held chord per bar or chord change, for the chords-only view. */
export function strums(sheet, notesFor) {
  const barTicks = sheet.perBar * BEAT, stop = sheet.bars * barTicks, out = [];
  sheet.chords.forEach((c, i) => {
    const n = c.name && notesFor(c.name);
    if (!n) return;
    const end = sheet.chords[i + 1]?.t ?? stop;
    for (let t = c.t; t < end;) {
      const next = Math.min(end, (Math.floor(t / barTicks) + 1) * barTicks);
      out.push({ t, d: next - t, n });
      t = next;
    }
  });
  return out;
}

const group = (items) => (items.length > 1 ? `(${items.join(' ')})` : items[0]);
const clean = (s) => String(s).replace(/["\\\n]/g, "'");

/** The voices to write. view: 'full' for every note, 'chords' for held chords, 'strum' for chords strummed in rhythm (guitar) */
export function shownVoices(sheet, view) {
  if (view === 'full' || !view || sheet.instrument === 'drums') return simplified(sheet).voices;
  if (sheet.instrument === 'guitar') {
    return [(view === 'strum' ? strokes : strums)(sheet, (name) => shapeOf(sheet, name)?.map((f, s) => ({ s, f })).filter((n) => n.f !== null))];
  }
  return [
    strums(sheet, (name) => { const c = parseChord(name); return c && chordSteps(c.type).map((s) => ({ p: 60 + ((c.root + s) % 12) })).sort((a, b) => a.p - b.p); }),
    strums(sheet, (name) => { const c = parseChord(name); return c && [{ p: 36 + (c.bass ?? c.root) }]; }),
  ];
}

/** view: see shownVoices */
export function writeSheet(sheet, view = 'full') {
  const { instrument, chords } = sheet, tune = TUNINGS[sheet.tuning];
  const head = `\\title "${clean(sheet.title)}"\n\\tempo ${sheet.tempo}\n`;
  // notes are named with sharps below; \accidentals auto lets the key decide (Eb, not D#)
  const time = `\\accidentals auto ${sheet.key ? `\\ks ${sheet.key.signature} ` : ''}\\ts (${sheet.perBar} 4) `;
  const names = [...new Set(chords.map((c) => c.name).filter(Boolean))];

  if (instrument === 'guitar') {
    const defs = names.map((name) => {
      const f = shapeOf(sheet, name), base = f ? firstFret(f) : 1;
      return `\\chord ${base > 1 ? `{firstfret ${base}} ` : ''}("${clean(name)}"${f ? ` ${[...f].reverse().map((v) => v ?? 'x').join(' ')}` : ''})`;
    });
    const [events] = shownVoices(sheet, view);
    // a slide picks the second note again, so that it is in the MIDI file too
    const mark = (ev, n) => (leadsTo(events, events.indexOf(ev), n) ? { h: '{h}', s: '{ss}' }[n.x] : '');
    const bend = (n) => { const b = bendOf(n); return b ? `{b (0 ${b[0] * 2}${b[1] ? ' 0' : ''})}` : ''; }; // in quarter tones
    const write = (ev, tie, last) => group(ev.n.map((n) => `${tie ? '-' : n.f}.${6 - n.s}${tie ? '' : bend(n)}${last ? mark(ev, n) : ''}`));
    return `${head}\\track "Guitar" \\staff {score tabs} \\tuning (${[...tune.strings].reverse().map(pitchName).join(' ')}) \\capo ${sheet.capo} \\instrument acousticguitarsteel\n${defs.join('\n')}\n${time}${writeVoice(events, sheet, write, chords)}`;
  }
  if (instrument === 'piano') {
    const voices = shownVoices(sheet, view);
    const write = (ev, tie) => group(ev.n.map((n) => pitchName(n.p) + (tie ? '{t}' : '')));
    const defs = names.map((n) => `\\chord ("${clean(n)}")`).join('\n');
    return `${head}\\track "Piano"\n${voices.map((v, i) =>
      `\\staff {score} \\tuning piano \\instrument acousticgrandpiano\n${i ? '' : defs}\n\\clef ${i ? 'F4' : 'G2'} ${time}${writeVoice(v, sheet, write, i ? [] : chords)}`).join('\n')}`;
  }
  const write = (ev, held) => (held ? 'r' : group(ev.n.map((n) => DRUMS[n.p])));
  return `${head}\\track "Drums" \\staff {score} \\instrument percussion\n\\articulation defaults\n\\clef neutral ${time}${writeVoice(sheet.voices[0], sheet, write, [])}`;
}
